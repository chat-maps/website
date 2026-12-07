# Handoff notes: chat-driven, fully local OSM map maker

Read this before changing anything. It records what was decided, what exists,
and what's next. Written at the end of an exploratory chat session (2026-12-07).

## Goal

A page on GitHub Pages where a person describes a map in plain language
("draw a basemap with the Kitchener-Waterloo civic boundaries and its transit
routes") and gets a styled map back (interactive preview + SVG/GeoJSON export).

**Constraint: no online API services.** Everything runs in the browser.
Static files hosted by *someone else* are fine (and preferred: we don't want
to host or generate data ourselves).

## Decisions so far

1. **LLM:** small model in-browser via WebLLM/WebGPU (Qwen3 1.7B–4B). The model
   never touches geometry. It only fills small JSON schemas (grammar-constrained
   decoding): a structured "intent" for a new map, or "edits" to the current map.
2. **The map spec is the query language.** A spec is places/bbox plus an ordered
   list of layers, each holding an OSM tag filter and a style. No Overpass QL.
3. **Phrase → tags is deterministic.** A catalog built from iD's presets
   (`@openstreetmap/id-tagging-schema`) plus a few curated concepts, scored
   against the user's phrase and the model's tag guess. Users can switch the
   concept per layer.
4. **Data:** read OpenPlanetData's daily planet **GOB** (Geo-Object Bundle)
   directly from the browser, fetching only the tiles we need with HTTP range
   requests:
   `https://download.openplanetdata.com/osm/planet/gob/v2/planet-latest.osm.gob`
5. **Our own minimal GOB reader** in JS, tuned to our needs (tag filter + bbox →
   GeoJSON). Rejected alternatives:
   - Vendoring Bypass Web (bypass-web.pages.dev): it does this already, but it
     brings a whole Overpass QL interpreter we don't want, and it's AGPL and
     experimental.
   - libgeodesk → WASM: it's mmap-oriented, which in the browser means the
     whole GOL has to sit in memory.
   - regol (Rust, Apache-2.0) → WASM: viable fallback.
   - Self-built extracts (GitHub Action → our own format): rejected. We don't
     want to host or generate data.

## What's in this repo

No build step; plain ES modules.

| File | Status | Purpose |
|---|---|---|
| `index.html`, `css/app.css`, `js/main.js` | keep | UI: chat log, layer list (concept picker, colour, width, dash, fill), manual controls, spec JSON editor, exports |
| `js/llm.js` | keep, **untested on a GPU** | WebLLM wrapper. `parseRequest` (new map) and `editRequest` (follow-ups) use JSON schemas. Uses `extra_body.enable_thinking=false` for Qwen3 and picks q4f16 or q4f32 by `shader-f16` support |
| `js/catalog.js` | keep, unit-tested in Node | Phrase + tag guess → concept → tags. `resolveFeature`, `search`, `parseTagGuess` |
| `js/spec.js` | keep | Spec model, `specFromParse`, `applyEdits`, `describeSpec` |
| `js/svg.js` | keep | SVG export of the current view (Web Mercator) |
| `js/overpass.js` | **replace** | Temporary data layer (online Overpass + osmtogeojson). To be replaced by the GOB reader |
| `js/geocode.js` | **replace** | Temporary Nominatim place lookup. Replace with a lookup in the data itself (e.g. `boundary=administrative` + `name`) |
| `vendor/osmtogeojson.js` | probably drop | Only needed by the Overpass path |
| `data/catalog.json` | generated | ~1,680 concepts. Rebuild with `npm install && node tools/build-catalog.mjs` |
| `tools/curated.json` | keep | Hand-written concepts (admin levels by name, "transit routes", etc.) |

Spot checks of phrase → tags that pass today: civic boundaries → `boundary=administrative admin_level=8`
(relations); transit routes → `type=route route=bus|light_rail|tram|train|subway|trolleybus`;
schools → `amenity=school`; churches → `amenity=place_of_worship religion=christian`;
nonsense → no match.

## GOB format notes (from reading geodesk-gol source)

There is **no published spec**. The source of truth is code:
`clarisma/geodesk-gol` (`src/tile/tes/*`, `src/gol/load/TileLoader.cpp`;
AGPL-3.0-only) and `clarisma/libgeodesk` (LGPL-3.0). In the source a GOB is a
"TES archive".

- **Header (64 bytes):** magic `0xE0F6B060` (bytes `60 B0 F6 E0`), u16 major=2,
  u16 minor=0, 16-byte GUID (tileset ID; changes with each nightly build), u32
  flags (bit 0 = WAYNODE_IDS), u32 tileCount, u32 baseRevision, u32 revision,
  DateTime revisionTimestamp, u32 metadataChunkSize, 3×u32 reserved.
- **Catalog:** `tileCount` × `{u32 tip, u32 size}` right after the header. Tile
  data starts at `64 + 8*tileCount + metadataChunkSize`; each tile's offset is
  the running sum of `size`.
- **Metadata chunk:** compressed ("sealed chunk", see `Zip::uncompressSealedChunk`).
  Sections by `TesMetadataType`: PROPERTIES=1, SETTINGS=2, TILE_INDEX=3,
  STRING_TABLE=4, INDEXED_KEYS=5. We need TILE_INDEX (tip → tile in the
  pyramid) and STRING_TABLE (global strings).
- **Tiles:** DEFLATE + checksum (`TesParcel::uncompress`; check whether it's
  zlib-wrapped or raw). Use the browser's `DecompressionStream`.
- **Tile body**, in order (`TesReader::read`):
  1. Feature index: varint count, then per feature a varint `ref`. `ref==0` moves
     to the next type (node → way → relation). Otherwise `id = (ref>>1) + prevId`
     and bit 0 is the "changed/has record" flag.
  2. Local strings (ShortVarString: varint length + bytes).
  3. Shared tag tables. `taggedSize` bit 0 = has local keys. Local tags use key
     string refs; global tags use delta-coded keys `(keyBits>>2)`. `valueFlags =
     keyBits & 3`, where 3 means a local string value; other values are
     number/global-string types (check libgeodesk `TagValues` for the exact meaning).
  4. Shared relation tables (parent relations; we can probably skip these).
  5. Feature records, one per flagged feature, in node/way/relation order. Each
     starts with a flags byte (`TesFlags`: TAGS_CHANGED, SHARED_TAGS,
     RELATIONS_CHANGED, GEOMETRY_CHANGED, MEMBERS_CHANGED, …, IS_AREA=1<<6),
     then tags (shared ref or inline table) and an optional parent-relation table.
     - **Node:** first coordinate, as a signed-varint delta from the running
       `prevXY` (initialised to the tile's bottom-left).
     - **Way:** varint coordCount, first coordinate (delta from `prevXY`), then
       (coordCount-1) signed-varint delta pairs. Optional node IDs. Optional
       node table (foreign/local refs).
     - **Relation:** bbox (first coordinate + varint w,h) if BBOX_CHANGED. Then
       the member table: per member a varint with bit 0 = foreign, bit 1 =
       different role, bit 2 = different tile. A foreign member is `texDelta =
       zigzag(member>>3)`, plus a signed-varint `tipDelta` if in a different tile.
       A local member is `getFeature(member>>2)`. A role is a varint; bit 0 =
       global string code, else a local string.
  6. Removed features (empty for a full snapshot?).
  7. Export table (`readExports`): which local features can be referenced
     from other tiles by index (TEX).
- **Coordinates** are GeoDesk int32 Mercator. Convert using libgeodesk's
  `Mercator` helpers.
- **Multi-tile features:** a way or relation can appear in several tiles. The
  MULTITILE_WEST/NORTH flags are set from bbox vs. tile bounds, so dedupe by
  type+id.

## Known hard parts

- **Cross-tile relation members** (transit routes, city boundaries): resolve
  `(tipDelta, texDelta)` through the target tile's export table, so load
  neighbouring tiles too. Bypass Web has a known gap here (relations cut off at
  the edge of the area or tile).
- **Multipolygon ring assembly:** GOL doesn't store relation polygons, so we
  stitch member ways into rings ourselves.
- **Memory and bandwidth:** tiles are ~1 MB compressed. A city is roughly
  10–20 MB. Cache in OPFS.

## Open questions

1. **Licensing.** Our reader will be informed by AGPL/LGPL source. Either make
   this repo AGPL-3.0, or ask the GeoDesk team (OSM forum) for a format
   write-up and implement from that. Undecided, so there's no LICENSE file yet.
2. **CORS/Range on OpenPlanetData.** Unverified. Check in a browser console:
   ```js
   const r = await fetch("https://download.openplanetdata.com/osm/planet/gob/v2/planet-latest.osm.gob", {headers: {Range: "bytes=0-63"}});
   console.log(r.status, r.headers.get("content-range"), [...new Uint8Array(await r.arrayBuffer()).slice(0,4)].map(b=>b.toString(16)));
   ```
   Expect `206` and `60 b0 f6 e0`.
3. **Nightly tileset swap:** the GUID changes daily. Pin a session to one
   GUID, and invalidate the OPFS cache when it changes.
4. **Defaults assumed, not confirmed:** first target area Waterloo Region;
   model weights from Hugging Face and JS libraries from CDNs are acceptable;
   OSM reference tiles off by default; output is the interactive map + SVG
   (PMTiles later).

## Suggested next steps

1. Run the CORS check (above).
2. Spike: fetch header + catalog + metadata; decode the tile index and
   global strings; pick the tiles covering Waterloo Region; decode one tile;
   print feature counts and a few tagged features.
3. Ways → GeoJSON lines; nodes → points; tag filtering against a layer's `tags`.
4. Relations: routes as MultiLineString, boundaries as multipolygons
   (ring assembly), resolving cross-tile members.
5. Swap `js/overpass.js` and `js/geocode.js` for the reader. Make reference
   tiles off by default.
6. Test WebLLM end to end on a real GPU (`js/llm.js` has never run).
