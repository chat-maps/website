# GOB reader

Reads OpenStreetMap features straight out of a GeoDesk **Geo-Object Bundle**
(`.gob`) in the browser, fetching only the tiles a query needs with HTTP
range requests. No server and no dependencies. It runs in browsers and in
Node 18+ (it needs `fetch` and `DecompressionStream`).

The default source is OpenPlanetData's daily planet build:
`https://download.openplanetdata.com/osm/planet/gob/v1/planet-latest.osm.gob`
(about 72 GB; it serves `206` range responses with `Access-Control-Allow-Origin: *`).

This folder is self-contained. Nothing in it imports from the rest of the
app, and the app uses it only through `index.js`.

## Interface

```js
import { openGob, matchTags, httpSource, DEFAULT_GOB_URL } from "./gob/index.js";

const gob = await openGob();          // reads header, catalog, metadata (~0.8 MB)
gob.info;                             // { guid, revision, timestamp, tileCount, size }

const fc = await gob.query({
  bbox: [-80.6, 43.42, -80.45, 43.5], // [west, south, east, north]
  filter: matchTags({ route: ["bus", "tram"] }, { types: ["relation"] }),
  onProgress: ({ phase, done, total, bytes, downloaded }) => {}, // phase: "tiles", then "relations"
  signal,                             // optional AbortSignal
});
// fc: GeoJSON FeatureCollection, plus fc.stats { tiles, extraTiles, bytes, incompleteRelations }
```

- `filter(tags, type, id)` is any predicate. `type` is `"node"`, `"way"` or
  `"relation"`; `id` is the OSM id (to pick one feature, e.g. a boundary). `matchTags(spec, { types })` builds one from
  `{ key: "value" | ["a", "b"] | "*" }`.
- Feature `id` is `"way/123"`. `properties` holds the OSM tags plus `@type`
  and `@id`. `@incomplete` marks a relation with members that could not be
  resolved, and `@clipped` marks a route cut to the loaded tiles. A route's
  `@stops` lists its stop and platform members that were loaded (`"node/123"`).
- Geometry:
  - nodes become Points
  - ways become LineStrings, or Polygons when GeoDesk classes them as areas
  - area relations (multipolygons, boundaries) become Polygon or MultiPolygon
    rings, assembled from member ways
  - other relations become MultiLineStrings of their member ways, or a
    MultiPoint when they have only nodes
- Area relations fetch extra tiles (up to `maxExtraTiles`, default 64) to
  close their rings. Linear relations use only the query's tiles.
- `openGob(source)` accepts any `{ read(offset, length, { signal }) -> Promise<Uint8Array> }`
  in place of a URL.
- `openGob(url, { store })` keeps the raw head and tile chunks in a
  persistent store, `{ get(key) -> Promise<Uint8Array|undefined>, put(key, bytes) }`
  (e.g. browser Cache Storage). Keys are `<guid>/head` and `<guid>/tile/<tip>`.
  Only the 64-byte header is read from the network on every open. Store
  errors are ignored, and a stored chunk that fails its CRC32C check is
  downloaded again. Deleting other builds' entries is up to the store's owner.
- Query `stats.downloaded` is the part of `stats.bytes` that came over the
  network.
- Decoded tiles are kept in an in-memory LRU (`tileCacheSize`, default 64).
- Lower-level access: `gob.tilesFor(bbox)` and `gob.loadTile(tip)`.

The archive GUID changes with every nightly build. One `openGob()` pins one
build. `httpSource` remembers the file's `Last-Modified` and throws
`GobChangedError` if the file is replaced mid-session; open it again to pick
up the new build. (The server ignores `If-Match`, so this is checked after
each response.)

## Files

| File | Purpose |
|---|---|
| `index.js` | Public interface: `openGob`, `query`, `matchTags`, `httpSource` |
| `archive.js` | Header, tile catalog, metadata, tile-pyramid walk |
| `tile.js` | Decoder for one tile |
| `geometry.js` | GeoJSON building, multipolygon ring assembly |
| `mercator.js` | GeoDesk int32 Mercator and the tile grid |
| `bytes.js` | Varints, CRC32C, raw-deflate "sealed chunks" |

Tests: `npm test` (offline). `GOB_LIVE=1 npm test` also queries the live planet file.

## Format notes

There is no published spec. These notes come from the source code:
`clarisma/geodesk-gol` (`src/tile/tes/TesReader.cpp`, `TesChecker.cpp`,
`src/gol/load/TileLoader.cpp`, `TileSaver.cpp`) and `clarisma/libgeodesk`
(`TileIndexWalker`, `Tile`, `Mercator`, `TagValues`). This reader is
AGPL-3.0 like geodesk-gol. All integers are little-endian.

**Archive.**
- Header (64 bytes):
  - magic `60 B0 F6 E0`
  - u16 major (2), u16 minor (0)
  - 16-byte GUID
  - u32 flags (bit 0: way-node IDs included)
  - u32 tileCount
  - u32 baseRevision, u32 revision
  - i64 timestamp (ms)
  - u32 metadataChunkSize
  - 12 reserved bytes
- Catalog: `tileCount` × `{u32 tip, u32 size}`, then a u32 CRC32C of header
  plus entries.
- Metadata: one sealed chunk.
- Tiles: sealed chunks, contiguous, in catalog order.

**Sealed chunk.** u32 uncompressed size, u32 CRC32C of the uncompressed bytes,
then raw DEFLATE (`DecompressionStream("deflate-raw")`).

**Metadata.** Sections of `u8 type, varint size, bytes`:
- PROPERTIES=1
- SETTINGS=2 (u16 zoomLevels bitmask first)
- TILE_INDEX=3 (u32 words)
- STRING_TABLE=4 (u16 count, then ShortVarStrings; #0 is "")
- INDEXED_KEYS=5

**Tile index.** This is GOL's tile index with page numbers zeroed.
- The root tile is tip 1.
- A tile with children has a u32 child mask at `tip+1` (u64 at `tip+1..2`
  when the zoom step is 3). Child entries start at `tip+2` (or `tip+3`).
- A child's slot is the number of mask bits below its position.
- If a child entry has `(v & 3) == 1`, the child has children of its own, and
  its real tip is `slot + ((v ^ 1) >> 2)`.
- Every tile in the pyramid holds features: parent tiles hold features too
  large for their children. So a bbox query visits every tile on the path
  down, not just leaves.
- The zoom levels on the planet are 0, 2, 4 … 12.

**Coordinates.** int32 Mercator:
- `x = round(4294967294.9999 * lon / 360)`
- `y = round(ln(tan((lat + 90)π/360)) * 4294967294.9999 / 2π)`

Tile `(z, col, row)` has left edge `(col − 2^(z−1)) · 2^(32−z)` and top edge
`2^31 − 1 − row · 2^(32−z)`.

**Tile body**, in order:
1. **Feature index.** varint count, then a varint `ref` per feature.
   - `ref == 0` advances the type (node → way → relation) and is not counted.
   - Otherwise `id = (ref >> 1) + prevId`, with `prevId` reset per type.
   - Bit 0 means the feature has a record in section 5. In a snapshot, every
     feature has one.
2. **Local strings.** varint count, then ShortVarStrings (a 1–2 byte length:
   7 bits, plus 8 more when the high bit is set).
3. **Shared tag tables.** varint count, then tables.
4. **Shared parent-relation tables.** varint count, then `varint size` and
   the table.
5. **Feature records**, in feature-index order.
6. **Removed features.** Like the feature index; empty in a snapshot.
7. **Export table.** varint `tagged`.
   - v2 if bit 0 is set: `count = tagged >> 2`, and refs are 1-based
     (0 means empty).
   - v1 otherwise: `count = tagged >> 1`, and refs are 0-based.
   - Entry `tex` names the local feature that other tiles reference as
     `(tip, tex)`.

**Sizes are in GOL bytes, not counts.** Tag tables, relation tables,
way-node tables and member tables are prefixed with the size they would have
in a GOL. Read entries until their GOL cost reaches that size:
- Local tag: 6 bytes, or 8 for a wide/string value. Global tag: 4, or 6.
- Local ref: 4 bytes.
- Foreign ref: 2 bytes, or 4 when tex is wide (12 bits for relation/way-node
  tables, 11 for member tables). A tip delta, when present, adds 2, or 4 when
  wide (beyond 15 bits).
- Member role: 2 bytes for a global string, 4 for a local one.

**Tag table.** varint `tagged`:
- `size = tagged & ~1`.
- If bit 0 is set, a varint gives local-tags size / 2, and local tags come
  first: `varint keyBits` (key = local string `keyBits >> 2`), then
  `varint value`.
- Global tags follow. Their keys are delta-coded:
  `keyBits = varint + (prev & 0xfffc)`, with key = global string `keyBits >> 2`.
- The value type is `keyBits & 3`:
  - 0: narrow number, `v − 256`
  - 1: global string
  - 2: wide number, mantissa `(v >> 2) − 256` with `v & 3` decimal places
  - 3: local string

**Feature record.** A u8 of flags:
- TAGS_CHANGED=1
- SHARED_TAGS=2
- RELATIONS_CHANGED=4
- GEOMETRY_CHANGED=8
- MEMBERS_CHANGED=16
- NODE_IDS_CHANGED (ways) / BBOX_CHANGED (relations)=32
- IS_AREA=64

Then the tags (a shared-table number, or an inline table), then, if
RELATIONS_CHANGED, a varint: 0 means none, odd means shared table `v >> 1`,
and even means an inline table of `v` bytes. The rest depends on type.
A running `prevXY` starts at the tile's bottom-left corner.
- **Node:** x and y as signed deltas from `prevXY`. They become the new `prevXY`.
- **Way:**
  - varint n, then n coordinates as signed deltas (the first relative to
    `prevXY`, which then becomes that first coordinate)
  - if NODE_IDS_CHANGED, n signed varints of node IDs
  - if MEMBERS_CHANGED, `varint size` and the way-node table (feature nodes
    only)
  - **Area ways omit the closing vertex.**
- **Relation:**
  - if BBOX_CHANGED: signed `minX, minY` from `prevXY` (which becomes them),
    then varint width and height
  - if MEMBERS_CHANGED: `varint size`, then members. Each is a varint:
    - bit 0: foreign. `texDelta = zigzag(m >> 3)`. Bit 2 adds a signed tip
      delta.
    - otherwise local: feature index `m >> 2`
    - bit 1: the role changes; a varint follows. Bit 0 set means global string
      `>> 1`, otherwise local string `>> 1`.
  - The role carries over between members. The tip starts at 0x4000 and the
    tex at 0x400, and both accumulate deltas across the table.

**Multi-tile features.** A way or relation is stored, whole, in every tile it
overlaps, so results are deduplicated by type and ID. GeoDesk places each
feature at a zoom where it spans at most two tiles.
