# Chat map maker (local LLM + OSM)

Prototype of a fully in-browser tool for designing custom maps via chat.
An in-browser LLM (WebLLM/Qwen3 on WebGPU) turns each message into a short
list of actions, like function calls (add a layer, replace one, restyle,
set the area). The app carries them out on the map spec: matching phrases to
OSM tags, looking up places, checking layer ids. `tools/bench.mjs` replays
test requests through the same prompt against a local copy of the model.
OSM features are read straight from OpenPlanetData's daily planet
[GOB](js/gob/README.md) with HTTP range requests, then drawn with MapLibre.
Maps export to SVG or GeoJSON.

**Status:** exploratory.

The map's area is the map view, unless you name places (in the chat or the
Area box): then layers keep only what falls inside those places' outlines.

Serve the folder with any static server (e.g. `python3 -m http.server`) and
open it in a WebGPU browser (recent Chrome/Edge). Run tests with `npm test`.

## Layout

- `js/gob/`: self-contained GOB reader. It has its own [README](js/gob/README.md).
- `js/data.js`: the app's adapter to the reader (layer → filter → GeoJSON).
- `js/tilestore.js`: keeps downloaded map data in browser storage (Cache Storage) for the current nightly build.
- `js/catalog.js`, `data/catalog.json`: phrase → OSM tags.
- `js/places.js`, `data/places/`: place search as you type, over a static
  index of ~516k places, one file per 2-letter name prefix. Rebuild every few
  months with `npm run build:places` (reads Overture Maps over HTTP; takes a
  minute or two).
- `js/area.js`: which features fall inside the area.
- `js/labels.js`: where feature names go, on the map and in SVG exports.
- `js/spec.js`, `js/llm.js`, `js/svg.js`, `js/main.js`: map spec, model, export, UI.

## License

AGPL-3.0-only (see [LICENSE](LICENSE)). The GOB reader is derived from
GeoDesk's AGPL-3.0 source.

Map data © OpenStreetMap contributors (ODbL). Tag catalog derived from
iD's tagging schema (ISC). The place index in `data/places/` is ODbL, derived
from © OpenStreetMap contributors via Overture Maps Foundation (only fields
Overture attributes to OpenStreetMap), ranked with Wikidata QRank (CC0).
