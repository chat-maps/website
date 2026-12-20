> [!CAUTION]
> LLM-generated and not yet reviewed by a human.

# Planet build timings

What a planet build with `tools/goblin/pipeline.sh planet` costs, step by step, so a later build can be compared with it. Times and peak memory are from the build's `steps.log`; the rest from its other logs.

Each build's record (`tools/goblin/baseline.sh`: its logs, index files, output sizes, machine and commit) is uploaded beside it, as `NAME-baseline`: https://files.furfle.com/site/goblin/planet-YYYYMMDD-baseline/.

## 2026-12-20: every shape its own, and uploads during the build

The first planet with every shape its own (IDS none, #608, PR 615): buildings, woods and streams keep their own outlines in place of borrowing the basemap's, so there's no `ids` step, and the packs are a quarter bigger. The name index files each crossing under both streets (#575), and its rows carry their OSM ids (#564). It also writes `qrank.bin` (#596), skips border lines for towns' countries (#583), and places ways at their label points (#582). The head columns' counts are exact (#585, `tallies.bin`). The packs upload with rclone while the name index builds (PR 622).

Compared with planet-20261219, which isn't written up here; its record is at https://files.furfle.com/site/goblin/planet-20261219-baseline/.

- **Machine:** the same: 8 cores (AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 242 GB of 301 GB used after the build.
- **Code:** commit `c87e282`.
- **Input:** the planet GOB of 2026-12-20, 72.8 GB.
- **Total:** 1 h 28 min to build, then 1 min 24 s of upload after it (the packs' 3 min 56 s ran beside the names step). planet-20261219: 1 h 58 min, then 21 min.
- **Its files:** https://files.furfle.com/site/goblin/planet-20261220-baseline/

| Step | Time | Peak memory | planet-20261219 | What it made |
|---|---:|---:|---:|---|
| gob | 1 min 35 s | 0.1 GB | 1 min 14 s, 0.1 GB | the planet GOB, downloaded |
| ids | (none) | | 13 min 17 s, 7.8 GB | (none since #608) |
| build | 28 min 36 s | 8.7 GB | 34 min 46 s, 8.5 GB | the sidecar |
| themed | 9 min 7 s | 4.9 GB | 8 min 42 s, 4.7 GB | packs: 59,183 tiles, 25.2 GB |
| cellparts | 38 s | 0.5 GB | 29 s, 0.5 GB | the packs' parts, cut at cells |
| kinds | 16 min 57 s | 4.2 GB | 17 min 1 s, 4.4 GB | the by-kind copy: 11.6 GB |
| areacopy | 4 min 47 s | 4.2 GB | 5 min 24 s, 4.3 GB | the named-areas copy: 1.8 GB |
| columns | 32 s | 4.9 GB | 37 s, 5.0 GB | head columns: 133 MB, counts 90 MB |
| crossings | 1 min 59 s | 2.8 GB | 2 min 11 s, 2.8 GB | 37.6M street crossings |
| tilesbin | 2 s | 0.4 GB | 2 s, 0.4 GB | tiles.bin, in pieces |
| kindspieces | 2 s | 0.3 GB | 2 s, 0.3 GB | the by-kind directory, in pieces |
| areas | 2 s | 0.2 GB | 2 s, 0.1 GB | 54 areas for the name index |
| qrank | 16 s | 0.0 GB | (not timed) | QRank's SQLite copy, downloaded |
| names | 23 min 24 s | 9.8 GB | 34 min 33 s, 9.6 GB | the name index: 26.5 GB |
| upload | 3 min 56 s | | 14 min 26 s | the packs, 38.8 GB, with rclone, beside names |
| upload-names | 1 min 24 s | | 6 min 23 s | the name index, with rclone |

```mermaid
xychart-beta horizontal
  title "Peak memory by step (GB); the line is the machine's 15 GB"
  x-axis [gob, build, themed, cellparts, kinds, areacopy, columns, crossings, tilesbin, kindspieces, areas, qrank, names]
  y-axis "GB" 0 --> 16
  bar [0.1, 8.7, 4.9, 0.5, 4.2, 4.2, 4.9, 2.8, 0.4, 0.3, 0.2, 0.0, 9.8]
  line [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15]
```

### What it made

| | Files | Size | planet-20261219 |
|---|---:|---:|---:|
| Sidecar | 20,112 | 38.8 GB | 15,823, 31.0 GB |
| … its packs | | 25.2 GB | 19.1 GB |
| … the by-kind copy | | 11.6 GB | 9.5 GB |
| … the named-areas copy | | 1.8 GB | 2.2 GB |
| Name index | 6,852 | 26.5 GB | 6,242, 24.0 GB |

In the packs, buildings are 6.6 GB (3.0 GB before) and land 6.0 GB (4.1 GB), from #608. In the name index: names 7.5 GB (6.1 GB, with fewer rows: the OSM ids, #564), every address 3.8 GB, local 3.8 GB, addresses 3.5 GB, addresses by cell 2.6 GB, all names 1.7 GB, crossings 1.5 GB (0.8 GB: each under both streets, #575), tiers 1.2 GB, streets 1.0 GB, towns 51 MB, qrank.bin 8.6 MB (2.6M ranks).

### Worth watching

- **The disk:** 47 GB free of 301 GB after this build. The next sidecar and packs at this size, beside this one's, won't fit: delete the old WORK first.
- **names' time:** 23 min, down from 35. It ran beside the packs' upload, so it isn't a clean time, and why it's faster hasn't been checked.
- **The uploads:** 5 min 20 s for 65 GB with rclone, down from 21 min for 55 GB with the AWS CLI.

## 2026-12-18c: towns, tiers and street tables

A newer planet GOB, built with the name index's towns (#490), its tiers table in place of the top table, and its street table (addrst). Parts are now cut at the quadtree's cells (cellparts, #432), and tiles.bin and the by-kind directory come in pieces (kindspieces, #506). The names step ran out of memory twice in its towns pass before #524 fixed it. The times below are from the run that finished.

- **Machine:** the same: 8 cores (AMD EPYC Genoa), 15 GB of memory, no swap.
- **Code:** commit `c3fccc7`.
- **Input:** the planet GOB of 2026-12-19, 72.8 GB.
- **Total:** 1 h 49 min to build, then 22 min to upload.
- **Its files:** https://files.furfle.com/site/goblin/planet-20261218c-baseline/

| Step | Time | Peak memory | 18b | What it made |
|---|---:|---:|---:|---|
| gob | 1 min 4 s | 0.1 GB | 2 min 42 s, 0.1 GB | the planet GOB, downloaded |
| ids | 12 min 27 s | 7.5 GB | 12 min 33 s, 7.9 GB | the basemap's IDs |
| build | 33 min 54 s | 8.6 GB | 36 min 26 s, 8.7 GB | the sidecar |
| themed | 8 min 3 s | 4.9 GB | 7 min 40 s, 5.1 GB | packs: 59,173 tiles, 19.0 GB |
| cellparts | 24 s | 0.2 GB | (new) | the packs' parts, cut at cells |
| kinds | 14 min 53 s | 4.4 GB | 12 min 54 s, 4.5 GB | the by-kind copy: 8.8 GB |
| areacopy | 5 min 5 s | 4.5 GB | 4 min 31 s, 4.3 GB | the named-areas copy: 2.2 GB |
| columns | 27 s | 4.9 GB | 23 s, 5.2 GB | head columns: 189 MB |
| crossings | 2 min 4 s | 2.8 GB | 1 min 50 s, 2.8 GB | 37.6M street crossings |
| tilesbin | 2 s | 0.4 GB | 1 s, 0.3 GB | tiles.bin, in pieces |
| kindspieces | 1 s | 0.3 GB | (new) | the by-kind directory, in pieces |
| areas | 1 s | 0.1 GB | 1 s, 0.1 GB | 54 areas for the name index |
| names | 30 min 38 s | **12.9 GB** | 18 min 38 s, 13.1 GB | the name index: 26.9 GB |
| upload | 14 min 46 s | | 7 min 48 s | the sidecar, 30.2 GB |
| upload-names | 7 min 14 s | | 6 min 43 s | the name index |

```mermaid
xychart-beta horizontal
  title "Peak memory by step (GB); the line is the machine's 15 GB"
  x-axis [gob, ids, build, themed, cellparts, kinds, areacopy, columns, crossings, tilesbin, kindspieces, areas, names]
  y-axis "GB" 0 --> 16
  bar [0.1, 7.5, 8.6, 4.9, 0.2, 4.4, 4.5, 4.9, 2.8, 0.4, 0.3, 0.1, 12.9]
  line [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15]
```

### What it made

| | Files | Size |
|---|---:|---:|
| Sidecar | 15,444 | 30.2 GB |
| … its packs | | 19.0 GB |
| … the by-kind copy | | 8.8 GB |
| … the named-areas copy | | 2.2 GB |
| Name index | 6,985 | 26.9 GB |

In the name index: names 6.1 GB, tiers 5.4 GB (in place of top's 3.5 GB), every address 3.8 GB, local 3.6 GB, addresses 3.5 GB, addresses by cell 2.6 GB, streets 1.1 GB (new), crossings 0.8 GB, towns 52 MB (new: 3.4M towns, 322K with their areas).

### Worth watching

- **The name index's size:** 26.9 GB, up from 19.5 GB. Each table that was there before grew by about a quarter. That's probably the town field every row now has, but it hasn't been checked.
- **names' time:** 30 min, up from 19, with the towns pass and the tiers table.
- **names' memory:** 12.9 GB, about the same as 18b's, even with the towns pass.

## 2026-12-18b: after the memory fixes

The same GOB as the baseline below, built again with the memory fixes (#448, #449, #450, #451) and the by-kind copy's version 3 (#444, #447). The name index also has two new address tables, so its step does more work than the baseline's.

- **Machine:** the same: 8 cores (AMD EPYC Genoa), 15 GB of memory, no swap.
- **Code:** commit `fed1826`.
- **Input:** the same planet GOB, 72.8 GB.
- **Total:** 1 h 38 min to build, then 15 min to upload.
- **Its files:** https://files.furfle.com/site/goblin/planet-20261218b-baseline/

| Step | Time | Peak memory | Baseline | What it made |
|---|---:|---:|---:|---|
| gob | 2 min 42 s | 0.1 GB | 1 min 14 s, 0.1 GB | the planet GOB, downloaded |
| ids | 12 min 33 s | 7.9 GB | 12 min 2 s, 7.9 GB | the basemap's IDs: 243M |
| build | 36 min 26 s | 8.7 GB | 34 min 27 s, 10.0 GB | the sidecar |
| themed | 7 min 40 s | 5.1 GB | 7 min 53 s, 5.2 GB | packs: 59,164 tiles, 19.0 GB |
| kinds | 12 min 54 s | 4.5 GB | 18 min 12 s, 14.9 GB | the by-kind copy: 8.8 GB |
| areacopy | 4 min 31 s | 4.3 GB | 5 min 14 s, 10.3 GB | the named-areas copy: 2.2 GB |
| columns | 23 s | 5.2 GB | 29 s, 6.6 GB | head columns: 189 MB |
| crossings | 1 min 50 s | 2.8 GB | 2 min, 2.8 GB | 37.6M street crossings |
| tilesbin | 1 s | 0.3 GB | 1 s, 0.3 GB | tiles.bin |
| areas | 1 s | 0.1 GB | 2 s, 0.2 GB | 54 areas for the name index |
| names | 18 min 38 s | **13.1 GB** | 15 min 5 s, 9.7 GB | the name index: 19.5 GB |
| upload | 7 min 48 s | | 8 min 15 s | the sidecar, 30.2 GB |
| upload-names | 6 min 43 s | | 5 min 29 s | the name index |

```mermaid
xychart-beta horizontal
  title "Peak memory by step (GB); the line is the machine's 15 GB"
  x-axis [gob, ids, build, themed, kinds, areacopy, columns, crossings, tilesbin, areas, names]
  y-axis "GB" 0 --> 16
  bar [0.1, 7.9, 8.7, 5.1, 4.5, 4.3, 5.2, 2.8, 0.3, 0.1, 13.1]
  line [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15]
```

### What it made

| | Files | Size |
|---|---:|---:|
| Sidecar | 7,856 | 30.2 GB |
| … its packs | | 19.0 GB |
| … the by-kind copy | | 8.8 GB |
| … the named-areas copy | | 2.2 GB |
| Name index | 7,276 | 19.5 GB |

In the name index: names 5.0 GB, top 3.5 GB, local 2.9 GB, every address 2.9 GB (new), addresses 2.5 GB, addresses by cell 2.0 GB (new), crossings 0.6 GB.

### Worth watching

- **names' memory.** It's now the peak, at 13.1 GB, about 2 GB short of the machine's memory. It went up with the two new address tables.
- **kinds' memory** is no longer a risk: 4.5 GB, down from 14.9 GB.

## Baseline: 2026-12-18

- **Machine:** 8 cores (AMD EPYC Genoa), 15 GB of memory, no swap.
- **Code:** commit `8cba43a`.
- **Input:** the planet GOB, 72.8 GB.
- **Total:** 1 h 37 min to build, then 14 min to upload.
- **Its files:** https://files.furfle.com/site/goblin/baseline-planet-20261218/ (logs, index files, output sizes).

| Step | Time | Peak memory | What it made |
|---|---:|---:|---|
| gob | 1 min 14 s | 0.1 GB | the planet GOB, downloaded |
| ids | 12 min 2 s | 7.9 GB | the basemap's IDs: 1.34B features |
| build | 34 min 27 s | 10.0 GB | the sidecar |
| themed | 7 min 53 s | 5.2 GB | packs: 59,164 tiles, 19.0 GB |
| kinds | 18 min 12 s | **14.9 GB** | the by-kind copy: 8.2 GB |
| areacopy | 5 min 14 s | 10.3 GB | the named-areas copy: 2.1 GB |
| columns | 29 s | 6.6 GB | head columns: 189 MB |
| crossings | 2 min | 2.8 GB | 37.6M street crossings |
| tilesbin | 1 s | 0.3 GB | tiles.bin: 2 MB |
| areas | 2 s | 0.2 GB | 54 areas for the name index |
| names | 15 min 5 s | 9.7 GB | the name index: 14.6 GB |
| upload | 8 min 15 s | | the sidecar, 29.8 GB |
| upload-names | 5 min 29 s | | the name index |

```mermaid
xychart-beta horizontal
  title "Time by step (minutes)"
  x-axis [gob, ids, build, themed, kinds, areacopy, columns, crossings, tilesbin, areas, names, upload, "upload-names"]
  y-axis "minutes" 0 --> 40
  bar [1.2, 12.0, 34.5, 7.9, 18.2, 5.2, 0.5, 2.0, 0.0, 0.0, 15.1, 8.3, 5.5]
```

```mermaid
xychart-beta horizontal
  title "Peak memory by step (GB); the line is the machine's 15 GB"
  x-axis [gob, ids, build, themed, kinds, areacopy, columns, crossings, tilesbin, areas, names]
  y-axis "GB" 0 --> 16
  bar [0.1, 7.9, 10.0, 5.2, 14.9, 10.3, 6.6, 2.8, 0.3, 0.2, 9.7]
  line [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15]
```

### What it made

| | Files | Size |
|---|---:|---:|
| Sidecar | 7,750 | 29.8 GB |
| … its packs | | 19.0 GB |
| … the by-kind copy | | 8.2 GB |
| … the named-areas copy | | 2.1 GB |
| Name index | 5,489 | 14.6 GB |

In the packs: roads 4.4 GB, land 4.1 GB, buildings 3.0 GB, points of interest 2.9 GB, huge shapes 1.7 GB, routes 1.3 GB, addresses 0.5 GB, points 0.5 GB, heads 0.5 GB.

In the name index: names 5.0 GB, top 3.5 GB, local 2.9 GB, addresses 2.5 GB, crossings 0.6 GB.

### Worth watching

- **kinds' memory.** It peaked at 14.9 GB, about 100 MB short of the machine's memory. A bigger planet could make it fail, or swap if there is any.
- **Big boundaries with missing members.** China, India and some timezones each miss a few members; Mainland India got no shape. `build.log` lists them.
