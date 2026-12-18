> [!CAUTION]
> LLM-generated and not yet reviewed by a human.

# Planet build timings

What a planet build with `tools/goblin/pipeline.sh planet` costs, step by step, so a later build can be compared with it. Times and peak memory are from the build's `steps.log`; the rest from its other logs.

Each build's record (`tools/goblin/baseline.sh`: its logs, index files, output sizes, machine and commit) is uploaded beside it, as `NAME-baseline`: https://files.furfle.com/site/goblin/planet-YYYYMMDD-baseline/.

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
