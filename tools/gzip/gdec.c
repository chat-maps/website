// A gzip decoder for the browser: libdeflate's, with nothing of libc but memory (an
// allocator that only grows: one decompressor and one scratch buffer, made once).
#include <stddef.h>
extern unsigned char __heap_base;
static size_t top = 0;
void *malloc(size_t n) {
  if (!top) top = (size_t)&__heap_base;
  size_t at = (top + 15) & ~(size_t)15, end = at + n, have = __builtin_wasm_memory_size(0) * 65536;
  if (end > have && __builtin_wasm_memory_grow(0, (end - have + 65535) / 65536) == (size_t)-1) return 0;
  top = end;
  return (void *)at;
}
void free(void *p) { (void)p; }
void *memcpy(void *d, const void *s, size_t n) { return __builtin_memcpy(d, s, n); }
void *memmove(void *d, const void *s, size_t n) { return __builtin_memmove(d, s, n); }
void *memset(void *d, int c, size_t n) { return __builtin_memset(d, c, n); }
int memcmp(const void *a, const void *b, size_t n) { const unsigned char *x = a, *y = b; for (; n; n--, x++, y++) if (*x != *y) return *x - *y; return 0; }
#include "libdeflate.h"
static struct libdeflate_decompressor *d;
static unsigned char *scratch; static size_t scratchSize;
__attribute__((export_name("room"))) unsigned char *room(size_t n) {
  if (n > scratchSize) { scratch = malloc(n); scratchSize = scratch ? n : 0; }
  return scratch;
}
// Gunzips `n` bytes at `src` into `dst` (room for `cap`): its size, or -1 (also when
// it's more than one gzip member: it read only the first).
__attribute__((export_name("gunzip"))) long gunzip(void *dst, size_t cap, const void *src, size_t n) {
  if (!d && !(d = libdeflate_alloc_decompressor())) return -1;
  size_t in = 0, out = 0;
  return libdeflate_gzip_decompress_ex(d, src, n, dst, cap, &in, &out) == LIBDEFLATE_SUCCESS && in == n ? (long)out : -1;
}
