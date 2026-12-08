# Chat Maps (OSM)

Prototype of a fully in-browser tool for designing custom maps via chat.
A rule-based reader turns each message into a short list of actions (add a
layer, replace one, restyle, set the area); messages it can't read get
"did you mean" suggestions from the catalog. The app carries the actions out
on the map spec: matching phrases to OSM tags, looking up places.
OSM features are read straight from OpenPlanetData's daily planet
[GOB](js/gob/README.md) with HTTP range requests, then drawn with MapLibre.
Maps export to SVG or GeoJSON.

**Status:** exploratory.

The map's area is the map view, unless you name places (in the chat or the
Area box): then layers keep only what falls inside those places' outlines.

Serve the folder with any static server (e.g. `python3 -m http.server`) and
open it in a browser. Run tests with `npm test`.

## Layout

- `js/gob/`: self-contained GOB reader. It has its own [README](js/gob/README.md).
- `js/data.js`: the app's adapter to the reader (layer → filter → GeoJSON).
  The reader runs in a worker (`js/gobworker.js`) so decoding tiles doesn't
  freeze the page; queries name their test (`js/filters.js`) and get back
  only the features that match (and that are in the area, when asked).
- `js/tilestore.js`: keeps downloaded map data in browser storage (Cache Storage) for the current nightly build.
- `js/catalog.js`, `data/catalog.json`: phrase → OSM tags.
- `js/places.js`, `data/places/`: place search as you type, over a static
  index of ~516k places, one file per 2-letter name prefix. Rebuild every few
  months with `npm run build:places` (reads Overture Maps over HTTP; takes a
  minute or two).
- `js/area.js`: which features fall inside the area.
- `js/labels.js`: where feature names go, on the map and in SVG exports.
- `js/bundle.js`: routes that share a street, drawn side by side.
- `js/parse.js`: a rule-based reader for short requests ("parks and schools
  in Guelph", "remove the schools"), or nothing when any word is unaccounted
  for.
- `js/interpret.js`: a chat message + the map → the changed map (parser,
  then actions, then place lookup; suggestions when not understood). The app
  and the bench both use it.
- `tools/bench.mjs`, `tools/bench-cases.mjs`: ~150 test requests, plus a
  held-out set of real messages (look only at its score), run through
  `interpret`, each checked on the resulting map; scores by category.
  `node tools/bench.mjs [--holdout]`. `tools/log-cases.mjs` turns a session
  log into case skeletons, every third one for the held-out set.
- `js/transit.js`, `tools/build-transit.mjs`, `data/transit/feeds.json`: how
  often transit routes run, from GTFS timetables, for "frequent transit" and
  "bus routes by frequency". The feeds are the Mobility Database's
  catalogue for the countries listed in `feeds.json` (every active feed that
  downloads without a key; Canada and the US so far), plus any listed by hand. Routes
  match a feed by their OSM `network` (else `operator`) against the feed's
  agency names (loosely: case, accents, initials), or names listed for it in
  `feeds.json`. The "Transit data" GitHub
  Action rebuilds every feed weekly and publishes small JSON files (a few KB
  per agency) to the `transit-data` branch, which the app reads; build
  locally with `node tools/build-transit.mjs` (into `data/transit/`, which
  the app prefers when present). Routes match by number within their
  network; routes no feed has show as having no timetable data (OSM's
  `interval` tags aren't used). A layer of stops can show only the stops of
  the routes on the map ("only the bus stops on these routes"): the routes'
  stop and platform members in OSM. The feeds behind the routes shown are
  credited in the map's attribution and in SVG exports, each linked (as in
  the route popup) to the feed's Mobility Database page: provider, licence and
  source, where agencies' own licence links tend to break.
- `about.html`: what Chat Maps is, who makes it, data sources, terms and privacy (linked from the header).
- `img/`: the logo (`logo.svg`, a chat bubble with a map pin) and its PNG
  favicons; sketches of other ideas are in `design/`.
- `js/colors.js`: Tailwind's colour palette: default layer colours and colour
  names in requests ("dark green", "emerald-600", "brown").
- `js/spec.js`, `js/svg.js`, `js/main.js`: map spec, export, UI.
- `js/sheet.js`: the phone layout: the map fills the screen and the panel is
  a sheet over it (the chat box; drag up for Chat, Layers and Pins tabs).
- `js/mapdoc.js`, `js/persist.js`, `js/sharelink.js`: saved maps (see
  below); the session in localStorage is one, and so is a share link
  (`#map=1.…`, the map compressed into the URL).
- `js/pins.js`: pins, for places you're weighing up: "pin 35 Dekay St" (the
  address is found in the OSM data itself, `addr:*` tags), "pin kaufman
  lofts" (by name) or "Pin here" in the right-click popup. While there are
  pins, a panel right of the map lists them, with their names and notes to
  edit. Typing an address suggests matching ones in the area; "remove pin 2",
  "remove 35 dekay" and "rename pin 2 to …" work in the chat.

## Saved maps

A saved map is a small versioned document (`js/mapdoc.js`): the title, the
places (OSM ids), per layer its OSM tags, element types, style and
excluded features, and the pins. Not the data, which is read again (an old map shows
today's OSM), and not the editor's working state (which layers "it" means,
the parser's alternatives), which a reload forgets.

- Adding an optional field: nothing to do. Unknown fields are ignored;
  missing or broken ones get defaults; layers that can't be drawn are dropped.
- Renaming a field or changing what it means: bump `DOC_VERSION`, add an
  upgrade step to `UPGRADES`, and add a fixture of the new version to
  `test/fixtures/maps/` (keep the old ones: every version must keep opening).
- A map from a newer version is refused with a reason, not misread.

## License

AGPL-3.0-only (see [LICENSE](LICENSE)). The GOB reader is derived from
GeoDesk's AGPL-3.0 source.

Map data © OpenStreetMap contributors (ODbL). Tag catalog derived from
iD's tagging schema (ISC). The place index in `data/places/` is ODbL, derived
from © OpenStreetMap contributors via Overture Maps Foundation (only fields
Overture attributes to OpenStreetMap), ranked with Wikidata QRank (CC0). Colours are Tailwind CSS's palette
(MIT, © Tailwind Labs Inc.). Transit timetables come from each agency's open
GTFS feed, by way of the Mobility Database (see `data/transit/feeds.json`),
under that agency's open data licence (each built feed file records it).
