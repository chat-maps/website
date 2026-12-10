# rangetrie

Search-as-you-type over hundreds of thousands of names, from one static file
on any host that serves HTTP range requests (S3, R2, GCS, most CDNs). No
server code, no index service.

The file is a prefix tree. A small directory of its branching blocks comes
with the first request, so any query, however long (a fast typist's, a
pasted one), costs at most two more round trips: the deepest branching
block it passes through, then the leaf under it. Blocks are small (usually
2–16 KB compressed), and those near the top of the tree arrive with the
first request too. A server that ignores `Range` still works: the browser
downloads the whole file once.

For 720,000 place names the file is 33 MB, the directory 7 KB, the first
request 64 KB, and a query from cold about two more requests of a few KB.

## Use

Build the file in Node:

```js
import { writeFileSync } from "node:fs";
import { build } from "rangetrie/build";

const bytes = build([
  { key: "Kitchener", score: 160, data: "Kitchener\tOntario, Canada" },
  { key: "Waterloo", score: 150, data: "Waterloo\tOntario, Canada" },
  // ...
]);
writeFileSync("places-v1.bin", bytes);
```

Read it in a browser (or Node 18+):

```js
import { open } from "rangetrie";

const index = await open("https://example.com/places-v1.bin");
const { records, complete } = await index.lookup("kitch");
records[0].text; // "Kitchener\tOntario, Canada"
```

`lookup` returns, best score first:

- rows whose key starts with the query ("kitch" finds "Kitchener"), and
- rows whose key the query starts with ("waterloo ontario" finds "Waterloo",
  so you can narrow by the words after the name yourself).

When `complete` is false, the query is short and matches many rows: you get
the best 50 (`keep`) of the first kind, plus every row of the second kind.

Give each build its own URL (put a hash or version in the name). A reader
holding blocks from one build cannot use blocks from another.

### Matching

Keys and queries are compared after the same normalization: NFKD, lowercase,
then everything that is not a letter or a digit removed, accents and spaces
included. "St. Albert", "st albert" and "Stalbert" are the same key; so are
"Zürich" and "zurich". The normalization is fixed, and its id is stored in
the file: a reader refuses a file built with another one.

### Options

`build(rows, { meta, blockBytes, keep })`

- `meta`: any JSON, available to readers as `index.meta`.
- `blockBytes` (16384): a prefix whose block would be bigger than this is
  split by the next character.
- `keep` (50): how many of its best rows a split prefix keeps in its own block.

`open(url, { fetch, initialBytes })`

- `fetch`: defaults to `globalThis.fetch`.
- `initialBytes` (65536): the size of the first request.

Requests carry only a `Range: bytes=a-b` header, which is CORS-safelisted, so a
cross-origin read needs no preflight. The server must allow your origin and
expose `Content-Range`.

## File format

All integers are little-endian. `uint` is an unsigned LEB128 varint.

Header, at offset 0 (24 bytes):

| bytes | field |
|---|---|
| 0–3 | magic `RTRI` |
| 4–7 | format version, u32 (3; the reader also reads 2, which has no directory) |
| 8–11 | metadata length, u32 |
| 12–19 | root block offset, u64 |
| 20–23 | root block length, u32 |

Metadata: UTF-8 JSON at offset 24:
`{"normalization": "...", "records": n, "blocks": n, "depth": n, "directory": bytes, "meta": {...}}`.

Directory, right after the metadata, raw DEFLATE: every block that has
children (a few percent of the blocks), breadth first, the root first.

```
uint  entry count
      per entry:
uint    parent's entry number (0 for the root itself)
uint    label length, then the label: what it adds to its parent's prefix
uint    block offset, from the root block's offset
uint    block length
uint    flags; bit 0: some keys are exactly its prefix
```

Blocks follow, breadth first, starting with the root (prefix ""). So a block's
children are contiguous, and the top of the tree is near the start of the file.
Siblings go busiest first, so the first read covers the common first letters.

Block:

| field | |
|---|---|
| flags, u8 | bit 0: leaf |
| first child's offset, 6 bytes, big-endian | 0 for a leaf |
| body | raw DEFLATE (RFC 1951) |

Body, once inflated:

```
uint  child count
      per child, the builder puts the children with the most rows first:
uint    label length, then the label's UTF-8 bytes: what the child adds to
        the prefix, one or more characters; no two children's labels start
        with the same character
uint    child block length; the first child's offset is in the block's
        header, and each next one follows the previous child
uint  record count
      per record, best first:
uint    key length, then the key's UTF-8 bytes, without the block's prefix
uint    score
uint    data length, then the data
```

A block for prefix P holds:

- a leaf: every row whose key starts with P;
- otherwise: every row whose key is exactly P, the best `keep` of the rest, and
  a child for each next character some key has. The child's label runs on as
  far as all of its keys agree (path compression), so a stretch of characters
  every key under it shares costs one block, not one per character.

To look up query Q: from the root, follow the child whose label starts with
Q's next character, while Q runs through the label or ends inside it. Take the rows whose key is exactly the prefix from each
block passed through, and from the last block every row whose key starts with Q
or is a prefix of Q.

With the directory, start instead at the deepest entry whose prefix Q starts
with, read alongside the entries above it flagged as having keys exactly
their prefix (for their rows), and walk on from there: one more block at
most.

## License

MIT
