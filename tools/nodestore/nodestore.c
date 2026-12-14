// nodestore.c: an experimental compressor for an OSM node store (node id -> position).
//
// Input: a file of n (uint64), then n int64 node ids (sorted), n int32 x and n int32 y,
// in GeoDesk-style int32 Web Mercator. Each group of GROUP ids is encoded on its own
// (for random access), decoded again and compared exactly; it prints bytes per node,
// where the bits go, and encode/decode speed.
//
//   cc -O2 -o nodestore nodestore.c -lm && ./nodestore nodes.bin
//
// Options (-D): GROUP ids per group (4096), K cursors (8), NP predictors (2: the last
// point, or the last step again; 5 adds turns and the parallelogram, which didn't pay),
// NEWT, SHIFT. extract.py makes the input from OSM minutely diffs (.osc.gz).
// An experiment for the goblin overlay (chat-maps/website#164); not part of the site.
//
// On a day of new nodes (2.78M) at int32 Mercator: 3.13 B/node with groups of 4096
// (lzma -9e on the same groups: 3.25), encoding 2.2M nodes/s and decoding 4M nodes/s
// on one 2.1 GHz Xeon core.
// Ids as gaps; positions (GOB int32 Mercator) relative to one of K recent
// "cursors" (concurrent edits interleave in id order), predicted as the
// cursor's last point or its last step extended; residual sizes and top
// bits through an adaptive binary range coder (LZMA-style), the rest raw.
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <time.h>

#ifndef K
#define K 8          // cursors
#endif
#ifndef NEWT
#define NEWT 21      // residual bucket above which a node starts a new cursor
#endif
#ifndef SHIFT
#define SHIFT 4      // adaptation rate
#endif
#ifndef GROUP
#define GROUP 4096
#endif
#ifndef NP
#define NP 2
#endif
#define GMIN 3
#define GMAX 9
#define TOL 1
#include <math.h>
static double cost[8]; static int cat; // bits spent, by what
static const char *CAT[] = {"gaps", "cursor", "x bucket", "x bits", "y bucket", "y bits"};
#define PB 12
#define ONE (1u << PB)

// ---------- range coder ----------
typedef struct { uint64_t low; uint32_t range; uint8_t cache; uint64_t csize; uint8_t *out; size_t n; } Enc;
static void enc_init(Enc *e, uint8_t *buf) { e->low = 0; e->range = 0xFFFFFFFF; e->cache = 0; e->csize = 1; e->out = buf; e->n = 0; }
static void shift_low(Enc *e) {
  if ((uint32_t)e->low < 0xFF000000u || (e->low >> 32)) {
    uint8_t carry = e->low >> 32; uint8_t t = e->cache;
    do { e->out[e->n++] = t + carry; t = 0xFF; } while (--e->csize);
    e->cache = (uint8_t)(e->low >> 24);
  }
  e->csize++; e->low = (uint32_t)e->low << 8;
}
static void enc_bit(Enc *e, uint16_t *p, int bit) {
  cost[cat] += -log2((bit ? ONE - *p : *p) / (double)ONE);
  uint32_t bound = (e->range >> PB) * *p;
  if (!bit) { e->range = bound; *p += (ONE - *p) >> SHIFT; }
  else { e->low += bound; e->range -= bound; *p -= *p >> SHIFT; }
  while (e->range < (1u << 24)) { e->range <<= 8; shift_low(e); }
}
static void enc_raw(Enc *e, uint32_t v, int nbits) {
  cost[cat] += nbits;
  while (nbits--) { e->range >>= 1; if ((v >> nbits) & 1) e->low += e->range; while (e->range < (1u << 24)) { e->range <<= 8; shift_low(e); } }
}
static void enc_flush(Enc *e) { for (int i = 0; i < 5; i++) shift_low(e); }
typedef struct { uint32_t code, range; const uint8_t *in; size_t i; } Dec;
static void dec_init(Dec *d, const uint8_t *buf) { d->in = buf; d->i = 1; d->code = 0; d->range = 0xFFFFFFFF; for (int k = 0; k < 4; k++) d->code = (d->code << 8) | d->in[d->i++]; }
static int dec_bit(Dec *d, uint16_t *p) {
  uint32_t bound = (d->range >> PB) * *p; int bit;
  if (d->code < bound) { d->range = bound; *p += (ONE - *p) >> SHIFT; bit = 0; }
  else { d->code -= bound; d->range -= bound; *p -= *p >> SHIFT; bit = 1; }
  while (d->range < (1u << 24)) { d->range <<= 8; d->code = (d->code << 8) | d->in[d->i++]; }
  return bit;
}
static uint32_t dec_raw(Dec *d, int nbits) {
  uint32_t v = 0;
  while (nbits--) { d->range >>= 1; uint32_t b = d->code >= d->range; if (b) d->code -= d->range; v = (v << 1) | b; while (d->range < (1u << 24)) { d->range <<= 8; d->code = (d->code << 8) | d->in[d->i++]; } }
  return v;
}

// ---------- models ----------
#define BUCKETS 64   // bit-tree of 6 bits: bucket 0..33
typedef struct {
  uint16_t gapb[8][BUCKETS];           // gap bucket, by previous gap bucket
  uint16_t cur[3][K];                  // which cursor, by the previous choice
  uint16_t mode[NP][4][8];             // which predictor, by the cursor's last one and how many points it has
  uint16_t bx[24][BUCKETS];            // x residual bucket, by the cursor's last x bucket
  uint16_t by[36][BUCKETS];            // y residual bucket, by this node's x bucket
  uint16_t topx[36][4], topy[36][4];   // the two bits below the top bit, by bucket
  uint16_t topg[36][4];
  uint16_t ongrid[10][2];              // on the cursor's pixel grid or not, by grid
  uint16_t gx[10][BUCKETS], gy[36][BUCKETS], gtopx[36][4], gtopy[36][4]; // steps in pixels
  uint16_t ex[8], ey[8];               // the rounding remainder, -3..3
} Models;
static void models_init(Models *m) { uint16_t *p = (uint16_t *)m; for (size_t i = 0; i < sizeof(*m) / 2; i++) p[i] = ONE / 2; }
static int log2tree(int n) { int b = 0; while ((1 << b) < n) b++; return b; }
static void enc_tree(Enc *e, uint16_t *probs, int nbits, int v) { int idx = 1; for (int i = nbits - 1; i >= 0; i--) { int b = (v >> i) & 1; enc_bit(e, &probs[idx], b); idx = (idx << 1) | b; } }
static int dec_tree(Dec *d, uint16_t *probs, int nbits) { int idx = 1; for (int i = 0; i < nbits; i++) idx = (idx << 1) | dec_bit(d, &probs[idx]); return idx - (1 << nbits); }
static inline uint64_t zz(int64_t v) { return (uint64_t)((v << 1) ^ (v >> 63)); }
static inline int64_t unzz(uint64_t u) { return (int64_t)(u >> 1) ^ -(int64_t)(u & 1); }
static inline int bucket(uint64_t u) { return u ? 64 - __builtin_clzll(u) : 0; }
// A value by its bucket: the bucket, then its two next bits modelled, then the rest raw.
static void enc_val(Enc *e, uint16_t *bt, uint16_t top[36][4], uint64_t u) {
  int b = bucket(u); enc_tree(e, bt, 6, b); if (cat == 2 || cat == 4) cat++;
  if (b <= 1) return;
  int rest = b - 1;  // bits below the top one
  int t = rest >= 2 ? 2 : rest;
  uint32_t hi = (uint32_t)((u >> (rest - t)) & ((1 << t) - 1));
  int idx = 1; for (int i = t - 1; i >= 0; i--) { int bit = (hi >> i) & 1; enc_bit(e, &top[b][idx], bit); idx = (idx << 1) | bit; }
  if (rest > t) enc_raw(e, (uint32_t)(u & ((1ull << (rest - t)) - 1)), rest - t);
}
static uint64_t dec_val(Dec *d, uint16_t *bt, uint16_t top[36][4]) {
  int b = dec_tree(d, bt, 6);
  if (b <= 1) return b;
  int rest = b - 1, t = rest >= 2 ? 2 : rest;
  int idx = 1; for (int i = 0; i < t; i++) idx = (idx << 1) | dec_bit(d, &top[b][idx]);
  uint32_t hi = idx - (1 << t);
  uint64_t u = (1ull << rest) | ((uint64_t)hi << (rest - t));
  if (rest > t) u |= dec_raw(d, rest - t);
  return u;
}


static inline int64_t round_to(int64_t v, int g) { int64_t q = 1LL << g; return ((v + (q >> 1)) >> g) << g; }
static inline int on_grid(int64_t v, int g, int tol) { int64_t r = v - round_to(v, g); return r >= -tol && r <= tol; }
// The finest-grained check: the coarsest grid both coordinates are on (GMIN..GMAX), else 0.
static int grid_of(int64_t x, int64_t y) { for (int g = GMAX; g >= GMIN; g--) if (on_grid(x, g, TOL) && on_grid(y, g, TOL)) return g; return 0; }
// A cursor: an edit's last points (p[0] newest), how many, the last x bucket and predictor used there.

typedef struct { int64_t x[3], y[3]; int n; int lb; int mode; int g, gl; } Cursor; // g: its pixel grid (2^g units; 0 none), gl: the last node's
static void cursors_init(Cursor *c) { for (int i = 0; i < K; i++) { memset(&c[i], 0, sizeof(Cursor)); c[i].lb = 20; } }
// Predictors: 0 the last point; 1 the last step again; 2, 3 the last step turned left, right;
// 4 the parallelogram's fourth corner (a rectangle's last corner). Unavailable ones fall back to 0.
static void predict(const Cursor *c, int mode, int64_t *x, int64_t *y) {
  int64_t x0 = c->x[0], y0 = c->y[0];
  if (mode == 0 || c->n < 2 || (mode == 4 && c->n < 3)) { *x = x0; *y = y0; return; }
  int64_t dx = x0 - c->x[1], dy = y0 - c->y[1];
  switch (mode) {
    case 1: *x = x0 + dx; *y = y0 + dy; break;
    case 2: *x = x0 - dy; *y = y0 + dx; break;
    case 3: *x = x0 + dy; *y = y0 - dx; break;
    default: *x = x0 + c->x[2] - c->x[1]; *y = y0 + c->y[2] - c->y[1]; break;
  }
}
static void cursor_update(Cursor *c, int pick, int mode, int64_t x, int64_t y, int bmax, int bxv) {
  Cursor n; int gn = grid_of(x, y);
  if (bmax > NEWT) { memset(&n, 0, sizeof n); n.x[0] = x; n.y[0] = y; n.n = 1; n.lb = bxv; n.gl = gn; n.g = 0; memmove(&c[1], &c[0], (K - 1) * sizeof(Cursor)); }
  else {
    n = c[pick];
    n.x[2] = n.x[1]; n.y[2] = n.y[1]; n.x[1] = n.x[0]; n.y[1] = n.y[0]; n.x[0] = x; n.y[0] = y;
    if (n.n < 3) n.n++;
    n.lb = bxv; n.mode = mode; n.g = gn < n.gl ? gn : n.gl; n.gl = gn;
    memmove(&c[1], &c[0], pick * sizeof(Cursor));
  }
  c[0] = n;
}
#define TB log2tree(K)


// A node's position from cursor c, predictor md: on the cursor's grid, as
// steps in pixels and the rounding remainder; else the residual in units.
static int pos_cost(const Cursor *c, int md, int64_t x, int64_t y) {
  int64_t px, py; predict(c, md, &px, &py);
  if (c->g && on_grid(x, c->g, TOL) && on_grid(y, c->g, TOL))
    return bucket(zz((round_to(x, c->g) - round_to(px, c->g)) >> c->g)) + bucket(zz((round_to(y, c->g) - round_to(py, c->g)) >> c->g)) + 3;
  return bucket(zz(x - px)) + bucket(zz(y - py)) + (c->g ? 1 : 0);
}
static int enc_pos(Enc *e, Models *m, const Cursor *c, int md, int64_t x, int64_t y, int *bxo) {
  int64_t px, py; predict(c, md, &px, &py);
  int lb = c->lb > 23 ? 23 : c->lb;
  if (c->g) {
    int g = c->g, on = on_grid(x, g, TOL) && on_grid(y, g, TOL);
    cat = 2; enc_bit(e, &m->ongrid[g][0], on);
    if (on) {
      uint64_t kx = zz((round_to(x, g) - round_to(px, g)) >> g), ky = zz((round_to(y, g) - round_to(py, g)) >> g);
      cat = 2; enc_val(e, m->gx[g], m->gtopx, kx); int bx = bucket(kx);
      cat = 4; enc_val(e, m->gy[bx], m->gtopy, ky);
      cat = 3; enc_tree(e, m->ex, 2, (int)(x - round_to(x, g)) + 1);
      cat = 5; enc_tree(e, m->ey, 2, (int)(y - round_to(y, g)) + 1);
      *bxo = bx + g; return (bx > bucket(ky) ? bx : bucket(ky)) + g;
    }
  }
  uint64_t ux = zz(x - px), uy = zz(y - py);
  cat = 2; enc_val(e, m->bx[lb], m->topx, ux); int bx = bucket(ux), by = bucket(uy);
  cat = 4; enc_val(e, m->by[bx], m->topy, uy);
  *bxo = bx; return bx > by ? bx : by;
}
static int dec_pos(Dec *d, Models *m, const Cursor *c, int md, int64_t *x, int64_t *y, int *bxo) {
  int64_t px, py; predict(c, md, &px, &py);
  int lb = c->lb > 23 ? 23 : c->lb;
  if (c->g) {
    int g = c->g;
    if (dec_bit(d, &m->ongrid[g][0])) {
      uint64_t kx = dec_val(d, m->gx[g], m->gtopx); int bx = bucket(kx);
      uint64_t ky = dec_val(d, m->gy[bx], m->gtopy);
      int rx = dec_tree(d, m->ex, 2) - 1, ry = dec_tree(d, m->ey, 2) - 1;
      *x = round_to(px, g) + (unzz(kx) << g) + rx; *y = round_to(py, g) + (unzz(ky) << g) + ry;
      *bxo = bx + g; return (bx > bucket(ky) ? bx : bucket(ky)) + g;
    }
  }
  uint64_t ux = dec_val(d, m->bx[lb], m->topx); int bx = bucket(ux);
  uint64_t uy = dec_val(d, m->by[bx], m->topy);
  *x = px + unzz(ux); *y = py + unzz(uy);
  *bxo = bx; return bx > bucket(uy) ? bx : bucket(uy);
}

static size_t encode_group(const int64_t *ids, const int32_t *xs, const int32_t *ys, int n, int64_t base, uint8_t *out) {
  static Models m; models_init(&m); Cursor c[K]; cursors_init(c);
  Enc e; enc_init(&e, out);
  int64_t prev = base - 1; int pg = 0, pc = 0;
  enc_raw(&e, n, 17);
  for (int i = 0; i < n; i++) {
    uint64_t g = (uint64_t)(ids[i] - prev - 1); prev = ids[i];
    cat = 0; enc_val(&e, m.gapb[pg < 7 ? pg : 7], m.topg, g); pg = bucket(g);
    // The cheapest cursor and predictor, by bits.
    int best = 0, bmode = 0, bestcost = 1 << 30;
    for (int k = 0; k < K; k++) for (int md = 0; md < NP; md++) {
      int cost = pos_cost(&c[k], md, xs[i], ys[i]) + (k ? 2 : 0) + (md != c[k].mode);
      if (cost < bestcost) { bestcost = cost; best = k; bmode = md; }
    }
    cat = 1; enc_tree(&e, m.cur[pc < 2 ? pc : 2], TB, best); pc = best;
    enc_tree(&e, m.mode[c[best].mode][c[best].n], 3, bmode);
    int bxv, bmax = enc_pos(&e, &m, &c[best], bmode, xs[i], ys[i], &bxv);
    cursor_update(c, best, bmode, xs[i], ys[i], bmax, bxv);
  }
  enc_flush(&e);
  return e.n;
}
static int decode_group(const uint8_t *in, int64_t base, int64_t *ids, int32_t *xs, int32_t *ys) {
  static Models m; models_init(&m); Cursor c[K]; cursors_init(c);
  Dec d; dec_init(&d, in);
  int n = dec_raw(&d, 17); int64_t prev = base - 1; int pg = 0, pc = 0;
  for (int i = 0; i < n; i++) {
    uint64_t g = dec_val(&d, m.gapb[pg < 7 ? pg : 7], m.topg); pg = bucket(g);
    ids[i] = prev + 1 + g; prev = ids[i];
    int best = dec_tree(&d, m.cur[pc < 2 ? pc : 2], TB); pc = best;
    int bmode = dec_tree(&d, m.mode[c[best].mode][c[best].n], 3);
    int64_t x, y; int bxv, bmax = dec_pos(&d, &m, &c[best], bmode, &x, &y, &bxv);
    xs[i] = (int32_t)x; ys[i] = (int32_t)y;
    cursor_update(c, best, bmode, x, y, bmax, bxv);
  }
  return n;
}

int main(int argc, char **argv) {
  FILE *f = fopen(argv[1], "rb"); uint64_t n; if (fread(&n, 8, 1, f) != 1) return 1;
  int64_t *ids = malloc(n * 8); int32_t *xs = malloc(n * 4), *ys = malloc(n * 4);
  if (fread(ids, 8, n, f) != n || fread(xs, 4, n, f) != n || fread(ys, 4, n, f) != n) return 1;
  uint8_t *buf = malloc(GROUP * 40 + 64);
  int64_t *di = malloc(GROUP * 8); int32_t *dx = malloc(GROUP * 4), *dy = malloc(GROUP * 4);
  size_t total = 0, groups = 0; double tdec = 0, tenc = 0; uint64_t i = 0;
  while (i < n) {
    int64_t g = ids[i] / GROUP, base = g * GROUP; uint64_t j = i; while (j < n && ids[j] / GROUP == g) j++;
    struct timespec a, b; clock_gettime(CLOCK_MONOTONIC, &a);
    size_t sz = encode_group(ids + i, xs + i, ys + i, (int)(j - i), base, buf);
    clock_gettime(CLOCK_MONOTONIC, &b); tenc += (b.tv_sec - a.tv_sec) + (b.tv_nsec - a.tv_nsec) / 1e9;
    clock_gettime(CLOCK_MONOTONIC, &a);
    int m = decode_group(buf, base, di, dx, dy);
    clock_gettime(CLOCK_MONOTONIC, &b); tdec += (b.tv_sec - a.tv_sec) + (b.tv_nsec - a.tv_nsec) / 1e9;
    if (m != (int)(j - i) || memcmp(di, ids + i, m * 8) || memcmp(dx, xs + i, m * 4) || memcmp(dy, ys + i, m * 4)) { fprintf(stderr, "MISMATCH in group %lld\n", (long long)g); return 2; }
    total += sz + 8; groups++; i = j;  // (+8: the group's offset in the file)
  }
  for (int c = 0; c < 6; c++) printf("  %-9s %.2f bits/node\n", CAT[c], cost[c] / n);
  printf("K=%d NEWT=%d SHIFT=%d: %llu nodes, %zu groups, %.3f B/node, decode %.1f ms/group (%.0f M nodes/s), round trip exact; encode %.2f M nodes/s\n",
    K, NEWT, SHIFT, (unsigned long long)n, groups, (double)total / n, tdec / groups * 1000, n / tdec / 1e6, n / tenc / 1e6);
  return 0;
}
