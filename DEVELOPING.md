# Developing Chat Maps

Prototype of a fully in-browser tool for designing custom maps via chat.
A rule-based reader turns each message into a short list of actions (add a
layer, replace one, restyle, set the area); messages it can't read get
"did you mean" suggestions from the catalog. The app carries the actions out
on the map spec: matching phrases to OSM tags, looking up places.
OSM features are read straight from OpenPlanetData's daily planet
[GOB](js/gob/README.md) with HTTP range requests, then drawn with MapLibre.
Maps export to PNG (with the basemap) or GeoJSON.

**Status:** exploratory.

The map's area is the map view, unless you name places (in the chat or the
Area box): then layers keep only what falls inside those places' outlines.

Run `npm run serve` and open http://localhost:8000/ (the map is at `/map`).
It serves the folder the way Cloudflare does, with `/map` from `map.html`; a
plain static server works too if you open `/map.html`. Run tests with `npm test`.
Both use the sources as they are: no build needed while working.

What Cloudflare serves is `dist/`, made by `tools/build.mjs` when `npm ci` runs
(`npm run build` reruns it; not in git): the repo's files, minus those
`.assetsignore` lists, with the map's code bundled and minified into
`js/map/main.<hash>.js` (plus `chunk.<hash>.js` for code loaded with
`import()`), which `map.html` is rewritten to load, and the worker that reads
OSM data the same way (`js/map/gobworker.<hash>.js`). Those hashed files are
cached for good (`dist/_headers`); everything else, `map.html` included, is
checked on every visit, so a new deploy reaches everyone on their next visit.
`node tools/serve.mjs 8000 dist` serves the build.

## The site

- `/` is `index.html`, the home page, written by hand.
- `/map` is `map.html`, the app. Links made before the map moved (`/#m=…`,
  `/#map=…`) still work: the home page sends them on to `/map`.
- `/blog` is the blog. Write a post as Markdown in `blog/posts/<slug>.md`
  (`blog/posts/example.md` shows the format), run `npm run blog`, and commit
  the pages it writes (`blog.html`, `blog/<slug>.html`, `blog/feed.xml`).
  The deploy doesn't make them; a test fails if those pages are out of date.
  Each picture's title says whose map it shows, and its credit goes under it:
  `![…](https://… "osm")` for OpenStreetMap (Chat Maps screenshots), `"google"`,
  `"none"` for a picture that isn't a map, or the credit itself as Markdown. A post
  with a picture that has no title doesn't build.
- Pictures (blog posts, the home page's gallery) live in the chat-maps R2
  bucket, not the repo: `node tools/media.mjs blog shot.webp` uploads one and
  prints the address to use (`https://files.furfle.com/site/blog/…`).
  It needs a Cloudflare API token that can edit R2, in `CLOUDFLARE_API_TOKEN`.
- `/about` and `/help` are `about.html` and `help.html`. `css/site.css` styles
  every page but the map.

## Layout

`js/main.js` is the page's entry point (the UI); the rest of `js/` is in four folders:

- `js/map/core/`: the app itself.
- `js/map/plugins/`: facts that layers get from elsewhere (GTFS frequencies, piste
  colours, base lifts), or a layer's features when they aren't in
  OpenStreetMap (a layer with `source` instead of tags: census areas, built
  in [chat-maps/data-census](https://github.com/chat-maps/data-census); a
  Google Sheet's rows placed by address), one folder per
  plugin; `js/map/plugins/index.js` lists them and says what a plugin is.
- `js/gob/`: the GOB reader.
- `js/lib/`: third-party code the browser runs (polygon-clipping, tz-lookup, flatgeobuf), made from `node_modules` by `tools/deps.mjs` when `npm ci` runs, one self-contained ES module each. Not in git: to change a version, change `package.json`.

The files:

- `js/gob/`: self-contained GOB reader. It has its own [README](js/gob/README.md).
- `js/map/core/data.js`: the app's adapter to the reader (layer → filter → GeoJSON).
  The reader runs in a worker (`js/map/core/gobworker.js`) so decoding tiles doesn't
  freeze the page; queries name their test (`js/map/core/filters.js`) and get back
  only the features that match (and that are in the area, when asked).
- `js/map/core/tilestore.js`: keeps downloaded map data in browser storage (Cache Storage) for the current nightly build.
- `js/map/core/catalog.js`, `data/catalog.json`: phrase → OSM tags.
- `js/map/core/places.js`: place search as you type, over a
  static index of ~543k places: one file in the R2 bucket, read with range
  requests ([chat-maps/prefixshards](https://github.com/chat-maps/prefixshards), our own small MIT library, bundled into `js/lib/` like the others), which the
  pointer `site/places/latest.json` in the bucket names. Tests and the bench download it once into `out/`
  (`tools/local-places.mjs`). It and the boundary file (`js/map/core/boundaries.js`)
  are built from OSM (#1) in
  [chat-maps/data-places](https://github.com/chat-maps/data-places), whose
  README describes both formats; their line format and FlatGeobuf reader
  come from that repo too (a dependency, bundled into `js/lib/`), so the app
  and the builder agree.
- `js/map/core/area.js`: which features fall inside the area.
- `js/map/core/labels.js`: where feature names go, on the map and in PNG exports.
- `js/map/core/bundle.js`: routes that share a street, drawn side by side.
- `js/map/core/parse.js`: a rule-based reader for short requests ("parks and schools
  in Guelph", "remove the schools"), or nothing when any word is unaccounted
  for.
- `js/map/core/interpret.js`: a chat message + the map → the changed map (parser,
  then actions, then place lookup; suggestions when not understood). The app
  and the bench both use it.
- `tools/bench.mjs`, `tools/bench-cases.mjs`: ~150 test requests, plus a
  held-out set of real messages (look only at its score), run through
  `interpret`, each checked on the resulting map; scores by category.
  `node tools/bench.mjs [--holdout]`. `tools/log-cases.mjs` turns a session
  log into case skeletons, every third one for the held-out set.
- `js/map/plugins/transit/gtfs.js`: how
  often transit routes run, from GTFS timetables, for "frequent transit" and
  "bus routes by frequency". The data is built in
  [chat-maps/data-transit](https://github.com/chat-maps/data-transit) (its
  README has the feeds and the file format): the Mobility Database's
  catalogue for Canada and the US, plus any feeds listed by hand. Routes
  match a feed by their OSM `network` (else `operator`) against the feed's
  agency names (loosely: case, accents, initials), or names listed for it in
  that repo's `feeds.json`. Its "Transit data"
  workflow rebuilds every feed weekly and publishes small JSON files (a few KB
  per agency) to the R2 bucket, under `site/transit/<version>/`, named by the
  pointer `site/transit/latest.json`, which the app reads. A local build
  there with `--out ../website/data/transit` (gitignored here) is what
  the app prefers when present. Routes match by number within their
  network; routes no feed has show as having no timetable data (OSM's
  `interval` tags aren't used). A layer of stops can show only the stops of
  the routes on the map ("only the bus stops on these routes"): the routes'
  stop and platform members in OSM. The feeds behind the routes shown are
  credited in the map's attribution and in PNG exports, each linked (as in
  the route popup) to the feed's Mobility Database page: provider, licence and
  source, where agencies' own licence links tend to break.
- `about.html`: what Chat Maps is, who makes it, data sources, terms and privacy (linked from the header).
- `img/`: the logo (`logo.svg`, a chat bubble with a map pin) and its PNG
  favicons; sketches of other ideas are in `design/`.
- `js/map/core/colors.js`: Tailwind's colour palette: default layer colours and colour
  names in requests ("dark green", "emerald-600", "brown").
- `js/map/core/spec.js`, `js/map/core/svg.js`, `js/main.js`: map spec, the exported picture (drawn as SVG, then made a PNG over the basemap), UI.
- `js/map/core/sheet.js`: the phone layout: the map fills the screen and the panel is
  a sheet over it (the chat box; drag up for Chat, Layers and Pins tabs).
- `js/map/core/mapdoc.js`, `js/persist.js`, `js/map/core/sharelink.js`: saved maps (see
  below); the session in localStorage is one, and so is a share link
  (`#map=1.…`, the map compressed into the URL).
- `js/map/core/pins.js`: pins, for places you're weighing up: "pin 35 Dekay St" (the
  address is found in the OSM data itself, `addr:*` tags), "pin kaufman
  lofts" (by name) or "Pin here" in the right-click popup. While there are
  pins, a panel right of the map lists them, with their names and notes to
  edit. Typing an address suggests matching ones in the area; "remove pin 2",
  "remove 35 dekay" and "rename pin 2 to …" work in the chat.

## Saved maps

A saved map is a small versioned document (`js/map/core/mapdoc.js`): the title, the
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
