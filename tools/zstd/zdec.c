// A zstd decoder for the browser (the name index's blocks, #334): zstd's own decoder
// (build/single_file_libs/zstddeclib.c), with dictionaries, and nothing of libc but
// memory: an allocator that only grows (a context and a few dictionaries, made once).
#include <stddef.h>
#include "zstddeclib.c"

extern unsigned char __heap_base;
static size_t top = 0;
void *malloc(size_t n) {
  if (!top) top = (size_t)&__heap_base;
  size_t at = (top + 15) & ~(size_t)15, end = at + n, have = __builtin_wasm_memory_size(0) * 65536;
  if (end > have && __builtin_wasm_memory_grow(0, (end - have + 65535) / 65536) == (size_t)-1) return 0;
  top = end;
  return (void *)at;
}
void *calloc(size_t n, size_t s) { void *p = malloc(n * s); if (p) __builtin_memset(p, 0, n * s); return p; }
void free(void *p) { (void)p; }
void *memcpy(void *d, const void *s, size_t n) { return __builtin_memcpy(d, s, n); }
void *memmove(void *d, const void *s, size_t n) { return __builtin_memmove(d, s, n); }
void *memset(void *d, int c, size_t n) { return __builtin_memset(d, c, n); }

static ZSTD_DCtx *dctx;
// Room for `n` bytes (input and output of the next call: each call reuses it).
static unsigned char *scratch; static size_t scratchSize;
__attribute__((export_name("room"))) unsigned char *room(size_t n) {
  if (n > scratchSize) { scratch = malloc(n); scratchSize = scratch ? n : 0; }
  return scratch;
}
// A dictionary, from its bytes at `p` (copied): its handle, 0 if it isn't one.
__attribute__((export_name("dictionary"))) ZSTD_DDict *dictionary(const void *p, size_t n) { return ZSTD_createDDict(p, n); }
// A frame's size once decompressed, as its header says (or a huge number: unknown, an error).
__attribute__((export_name("size"))) unsigned long long size(const void *src, size_t n) { return ZSTD_getFrameContentSize(src, n); }
// Decompresses `n` bytes at `src` into `dst` (room for `cap`), with dictionary `d` (0: none):
// its size, or -1.
__attribute__((export_name("decompress"))) long decompress(ZSTD_DDict *d, void *dst, size_t cap, const void *src, size_t n) {
  if (!dctx && !(dctx = ZSTD_createDCtx())) return -1;
  size_t r = d ? ZSTD_decompress_usingDDict(dctx, dst, cap, src, n, d) : ZSTD_decompressDCtx(dctx, dst, cap, src, n);
  return ZSTD_isError(r) ? -1 : (long)r;
}
