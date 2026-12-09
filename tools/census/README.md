# Census layers

Statistics Canada's 2021 census areas with a curated set of census values,
as [FlatGeobuf](https://flatgeobuf.org/) files that the app reads by HTTP
range requests: a map fetches only the areas in its view, as whole polygons
in GeoJSON.

## Published files

Under `https://chat-maps-r2.cldellow.com/census/2021/v1/`:

| File | Areas | Values |
|---|---|---|
| `census-2021-ct.fgb` | census tracts (6,247, in cities only) | the 79 in `fields.json` `profile` |
| `census-2021-da.fgb` | dissemination areas (57,936) | the same; *not yet published* |
| `census-2021-db.fgb` | dissemination blocks (~500k), including those where nobody lives | population, households, dwellings, land area, and each block's representative point (`lon`, `lat`) |
| `census-2021-db-points.fgb` | the representative points of blocks where people live, for heatmaps and dots (no ids or names, to stay small) | population, households, dwellings |
| `manifest.json` | what's published: per file its level, area count, size, build time and commit, and its fields | |

`v1` changes only if the files' shape does (property names or meanings), so
an open map never mixes two kinds. Rebuilds with the same shape replace files
in place.

The files are CORS-open (`*`) for `GET`/`HEAD` with `Range`.

## A feature

Geometry: MultiPolygon, WGS84, simplified (2 m blocks, 3 m DAs, 5 m tracts).
Properties:

- `id`: the area's DGUID (`2021S05079350001.00`), `level`: `db`, `da` or `ct`
- `csd`: the municipality (census subdivision) where most of its people live,
  for popups. Not a boundary: a tract may reach into the next one.
- `da` (blocks only): the DA it's in, for colouring blocks by their DA's values
- `lon`, `lat` (blocks only): StatCan's representative point, inside the
  block and placed where its people live
- the values in the file's fields, each `null` where Statistics Canada
  suppressed it (small areas) or it doesn't apply

The fields are described in `manifest.json`, and also in each file's
description (FlatGeobuf header metadata), as `{ name, kind, of?, label, group? }`.
`manifest.json` is the one to read: it's refreshed whenever `fields.json`
changes (labels, groups), while a file's header changes only when the file
is rebuilt.

- `group`: the heading a field goes under in the app's "colour by" list
  ("Housing", "Income", …). `groups` at the top of the manifest gives their
  order. Totals have none, since they aren't offered for colouring.

Kinds:

- `count`: a number of people, households or dwellings. Its `of` names the
  total it's a part of: `% renters` is `hh_renter / households_sample`.
  Counts and totals add up across areas.
- `total`: the denominator for counts of one population (`pop`,
  `households`, `households_sample`, `commute_total`, …).
- `median`: one area's median (income, age, rent, dwelling value). Doesn't
  combine across areas.
- `pct`: a percentage Statistics Canada gives only as such (unemployment,
  low income, renters spending 30%+). Across areas, weight by its `of` where
  it has one.
- `average`: one area's average (household size).
- `point`: a coordinate (`lon`, `lat`).

Density is `pop / land_km2`.

Things to say in the app:

- Counts are randomly rounded to multiples of 5, so small areas' shares are
  rough, and parts may not sum exactly to their total.
- Commuting and working at home are from May 2021, during COVID.
- Credit: "Statistics Canada, 2021 Census", under the Open Government
  Licence – Canada.

## Building

The originals are downloaded by hand (StatCan's site refuses scripts and CI)
and kept as `.tar.zst` in the bucket under `census/raw/2021/`:

| File | What |
|---|---|
| `2021_92-151_X` | Geographic Attribute File: every block, its DA, CT and CSD, population and dwellings |
| `lda_000b21f_e`, `lct_000b21f_e`, `ldb_000b21f_e` | cartographic boundary files (file geodatabase) |
| `98-401-X2021006_eng_CSV`, `98-401-X2021007_eng_CSV` | Census Profile, DAs and CTs |

```
pip install pyogrio shapely pyproj zstandard numpy
python3 tools/census/build.py --raw work/raw --out work/out --cma 935   # Victoria
python3 tools/census/build.py --raw work/raw --out work/out --levels ct # Canada
```

`--raw` caches the originals (downloaded from the bucket if missing).
Values are chosen in `fields.json`: an `id` is a `CHARACTERISTIC_ID` in the
Census Profile CSVs (`ids` sums several). The "Census data" GitHub Action
builds and publishes, when run by hand (Actions → Census data → Run
workflow, choosing the levels, or `manifest` after changing only labels or
groups); it alone holds the bucket's keys.
