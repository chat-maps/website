# Chat map maker (local LLM + OSM)

Prototype of a fully in-browser tool for designing custom maps via chat:
an in-browser LLM (WebLLM/Qwen3 on WebGPU) turns requests into a map spec,
and OSM features are filtered and drawn with MapLibre, with SVG/GeoJSON export.

**Status:** exploratory. The data layer currently calls Overpass/Nominatim and
is slated to be replaced by a local GOB reader. See [NOTES.md](NOTES.md).

Serve the folder with any static server (e.g. `python3 -m http.server`) and
open it in a WebGPU browser (recent Chrome/Edge).

Map data © OpenStreetMap contributors (ODbL). Tag catalog derived from
iD's tagging schema (ISC).
