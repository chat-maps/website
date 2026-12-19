> [!CAUTION]
> LLM-generated and not yet reviewed by a human.

# Planet build timings

What a planet build with `tools/goblin/pipeline.sh planet` costs, step by step, so a later build can be compared with it. Times and peak memory are from the build's `steps.log`; the rest from its other logs.

Each build's record (`tools/goblin/baseline.sh`: its logs, index files, output sizes, machine and commit) is uploaded beside it, as `NAME-baseline`: https://files.furfle.com/site/goblin/planet-YYYYMMDD-baseline/.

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
