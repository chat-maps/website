> [!CAUTION]
> LLM-generated and not yet reviewed by a human.

# Planet build timings

What a planet build with `tools/goblin/pipeline.sh planet` costs, step by step, so a later build can be compared with it. Times and peak memory are from the build's `steps.log`; the rest from its other logs.

Each build's record (`tools/goblin/baseline.sh`: its logs, index files, output sizes, machine and commit) is uploaded to `goblin-baselines/NAME`: https://files.furfle.com/site/goblin-baselines/planet-YYYYMMDD/.

## 2026-12-30a: relations' members, points of interest in small blocks, room to spare on a runner

A full build, name index included, on a planet a day newer than 2026-12-29a's (OSM revision 125322, from 125298), so its sizes compare code with code only roughly. The changes to the build since 2026-12-29a:
- Tiles (goblin-17): points of interest in 16 kB blocks by where they are (PR 1448).
- New in its output: `members.*`, where each relation's members are (PR 1445).
- The by-kind directory's pieces are binary, not JSON (PR 1442).
- Less disk and memory in themed (PR 1425) and in names (PR 1427).
- In the word index, a word after an apostrophe is a word too (PR 1443).

**Its machine is the same kind as 2026-12-29a's, and as fast in its checks,** so its times compare with 2026-12-29a's, but not to the last few percent: build, whose own code didn't change, took 6% less.

- **Machine:** GitHub's free ARM runner (`ubuntu-24.04-arm`), as for 2026-12-29a. At the start one core took 0.313 s for the trig check, and every core 0.315 s; at the end the same.
- **Code:** commit `3b02dc9`, and the workflow that ran it.
- **Input:** the planet GOB of 2026-12-30 (72.9 GB), and planet-20261221's edits table with 216 hourly diffs.
- **Total:** 3 h 50 min, uploads included, from 4 h 17 min.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261230a/

| Step | Time | Peak memory | 2026-12-29a | What it made |
|---|---:|---:|---:|---|
| gob | 3 min 40 s | 0.1 GB | 4 min 17 s, 0.1 GB | |
| qrank | 11 s | 0.0 GB | 12 s, 0.0 GB | QRank's SQLite copy, downloaded |
| edits | 2 min 0 s | 1.1 GB | 1 min 58 s, 1.1 GB | the edits table, downloaded, and its overlay |
| build | 1 h 1 min 14 s | 12.1 GB | 1 h 5 min 0 s, 12.0 GB | the sidecar, its list of waterways' ends, and what themed and crossings need of the GOB |
| crossings | 2 min 30 s | 2.8 GB | 2 min 41 s, 2.8 GB | crossings.tsv |
| themed | 1 h 16 min 20 s | 12.5 GB | 1 h 25 min 37 s, 13.7 GB | packs: 59,298 tiles, 41.5 GB (from 41.1 GB), huge shapes 4.5 GB of them; members: 73 MB in 19 parts |
| cellparts | 3 min 22 s | 3.5 GB | 3 min 20 s, 3.6 GB | the packs' parts, cut at cells |
| tagix | 6 min 50 s | 9.3 GB | 8 min 17 s, 11.0 GB | the complete tag index: 1.17 GB in 169 parts |
| kinds | 24 min 10 s | **12.7 GB** | 27 min 38 s, 12.3 GB | the by-kind copy: 23.6 GB, its directories 424 MB (from 528 MB); tags.bin: 0.90 GB in 227 parts |
| columns | 1 min 0 s | 6.4 GB | 54 s, 6.3 GB | head columns |
| reach | 5 min 59 s | 3.1 GB | 7 min 42 s, 3.2 GB | 114,184 squares' lists: 123 MB |
| areas | 4 s | 0.4 GB | 3 s, 0.4 GB | areas for the name index |
| tilesbin | 22 s | 1.6 GB | 26 s, 1.8 GB | tiles.bin, in pieces |
| kindspieces | 25 s | 1.4 GB | 31 s, 1.4 GB | the by-kind directory, in pieces |
| upload | 9 min 54 s | | 10 min 4 s | the packs, with rclone: 72.7 GB |
| names | 37 min 6 s | **12.8 GB** | 44 min 0 s, 12.3 GB | the name index: 15.6 GB |
| upload-names | 2 min 27 s | | 2 min 38 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

The least there was, looking each half minute, with 2026-12-29a's after it:

| Step | Free disk | Available memory | Swap used |
|---|---:|---:|---:|
| build | **15 GB**, 15 | 2.7 GB, 2.8 | 0 GB, 0 |
| themed | 21 GB, 7 | 7.5 GB, 4.8 | **3.0 GB**, 3.0 |
| tagix | 26 GB, 12 | 11.4 GB, 5.2 | 1.4 GB, 1.6 |
| kinds | 28 GB, 14 | 4.5 GB, 5.0 | 0.7 GB, 1.9 |
| names | 25 GB, 9 | 3.2 GB, 2.6 | 0.2 GB, 2.9 |

build is now the step with the least disk to spare. themed still uses all the swap.

The tiles have 2,187,651 blocks, from 2,337,853, and their points of interest are 3.80 GB, from 3.47 GB. The members' file says where 9,468,073 relations' members are, and took 5.5 s to write.

## 2026-12-29a: a free GitHub runner, a complete tag index, addresses' towns

A full build, name index included, on a planet a day newer than 2026-12-28a's, so its sizes compare code with code only roughly. The first uploaded from a GitHub runner, with a small disk. The changes to the build since 2026-12-28a:
- `SMALL_DISK=1` (PR 1384), used here: the GOB and the sidecar freed as they're read, for a disk of about 130 GB.
- New steps: tagix, a complete tag index (goblin-16, PR 1403), and reach, what reaches each smallest square, for `intersects` (PR 1395).
- themed finds each address's town and region, and the word index has addresses' words (PR 1398).
- Less memory at the end of kinds (PR 1388), and the word index's files in parts (PR 1387).

**Its machine has half the cores,** so its times don't compare with 2026-12-28a's. Peak memory and sizes do, but for `SMALL_DISK=1`.

- **Machine:** GitHub's free ARM runner (`ubuntu-24.04-arm`): 4 Neoverse-N2 cores, 15 GB of memory, 3 GB of swap, a disk of 145 GB. At the start one core took 0.314 s for the trig check, and every core 0.315 s; at the end the same.
- **Code:** commit `775bfb4`, and the workflow that ran it.
- **Input:** the planet GOB of 2026-12-29 (72.9 GB), and planet-20261221's edits table with 192 hourly diffs.
- **Total:** 4 h 17 min, uploads included, of the 6 h a runner's job may take.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261229a/

| Step | Time | Peak memory | 2026-12-28a | What it made |
|---|---:|---:|---:|---|
| gob | 4 min 17 s | 0.1 GB | 43 s, 0.0 GB | |
| qrank | 12 s | 0.0 GB | 6 s, 0.0 GB | QRank's SQLite copy, downloaded |
| edits | 1 min 58 s | 1.1 GB | 1 min 1 s, 1.1 GB | the edits table, downloaded, and its overlay |
| build | 1 h 5 min 0 s | 12.0 GB | 37 min 22 s, 12.6 GB | the sidecar, its list of waterways' ends, and what themed and crossings need of the GOB |
| crossings | 2 min 41 s | 2.8 GB | 1 min 55 s, 2.7 GB | crossings.tsv |
| themed | 1 h 25 min 37 s | **13.7 GB** | 50 min 29 s, 11.7 GB | packs: 59,290 tiles, 41.1 GB, huge shapes 4.5 GB of them |
| cellparts | 3 min 20 s | 3.6 GB | 29 s, 3.6 GB | the packs' parts, cut at cells |
| tagix (new) | 8 min 17 s | 11.0 GB | | the complete tag index: 1.15 GB in 164 parts |
| kinds | 27 min 38 s | 12.3 GB | 15 min 38 s, 14.4 GB | the by-kind copy: 23.6 GB (from 23.5 GB); tags.bin: 0.90 GB in 227 parts |
| columns | 54 s | 6.3 GB | 36 s, 6.5 GB | head columns |
| reach (new) | 7 min 42 s | 3.2 GB | | 114,154 squares' lists: 124 MB |
| areas | 3 s | 0.4 GB | 3 s, 0.4 GB | areas for the name index |
| tilesbin | 26 s | 1.8 GB | 31 s, 1.5 GB | tiles.bin, in pieces |
| kindspieces | 31 s | 1.4 GB | 40 s, 1.4 GB | the by-kind directory, in pieces |
| upload | 10 min 4 s | | 3 min 13 s | the packs, with rclone: 72.3 GB |
| names | 44 min 0 s | **12.3 GB** | 24 min 43 s, 13.3 GB | the name index: 15.6 GB (from 14.1 GB) |
| upload-names | 2 min 38 s | | 57 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

It only just fits. The least there was, looking each half minute:

| Step | Free disk | Available memory | Swap used |
|---|---:|---:|---:|
| build | 15 GB | 2.8 GB | 0 GB |
| themed | **7 GB** | 4.8 GB | **3.0 GB**, all of it |
| tagix | 12 GB | 5.2 GB | 1.6 GB |
| kinds | 14 GB | 5.0 GB | 1.9 GB |
| names | 9 GB | 2.6 GB | 2.9 GB |

A build on the same kind of runner earlier that day, of the code before tagix, reach and addresses' towns, took 3 h 41 min with no upload: themed 1 h 17 min 50 s and 10.9 GB, names 31 min 41 s and 13.0 GB; build and kinds as long as here.

The name index's tables that aren't the size they were:

| Table | Size | 2026-12-28a |
|---|---:|---:|
| words | 2.11 GB | 0.67 GB |

The word index, with addresses' words: 291,513,642 features in 2,009,925 blocks (from 120,445,322 in 1,879,674), 12,587,069 words; its lists 2.00 GB in 500 parts.

## 2026-12-28a: 16 kB blocks, huge shapes in runs, the word index

A full build, name index included, on a newer planet than 2026-12-27b's (OSM revision 125274, from 125250), so its sizes compare code with code only roughly. The changes to the build since 2026-12-27b:
- Tiles (goblin-15): a box on every block, and 16 kB blocks (PR 1375); each block says where its huge shapes are, in runs (PRs 1378, 1381).
- Faster: kinds and themed, mostly in last edits (PR 1374); less waiting on one core and on the edits (PR 1379); each tile read once for themed and kinds (PR 1380).
- The name index (PR 1339): each names row under a whole name says where its feature's block is, and a word index (`words.*`) for `match`; the SQL `names` table gone. The addresses' four tables are one, `addresses`.

**Its machine was about as fast as 2026-12-27a's,** and faster than 2026-12-27b's, so its times compare with 2026-12-27b's only roughly (see the machine line).

- **Machine:** a server with 8 AMD EPYC Genoa vCPUs, as before, 15 GB of memory, no swap. Its disk: 250 GB of 301 GB used at the end. At the start one core took 0.375 s for the trig check, against 0.499 s for 2026-12-27b; on every core its trig check took 0.627 s, against 0.816 s. At the end they were 0.373 s and 0.390 s, against 0.632 s and 0.602 s.
- **Code:** commit `ab64aa1`.
- **Input:** the planet GOB of 2026-12-28 (72.9 GB), and the edits table.
- **Total:** 2 h 14 min 16 s of steps, gob's 43 s included, from 3 h 10 min 25 s, then 57 s of upload after them (the packs' 3 min 13 s ran beside names).
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261228a/

| Step | Time | Peak memory | 2026-12-27b | What it made |
|---|---:|---:|---:|---|
| gob | 43 s | 0.0 GB | 37 s, 0.0 GB | |
| qrank | 6 s | 0.0 GB | 19 s, 0.0 GB | QRank's SQLite copy, downloaded |
| edits | 1 min 1 s | 1.1 GB | 1 min 46 s, 2.0 GB | the edits table, downloaded, and its overlay |
| build | 37 min 22 s | 12.6 GB | 48 min 53 s, 12.3 GB | the sidecar, its list of waterways' ends, and what themed and crossings need of the GOB |
| crossings | 1 min 55 s | 2.7 GB | 1 min 36 s, 2.7 GB | crossings.tsv, beside edits |
| themed | 50 min 29 s | 11.7 GB | 1 h 1 min 40 s, 11.2 GB | packs: 59,278 tiles, 41.1 GB (from 40.4 GB), huge shapes 4.5 GB of them |
| cellparts | 29 s | 3.6 GB | 38 s, 1.7 GB | the packs' parts, cut at cells |
| kinds | 15 min 38 s | **14.4 GB** | 45 min 3 s, 13.0 GB | the by-kind copy: 23.5 GB (from 24.0 GB); tags.bin: 0.90 GB in 226 parts |
| columns | 36 s | 6.5 GB | 1 min 1 s, 5.5 GB | head columns |
| areas | 3 s | 0.4 GB | 6 s, 0.3 GB | areas for the name index |
| tilesbin | 31 s | 1.5 GB | 21 s, 1.1 GB | tiles.bin, in pieces |
| kindspieces | 40 s | 1.4 GB | 34 s, 1.1 GB | the by-kind directory, in pieces |
| names | 24 min 43 s | **13.3 GB** | 29 min 27 s, 11.3 GB | the name index: 14.1 GB (from 20.2 GB) |
| upload | 3 min 13 s | | 3 min 21 s | the packs, with rclone, beside names |
| upload-names | 57 s | | 1 min 6 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

kinds' peak, 14.4 GB, and names', 13.3 GB, are near the machine's 15 GB.

The name index's tables:

| Table | Size | 2026-12-27b |
|---|---:|---:|
| names | 7.03 GB | 5.78 GB |
| local | 2.98 GB | 2.98 GB |
| addresses | 1.22 GB | addrall 3.86, addrcell 2.83, addrst 1.19 GB |
| cross | 1.17 GB | 1.17 GB |
| tiers | 1.00 GB | 1.00 GB |
| words (new) | 0.67 GB | |
| namesall | | 1.32 GB |
| towns, qrank | 0.05 GB | 0.05 GB |

names is 1.25 GB bigger (22%) for its rows' blocks. The word index: 120,445,322 features in 1,879,674 blocks, 10,341,031 words; its lists 572 MB, its words 46 MB, those to check for a count 9,828,016 in 42 MB, its blocks 10 MB. Its files aren't in parts, as the other tables' are (#339): `words.post.bin` is one file of 572 MB.

names' parts that its log times:

| Part of names | Time | 2026-12-27b |
|---|---:|---:|
| towns | 75 s | 122 s |
| tiers, merged | 35 s | 152 s |

## 2026-12-27b: shared nodes, area twins, waterways' ends

A full build, name index included, on the same planet and edits as 2026-12-27a's (OSM revision 125250), so its sizes compare code with code. The changes to the build since 2026-12-27a:
- New in its output: each feature's nodes it shares with others (PR 1317), and no junctions any more (PR 1329).
- A big layer's areas are split by size, with coarse twins for areas (PR 1302: `SPLIT_M2=10000 AREA_TWINS=1`, now the pipeline's default).
- A waterway's points where another waterway ends kept, in outlines (PRs 1274, 1299) and twins (PR 1288), from a list the sidecar build makes.
- The name index: an airport's IATA, ICAO and FAA codes among its names (PR 1327), and a river's relation keeps its square from its ways (PR 1304).
- Meant to leave its bytes as they were: one codec (PR 1291), and furfle's smaller HTTP crates (PR 1322).

**Its machine was much slower,** so its times don't compare with 2026-12-27a's: its benchmarks took 1.5 to 2.5 times as long (see the machine line). names, whose code barely changed, took 1.66 times as long. Peak memory and sizes still compare.

- **Machine:** a server with 8 AMD EPYC Genoa vCPUs, as before, 15 GB of memory, no swap. Its disk: 255 GB of 301 GB used at the end. At the start one core took 0.499 s for the trig check, against 0.325 s for 2026-12-27a; on every core its trig check took 0.816 s, against 0.333 s. At the end they were 0.632 s and 0.602 s, against 0.339 s and 0.340 s.
- **Code:** commit `293bbd1`, with uncommitted changes (`dirty`).
- **Input:** the planet GOB of 2026-12-27 (72.9 GB), and planet-20261221's edits table with 144 hourly diffs, as for 2026-12-27a.
- **Total:** 3 h 10 min 25 s of steps, gob's 37 s included, from 1 h 31 min 18 s, then 1 min 6 s of upload after them (the packs' 3 min 21 s ran beside names).
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261227b/

| Step | Time | Peak memory | 2026-12-27a | What it made |
|---|---:|---:|---:|---|
| gob | 37 s | 0.0 GB | | |
| qrank | 19 s | 0.0 GB | 6 s, 0.0 GB | QRank's SQLite copy, downloaded |
| build | 48 min 53 s | 12.3 GB | 19 min 35 s, 12.0 GB | the sidecar, its list of waterways' ends, and what themed and crossings need of the GOB |
| crossings | 1 min 36 s | 2.7 GB | 1 min 4 s, 2.7 GB | crossings.tsv, beside edits |
| edits | 1 min 46 s | 2.0 GB | 1 min 3 s, 2.0 GB | the edits table, downloaded, and its overlay |
| themed | 1 h 1 min 40 s | 11.2 GB | 29 min 18 s, 9.6 GB | packs: 59,268 tiles, 40.4 GB (from 42.7 GB); their last edits: 1.1 GB; ways.bin and nodes.bin: 1.4 GB in 359 parts |
| cellparts | 38 s | 1.7 GB | 27 s, 1.8 GB | the packs' parts, cut at cells |
| kinds | 45 min 3 s | **13.0 GB** | 22 min 1 s, 12.2 GB | the by-kind copy: 24.0 GB (from 22.3 GB), its last edits: 0.85 GB, and its list for cuts: 0.75 GB in 94 parts; tags.bin: 0.90 GB in 226 parts |
| columns | 1 min 1 s | 5.5 GB | 28 s, 5.6 GB | head columns |
| tilesbin | 21 s | 1.1 GB | 12 s, 1.1 GB | tiles.bin, in pieces |
| kindspieces | 34 s | 1.1 GB | 20 s, 1.1 GB | the by-kind directory, in pieces |
| areas | 6 s | 0.3 GB | 3 s, 0.3 GB | areas for the name index |
| names | 29 min 27 s | 11.3 GB | 17 min 45 s, 11.4 GB | the name index: 20.2 GB |
| upload | 3 min 21 s | | 3 min 14 s | the packs, with rclone, beside names |
| upload-names | 1 min 6 s | | 1 min 5 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

The packs are 2.4 GB smaller without junctions. The by-kind copy is 1.7 GB bigger: its coarse twins went from 569,715 (1.38 GB) to 1,759,351 (3.42 GB), now that areas have them.

themed's parts: simplification logged 16 min 20 s in all (980 s, from 490 s). It now also finds the points two features or more share: 1,984,220,384 of them, in 6.9 GB, which is most of its extra memory. Its tiles took 2,620 s to make and write, from 1,206 s (its log's "in the tiles' threads' time", on the line about last edits, is that whole phase's time, not theirs).

kinds' parts:

| Part of kinds | Time | 2026-12-27a |
|---|---:|---:|
| split (its log's clock at the first block) | 12 min 48 s | 7 min 21 s |
| the by-kind copy: blocks made (from then to the last cells) | 28 min 21 s | 12 min 42 s |
| the by-kind copy: trees and directories | 65.9 s | 33.6 s |
| the by-kind copy: pack written | 41.8 s | 19.2 s |
| the by-kind copy: the list for cuts | 21.3 s | 11.2 s |
| the by-kind copy: last edits written | 61.7 s | 27.6 s |
| tag index | 32.3 s | 19.0 s |

names' parts that its log times:

| Part of names | Time | 2026-12-27a |
|---|---:|---:|
| towns | 122 s | 59 s |
| namesall, merged | 66 s | 39 s |
| addrall, merged | 167 s | 97 s |
| tiers, merged | 152 s | 89 s |

The three merges run side by side.

## 2026-12-27a: last edits, rivers without their tributaries, a smaller name index

A full build, name index included, on a planet a day newer than 2026-12-25b's (OSM revision 125250, from 125226), so its sizes compare code with code only roughly. The changes to the build since 2026-12-25b:
- New in its output: each record's last edit and version, for the packs and the by-kind copy (PRs 1245, 1255), from the edits table, which the pipeline now fetches and catches up to the GOB (PR 1261).
- New in its output: coarse twins of the by-kind copy's line blocks (PRs 1203, 1227), and each of its blocks' longest line (PR 1272).
- A river's shape leaves out its tributaries, and a route's its platforms (PR 1259). A waterway's outline keeps its member ways' ends (PR 1265).
- The name index's blocks are by columns (PR 1158), at zstd level 6 (PR 1246).
- The last gzip files are zstd (PR 1196).
- Meant to leave its bytes as they were: low-zoom tiles' members found in one pass (PR 1148), the GOB read once (PR 1257), themed's heavy tiles started early (PR 1260), and kinds' pack written in one copy (PR 1254) and its last phase in less memory (PR 1243).

Not in it: PR 1274, which keeps a waterway's points where another ends.

Times and sizes are compared with 2026-12-25b, whose machine was about as fast: see the machine line.

- **Machine:** a server with 8 AMD EPYC Genoa vCPUs, as before, 15 GB of memory, no swap. Its disk: 245 GB of 301 GB used at the end. At the end one core took 0.339 s for the trig check, against 0.327 s for 2026-12-25b; on every core its memory check took 0.298 s, against 0.240 s. At the start they were 0.325 s and 0.260 s.
- **Code:** commit `4fb670f`, with uncommitted changes (`dirty`).
- **Input:** the planet GOB of 2026-12-27 (72.9 GB), and planet-20261221's edits table with 144 hourly diffs.
- **Total:** 1 h 31 min 18 s of steps, from 1 h 26 min 24 s (without gob, which this build didn't log), then 1 min 5 s of upload after them (the packs' 3 min 14 s ran beside names).
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261227a/

| Step | Time | Peak memory | 2026-12-25b | What it made |
|---|---:|---:|---:|---|
| qrank | 6 s | 0.0 GB | 6 s, 0.0 GB | QRank's SQLite copy, downloaded |
| build | 19 min 35 s | 12.0 GB | 24 min 39 s, 12.3 GB | the sidecar, and what themed and crossings need of the GOB (3.8 GB, for a while) |
| edits | 1 min 3 s | 2.0 GB | | the edits table, downloaded, and its overlay |
| crossings | 1 min 4 s | 2.7 GB | 3 min 48 s, 3.0 GB | crossings.tsv, beside edits |
| themed | 29 min 18 s | 9.6 GB | 28 min 30 s, 8.9 GB | packs: 59,268 tiles, 42.7 GB; their last edits: 1.1 GB; ways.bin and nodes.bin: 1.4 GB in 361 parts |
| cellparts | 27 s | 1.8 GB | 25 s, 1.8 GB | the packs' parts, cut at cells |
| kinds | 22 min 1 s | **12.2 GB** | 14 min 33 s, 13.0 GB | the by-kind copy: 22.3 GB, its last edits: 0.83 GB, and its list for cuts: 0.74 GB in 93 parts; tags.bin: 0.89 GB in 226 parts |
| columns | 28 s | 5.6 GB | 28 s, 5.6 GB | head columns |
| tilesbin | 12 s | 1.1 GB | 6 s, 1.0 GB | tiles.bin, in pieces |
| kindspieces | 20 s | 1.1 GB | 4 s, 0.8 GB | the by-kind directory, in pieces |
| areas | 3 s | 0.3 GB | 3 s, 0.3 GB | areas for the name index |
| names | 17 min 45 s | 11.4 GB | 17 min 30 s, 11.4 GB | the name index: 20.2 GB |
| upload | 3 min 14 s | | 3 min 10 s | the packs, with rclone, beside names |
| upload-names | 1 min 5 s | | 1 min 25 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

build's low-zoom tiles' members took 17 s, from 198 s in four passes.

themed's parts: simplification logged 8 min 10 s in all (490 s, from 645 s), 2 s of it finding the GOB's nodes to keep (from 100 s); ways and nodes 45 s (from 46 s). Its tiles took 1,206 s to make and write (its log's "in the tiles' threads' time", on the line about last edits, is that whole phase's time, not theirs).

kinds' parts:

| Part of kinds | Time | 2026-12-25b |
|---|---:|---:|
| split (its log's clock at the first block) | 7 min 21 s | 6 min 56 s |
| the by-kind copy: blocks made (from then to the last cells) | 12 min 42 s | 5 min 34 s |
| the by-kind copy: trees and directories | 33.6 s | 37.3 s |
| the by-kind copy: pack written | 19.2 s | 36.9 s |
| the by-kind copy: the list for cuts | 11.2 s | 12.3 s |
| the by-kind copy: last edits written | 27.6 s | |
| tag index | 19.0 s | 31.1 s |

names' parts that its log times:

| Part of names | Time | 2026-12-25b |
|---|---:|---:|
| towns | 59 s | 75 s |
| namesall, merged | 39 s | 30 s |
| addrall, merged | 97 s | 82 s |
| tiers, merged | 89 s | 74 s |

The three merges run side by side.

- **The steps took 6% more time than 2026-12-25b's** (1 h 31 min, from 1 h 26 min). build took 21% less, but kinds took 51% more and edits is new.
- **kinds' extra time is in making its blocks:** 7 minutes more. That's where the coarse twins, the last edits and the longest lines are made; its log doesn't say how much each took.
- **themed took 48 s more,** though its simplification took 155 s less: the last edits cost more than that saved.
- **Memory:** kinds' peak fell to 12.2 GB, from 13.0 GB, and is still the build's highest.
- **Its outputs are 1.5% smaller,** 90.8 GB from 92.2 GB: the name index 18% smaller (20.2 GB, from 24.7 GB), against 1.9 GB of last edits and 1.4 GB of coarse twins.

## 2026-12-25b: a fifth faster again

A full build, name index included, on a planet a day newer than 2026-12-25a's (OSM revision 125226, from 125202), so its sizes compare code with code only roughly. The changes to the build since 2026-12-25a, all meant to leave its bytes as they were:
- Faster or smaller in memory: build (PRs 1114, 1115), themed (PRs 1117, 1123), kinds (PRs 1126, 1136) and names (PRs 1129, 1136).
- The by-kind copy's list for region cuts is in parts of up to 8 MB, `kinds.cut.N.bin`, not one 714 MB file (PR 1119).
- The per-tag counts (`counts.N.pack`, 91 MB) are no longer built (PR 1121).

Times and sizes are compared with 2026-12-25a, whose machine was probably about as fast: see the machine line.

- **Machine:** a server with 8 AMD EPYC Genoa vCPUs, as before, 15 GB of memory, no swap. Its disk: 243 GB of 301 GB used at the end. At the end it was as fast as 2026-12-25a's on one core: 0.327 s for the trig check, against 0.323 s; on every core its memory check took 0.240 s, against 0.189 s. The check at the start was slower (0.364 s, against 0.321 s), probably as the planet GOB was still downloading; that isn't confirmed.
- **Code:** commit `785d2da`, with uncommitted changes (`dirty`).
- **Input:** the planet GOB of 2026-12-26 (72.9 GB).
- **Total:** 1 h 26 min 46 s of steps, from 1 h 45 min 4 s, then 1 min 25 s of upload after them (the packs' 3 min 10 s ran beside names).
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261225b/

| Step | Time | Peak memory | 2026-12-25a | What it made |
|---|---:|---:|---:|---|
| gob | 22 s | 0.0 GB | 29 s, 0.0 GB | the planet GOB, already there |
| qrank | 6 s | 0.0 GB | 7 s, 0.0 GB | QRank's SQLite copy, downloaded |
| build | 24 min 39 s | 12.3 GB | 25 min 53 s, 14.0 GB | the sidecar |
| crossings | 3 min 48 s | 3.0 GB | 3 min 27 s, 2.8 GB | crossings.tsv, beside themed |
| themed | 28 min 30 s | 8.9 GB | 34 min 34 s, 10.8 GB | packs: 59,255 tiles, 42.9 GB; ways.bin and nodes.bin: 1.4 GB in 361 parts |
| cellparts | 25 s | 1.8 GB | 25 s, 1.8 GB | the packs' parts, cut at cells |
| kinds | 14 min 33 s | **13.0 GB** | 20 min 22 s, 12.8 GB | the by-kind copy: 20.9 GB, and its list for cuts: 0.71 GB in 90 parts; tags.bin: 0.89 GB in 226 parts |
| columns | 28 s | 5.6 GB | 32 s, 7.6 GB | head columns |
| tilesbin | 6 s | 1.0 GB | 5 s, 1.0 GB | tiles.bin, in pieces |
| kindspieces | 4 s | 0.8 GB | 4 s, 0.8 GB | the by-kind directory, in pieces |
| areas | 3 s | 0.3 GB | 3 s, 0.3 GB | areas for the name index |
| names | 17 min 30 s | 11.4 GB | 22 min 30 s, 12.5 GB | the name index: 24.7 GB |
| upload | 3 min 10 s | | 2 min 58 s | the packs, with rclone, beside names |
| upload-names | 1 min 25 s | | 1 min 17 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

themed's parts: simplification logged 10 min 45 s in all (645 s, from 822 s); ways and nodes 46 s (from 65 s).

kinds' parts:

| Part of kinds | Time | 2026-12-25a |
|---|---:|---:|
| split (its log's clock at the last tile) | 6 min 55 s | 10 min 26 s |
| the by-kind copy: trees and directories | 37.3 s | 113.4 s |
| the by-kind copy: pack written | 36.9 s | 33.0 s |
| the by-kind copy: the list for cuts | 12.3 s | 41.8 s |
| tag index | 31.1 s | 30.0 s |

names' parts that its log times:

| Part of names | Time | 2026-12-25a |
|---|---:|---:|
| towns | 75 s | 127 s |
| namesall, merged | 30 s | 38 s |
| addrall, merged | 82 s | 98 s |
| tiers, merged | 74 s | 108 s |

The three merges run side by side.

- **The steps took 17% less time than 2026-12-25a's** (1 h 27 min, from 1 h 45 min), on a machine that was probably about as fast. kinds took 29% less, names 22% less, themed 18% less and build 5% less.
- **Memory:** build's peak fell to 12.3 GB, from 14.0 GB; kinds' 13.0 GB is now the build's highest, on a machine with 15 GB and no swap.
- **Its outputs are the same size,** 92.2 GB in all: the per-tag counts gone (91 MB), the rest within 0.1% of 2026-12-25a's on a planet a day newer.

## 2026-12-25a: a faster build, tile files of up to 8 MB, and no named-areas copy

A full build, name index included, on the same planet as 2026-12-24c (OSM revision 125202), so its sizes compare code with code there. The changes to the build since 2026-12-24c:
- Faster, not different: built for x86-64-v3 (PR 1024), three stretches of one core's work put on every core (PR 1026), and a way's point worked out only when it's looked for (PR 1042).
- The packs' tile files hold up to 8 MB, neighbours sharing one (PR 1104).
- The named-areas copy is dropped (PR 1076).
- The by-kind copy has a list of its blocks for region cuts, `kinds.cut.bin` (PR 1066).
- The name index: kinds' codes come from a fixed list (PR 1079), and a town's number is its own (PR 1094).
- A relation the build made no shape of is its point (PR 1108).

Not in it: PRs 1114, 1115, 1117, 1123, 1126, 1129 and 1136, which make build, themed, kinds and names faster or smaller in memory.

Times are compared with 2026-12-24b, whose machine was about as fast; 2026-12-24c's was slower, and it made no name index. Sizes are compared with 2026-12-24c, but the name index's with 2026-12-24b, on a planet a day older.

- **Machine:** a server with 8 AMD EPYC Genoa vCPUs, as before, 15 GB of memory, no swap. Its disk: 243 GB of 301 GB used at the end. One core took 0.32 s for the trig check, against 0.31-0.33 s for 2026-12-24b and 0.39-0.42 s for 2026-12-24c.
- **Code:** commit `7220841`, with uncommitted changes (`dirty`).
- **Input:** 2026-12-24c's planet GOB (72.9 GB).
- **Total:** 1 h 45 min of steps, from 2 h 17 min, then 1 min 17 s of upload after them (the packs' 2 min 58 s ran beside names).
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261225a/

| Step | Time | Peak memory | 2026-12-24b | What it made |
|---|---:|---:|---:|---|
| gob | 29 s | 0.0 GB | 8 s, 0.0 GB | the planet GOB, already there |
| qrank | 7 s | 0.0 GB | 5 s, 0.0 GB | QRank's SQLite copy, downloaded |
| build | 25 min 53 s | **14.0 GB** | 37 min 41 s, 13.9 GB | the sidecar |
| crossings | 3 min 27 s | 2.8 GB | 4 min 24 s, 2.9 GB | crossings.tsv, beside themed |
| themed | 34 min 34 s | 10.8 GB | 50 min 59 s, 10.5 GB | packs: 59,240 tiles, 42.9 GB; ways.bin and nodes.bin: 1.4 GB in 361 parts |
| cellparts | 25 s | 1.8 GB | 30 s, 1.8 GB | the packs' parts, cut at cells |
| kinds | 20 min 22 s | **12.8 GB** | 21 min 48 s, 12.9 GB | the by-kind copy: 20.9 GB, and its list for cuts: 0.71 GB; tags.bin: 0.89 GB in 226 parts |
| columns | 32 s | 7.6 GB | 35 s, 7.0 GB | head columns |
| tilesbin | 5 s | 1.0 GB | 5 s, 1.1 GB | tiles.bin, in pieces |
| kindspieces | 4 s | 0.8 GB | 4 s, 0.8 GB | the by-kind directory, in pieces |
| areas | 3 s | 0.3 GB | 2 s, 0.3 GB | areas for the name index |
| names | 22 min 30 s | **12.5 GB** | 24 min 58 s, 12.5 GB | the name index: 24.7 GB |
| upload | 2 min 58 s | | 6 min 32 s | the packs, with rclone, beside names |
| upload-names | 1 min 17 s | | 1 min 20 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

themed's parts: simplification logged 13 min 42 s in all (822 s, from 1,323 s); ways and nodes 1 min 5 s (65 s, from 120 s).

kinds' parts:

| Part of kinds | Time | 2026-12-24b | 2026-12-24c |
|---|---:|---:|---:|
| split (its log's clock at the last tile) | 10 min 26 s | 13 min 9 s | 23 min 43 s |
| the by-kind copy: trees and directories | 113.4 s | 128.4 s | 284.1 s |
| the by-kind copy: pack written | 33.0 s | 29.4 s | 48.7 s |
| the by-kind copy: the list for cuts | 41.8 s | none | none |
| tag index | 30.0 s | 24.6 s | 46.9 s |

names' parts that its log times:

| Part of names | Time | 2026-12-24b |
|---|---:|---:|
| towns | 127 s | 125 s |
| namesall, merged | 38 s | 38 s |
| addrall, merged | 98 s | 109 s |
| tiers, merged | 108 s | 116 s |

The three merges run side by side.

### What it made

| | Files | Size | 2026-12-24c |
|---|---:|---:|---:|
| Sidecar | 13,167 | 67.5 GB | 32,699, 69.3 GB |
| … its packs | | 42.9 GB | 42.9 GB |
| … the by-kind copy | | 20.9 GB | 20.9 GB |
| … its list for cuts | | 0.71 GB | none |
| … tags.bin | | 0.89 GB | 0.89 GB |
| … the named-areas copy | | none | 2.5 GB |
| … ways.bin and nodes.bin | | 1.4 GB | 1.4 GB |
| … huge shapes' coarse outlines | | 0.36 GB | 0.36 GB |
| Name index | 6,384 | 24.7 GB | 6,256, 24.1 GB (2026-12-24b) |

The packs' parts are 2026-12-24c's sizes, but for the tile heads: 589.5 MB, from 592.8 MB.

### Worth watching

- **build and themed took about a third less time than 2026-12-24b's** (31% and 32%), on a machine about as fast. names took 10% less.
- **kinds took 7% less, with 23% more blocks** (7.46 million, from 6.06 million) and a list for cuts to write, but no named-areas copy.
- **The packs' upload took less than half the time** (2 min 58 s, from 6 min 32 s), with far fewer files: 7,159 of tiles, from 26,065 in 2026-12-24c.
- **Memory:** build peaked at 14.0 GB on a machine with 15 GB and no swap, as before.

## 2026-12-24c: the packs alone: id files in parts, a bigger by-kind copy, no way names

The packs alone: the name index's step was stopped part way, and the pages pair these packs with planet-names-20261224b's. On a planet a day newer than 2026-12-24b's (OSM revision 125202, from 125178), so its sizes compare code with code only roughly. The changes to the build since 2026-12-24b:
- `relations.bin`, `ways.bin` and `nodes.bin` in 4 MB parts, as `tags.bin` (PR 1013): Cloudflare keeps no file over 512 MB, and once sent the whole 1 GB `ways.bin` for a range.
- The by-kind copy holds more: some values of common keys (cycleways, steps, bus stops, traffic signals, street lamps, bike lanes), every railway and public transport feature, gates, power, sidewalks and rarer building types (PR 1011); and parents and junctions (PR 1008).
- The tiles' way names dropped (PR 992).

Not in it: PRs 1024 and 1026, which make the build faster, not different.

All steps are compared with 2026-12-24b.

- **Machine:** a fresh CPX42 (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 224 GB of 301 GB used at the end. Slower than 2026-12-24b's: one core took 0.39-0.42 s for the trig check, against 0.31-0.33 s.
- **Code:** commit `f61bc69`, with uncommitted changes (`dirty`).
- **Input:** the planet GOB downloaded beforehand (72.9 GB).
- **Total:** 2 h 47 min of steps, without the name index. The packs' upload, 6 min 22 s, ran beside the name index; checking them again on the rerun that uploaded their index, 1 min 51 s.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261224c/

| Step | Time | Peak memory | 2026-12-24b | What it made |
|---|---:|---:|---:|---|
| gob | 20 s | 0.0 GB | 8 s, 0.0 GB | the planet GOB, already there |
| qrank | 6 s | 0.0 GB | 5 s, 0.0 GB | QRank's SQLite copy, downloaded |
| build | 49 min 6 s | **13.8 GB** | 37 min 41 s, 13.9 GB | the sidecar |
| crossings | 5 min 7 s | 3.0 GB | 4 min 24 s, 2.9 GB | crossings.tsv, beside themed |
| themed | 1 h 6 min 35 s | 10.8 GB | 50 min 59 s, 10.5 GB | packs: 59,240 tiles, 42.9 GB; ways.bin and nodes.bin: 1.4 GB in 361 parts |
| cellparts | 55 s | 1.8 GB | 30 s, 1.8 GB | the packs' parts, cut at cells |
| kinds | 43 min 6 s | **12.4 GB** | 21 min 48 s, 12.9 GB | the by-kind copy: 20.9 GB, and the named-areas copy: 2.5 GB; tags.bin: 0.89 GB in 226 parts |
| columns | 1 min 8 s | 7.2 GB | 35 s, 7.0 GB | head columns |
| tilesbin | 8 s | 1.0 GB | 5 s, 1.1 GB | tiles.bin, in pieces |
| kindspieces | 6 s | 0.8 GB | 4 s, 0.8 GB | the by-kind directory, in pieces |
| areas | 4 s | 0.3 GB | 2 s, 0.3 GB | areas for the name index |
| names | stopped | | 24 min 58 s, 12.5 GB | none |
| upload | 6 min 22 s | | 6 min 32 s | the packs, with rclone, beside names |

Every step logged 0.0 cores of steal time.

themed's parts: simplification logged 24 min in all (1,469 s, from 1,323 s); ways and nodes 3 min 9 s (189 s, from 120 s).

kinds' parts:

| Part of kinds | Time | 2026-12-24b |
|---|---:|---:|
| split (its log's clock at the last tile) | 23 min 43 s | 13 min 9 s |
| the by-kind copy: trees and directories | 284.1 s | 128.4 s |
| the by-kind copy: pack written | 48.7 s | 29.4 s |
| tag index | 46.9 s | 24.6 s |
| the named-areas copy: trees and directories | 17.6 s | 10.9 s |
| the named-areas copy: pack written | 5.1 s | 3.5 s |

### What it made

| | Files | Size | 2026-12-24b |
|---|---:|---:|---:|
| Sidecar | 32,699 | 69.3 GB | 31,519, 65.9 GB |
| … its packs | | 42.9 GB | 43.0 GB |
| … the by-kind copy | | 20.9 GB | 17.5 GB |
| … tags.bin | | 0.89 GB | 0.75 GB |
| … the named-areas copy | | 2.5 GB | 2.5 GB |
| … ways.bin and nodes.bin | | 1.4 GB | 1.4 GB |
| … huge shapes' coarse outlines | | 0.36 GB | 0.36 GB |

The packs by part, from themed's log:

| Part | Size | 2026-12-24b |
|---|---:|---:|
| huge shapes | 4.51 GB | 4.51 GB |
| roads | 11.69 GB | 11.69 GB |
| land | 10.84 GB | 10.84 GB |
| buildings | 8.98 GB | 8.97 GB |
| poi | 3.47 GB | 3.47 GB |
| routes | 1.65 GB | 1.65 GB |
| heads | 0.59 GB | 0.59 GB |
| addresses | 0.59 GB | 0.59 GB |
| points | 0.56 GB | 0.56 GB |
| way names | none | 0.16 GB |

### Worth watching

- **The by-kind copy is 3.4 GB (19%) bigger,** for what it now holds, and the tag index 0.14 GB. The packs lost the way names' 0.16 GB.
- **kinds took twice as long** (43 min, from 22 min): its split 80% longer, its trees and directories 2.2 times. PR 1026 puts the trees and directories on every core.
- **Everything else took 20-30% longer,** about as much slower as this machine's one core was (build 30%, themed 31%). The same build on 2026-12-24b's machine would say how much is the code.

## 2026-12-24b: simplified lines, huge shapes once, theme dictionaries, ways and nodes by id

A full build, name index included, without PROFILE, on the same planet as 2026-12-24a (OSM revision 125178), so its sizes compare code with code. The changes to the build since 2026-12-24a:
- Each huge shape is written once, not once per tile (PR 936).
- Lines are simplified where that moves them by under 0.6 m (PR 967).
- A 32 kB zstd dictionary for each theme, the tile heads and the by-kind copy (PR 974).
- Every way and node by its id: `ways.bin` and `nodes.bin` (PR 985).
- Huge shapes' coarse outlines in files of their own (PR 996), with lengths for huge lines (PRs 964, 965) and without rings smaller than their error (PR 952).
- The name index: 32 KB blocks (names-9, PR 943), and no addr table (PR 944).

All steps are compared with 2026-12-24a.

- **Machine:** a CPX42 again (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 241 GB of 301 GB used after the build.
- **Code:** commit `a962635`. The packs' index says the working tree had uncommitted changes (`dirty`), so the code that ran may not be exactly that commit. It's from before PR 992, so the packs still have their way names (161 MB).
- **Input:** the planet GOB already in WORK (72.9 GB), so the gob step took 8 s.
- **Total:** 2 h 17 min of steps, then 1 min 20 s of upload after them (the packs' 6 min 32 s ran beside names). It finished at 02:12 by the pipeline's clock.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261224b/

| Step | Time | Peak memory | 2026-12-24a | What it made |
|---|---:|---:|---:|---|
| gob | 8 s | 0.0 GB | 24 s, 0.0 GB | the planet GOB, already there |
| build | 37 min 41 s | **13.9 GB** | 32 min 0 s, 14.0 GB | the sidecar |
| themed | 50 min 59 s | 10.5 GB | 20 min 10 s, 5.9 GB | packs: 59,229 tiles, 43.0 GB; ways.bin and nodes.bin: 1.4 GB |
| crossings | 4 min 24 s | 2.9 GB | 3 min 58 s, 2.8 GB | crossings.tsv, beside themed |
| cellparts | 30 s | 1.8 GB | 36 s, 1.9 GB | the packs' parts, cut at cells |
| kinds | 21 min 48 s | **12.9 GB** | 17 min 38 s, 9.7 GB | the by-kind copy: 17.5 GB, and the named-areas copy: 2.5 GB; tags.bin: 0.75 GB in 188 parts |
| columns | 35 s | 7.0 GB | 37 s, 7.4 GB | head columns |
| tilesbin | 5 s | 1.1 GB | 6 s, 0.9 GB | tiles.bin, in pieces |
| kindspieces | 4 s | 0.8 GB | 4 s, 0.8 GB | the by-kind directory, in pieces |
| areas | 2 s | 0.3 GB | 3 s, 0.3 GB | areas for the name index |
| qrank | 5 s | 0.0 GB | 6 s, 0.0 GB | QRank's SQLite copy, downloaded |
| names | 24 min 58 s | **12.5 GB** | 26 min 30 s, 13.3 GB | the name index: 24.1 GB |
| upload | 6 min 32 s | | 7 min 0 s | the packs, with rclone, beside names |
| upload-names | 1 min 20 s | | 1 min 40 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

themed's parts: simplification logged 22 min in all (1,323 s); writing the tiles took 26 min 39 s by its log's clock after that; ways and nodes 2 min (120 s).

kinds' parts:

| Part of kinds | Time | 2026-12-24a |
|---|---:|---:|
| split (its log's clock at the last tile) | 13 min 9 s | 9 min 40 s |
| the by-kind copy: trees and directories | 128.4 s | 90.5 s |
| the by-kind copy: pack written | 29.4 s | 29.0 s |
| tag index | 24.6 s | 25.1 s |
| the named-areas copy: trees and directories | 10.9 s | 11.2 s |
| the named-areas copy: pack written | 3.5 s | 3.1 s |

### What it made

| | Files | Size | 2026-12-24a |
|---|---:|---:|---:|
| Sidecar | 31,519 | 65.9 GB | 34,556, 72.6 GB |
| … its packs | | 43.0 GB | 50.2 GB |
| … the by-kind copy | | 17.5 GB | 18.7 GB |
| … tags.bin | | 0.75 GB | 0.75 GB |
| … the named-areas copy | | 2.5 GB | 2.7 GB |
| … ways.bin and nodes.bin | | 1.4 GB | none |
| … huge shapes' coarse outlines | | 0.36 GB | in the packs |
| Name index | 6,256 | 24.1 GB | 7,960, 30.9 GB |

The packs by part, from themed's log:

| Part | Size | 2026-12-24a |
|---|---:|---:|
| huge shapes | 4.51 GB | 9.46 GB |
| roads | 11.69 GB | 12.84 GB |
| land | 10.84 GB | 11.51 GB |
| buildings | 8.97 GB | 8.97 GB |
| poi | 3.47 GB | 3.69 GB |
| routes | 1.65 GB | 1.67 GB |
| heads | 0.59 GB | 0.67 GB |
| addresses | 0.59 GB | 0.62 GB |
| points | 0.56 GB | 0.58 GB |
| way names | 0.16 GB | 0.16 GB |

### Worth watching

- **The packs are 7.1 GB (14%) smaller,** on the same planet. Most of it is huge shapes (−4.9 GB), then roads (−1.1 GB) and land (−0.7 GB). Buildings didn't change at all (8,974.62 MB both times).
- **The name index is 6.8 GB (22%) smaller,** with 1,700 fewer files.
- **themed took 2.5 times as long** (51 min, from 20 min), and its peak rose to 10.5 GB, from 5.9 GB. Simplification is 22 min of it, and holds about 4 GB while it runs.
- **kinds peaked at 12.9 GB, from 9.7 GB,** on a machine with 15 GB and no swap. Its split took 36% longer.
- **build took 18% longer** on the same input. The machine check at the start says the machine was busy then, as last time: all 8 cores at once took 0.58 s for the trig check against 0.33 s on one core. By the end they matched (0.31 s against 0.31 s).

## 2026-12-24a: a new planet, coarse outlines, and popularity

A full build, name index included, without PROFILE, on a newer planet than 2026-12-23b's: OSM revision 125178, from 2026-12-24 01:00 UTC (2026-12-23b's was 125154). The changes to the build since 2026-12-23b:
- Huge shapes have coarse outlines, as their own ranges (PR 907).
- A record's popularity is its `@pop` tag, from QRank (PR 892).
- The name index's addresses are a row per feature, with its kind (PR 909).
- A way's points past a tile's north edge are put at that edge (PR 914).
- The BASEMAP_IDS build mode is gone (PR 912). Production builds didn't use it.

All steps are compared with 2026-12-23b. The input differs as well as the code, so sizes and times compare build with build, not code with code.

- **Machine:** a CPX42 again (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 251 GB of 301 GB used after the build.
- **Code:** commit `4212b63`. The packs' index says the working tree had uncommitted changes (`dirty`), so the code that ran may not be exactly that commit.
- **Input:** the planet GOB already in WORK (its file dated 2026-12-24, 72.9 GB), so the gob step took 24 s.
- **Total:** 1 h 38 min of steps, then 1 min 40 s of upload after them (the packs' 7 min 0 s ran beside names). It finished at 15:15 by the pipeline's clock.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261224a/

| Step | Time | Peak memory | 2026-12-23b | What it made |
|---|---:|---:|---:|---|
| gob | 24 s | 0.0 GB | none | the planet GOB, already there |
| build | 32 min 0 s | **14.0 GB** | 28 min 0 s, 14.0 GB | the sidecar |
| themed | 20 min 10 s | 5.9 GB | 16 min 33 s, 5.6 GB | packs: 59,229 tiles, 50.2 GB |
| crossings | 3 min 58 s | 2.8 GB | 3 min 40 s, 2.8 GB | crossings.tsv, beside themed |
| cellparts | 36 s | 1.9 GB | 20 s, 1.9 GB | the packs' parts, cut at cells |
| kinds | 17 min 38 s | **9.7 GB** | 14 min 39 s, 8.8 GB | the by-kind copy: 18.7 GB, and the named-areas copy: 2.7 GB; tags.bin: 0.75 GB in 190 parts |
| columns | 37 s | 7.4 GB | 29 s, 6.7 GB | head columns |
| tilesbin | 6 s | 0.9 GB | 5 s, 0.9 GB | tiles.bin, in pieces |
| kindspieces | 4 s | 0.8 GB | 3 s, 0.8 GB | the by-kind directory, in pieces |
| areas | 3 s | 0.3 GB | 2 s, 0.3 GB | areas for the name index |
| qrank | 6 s | 0.0 GB | 6 s, 0.0 GB | QRank's SQLite copy, downloaded |
| names | 26 min 30 s | **13.3 GB** | 23 min 52 s, 14.1 GB | the name index: 30.9 GB |
| upload | 7 min 0 s | | 6 min 35 s | the packs, with rclone, beside names |
| upload-names | 1 min 40 s | | 1 min 34 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

kinds' parts:

| Part of kinds | Time | 2026-12-23b |
|---|---:|---:|
| split (its log's clock at the last tile) | 9 min 40 s | 8 min 9 s |
| the by-kind copy: trees and directories | 90.5 s | 54.5 s |
| the by-kind copy: pack written | 29.0 s | 20.8 s |
| tag index | 25.1 s | 22.4 s |
| the named-areas copy: trees and directories | 11.2 s | 9.7 s |
| the named-areas copy: pack written | 3.1 s | 2.8 s |

### What it made

| | Files | Size | 2026-12-23b |
|---|---:|---:|---:|
| Sidecar | 34,556 | 72.6 GB | 33,934, 70.9 GB |
| … its packs | | 50.2 GB | 48.5 GB |
| … the by-kind copy | | 18.7 GB | 18.6 GB |
| … tags.bin | | 0.75 GB | 0.75 GB |
| … the named-areas copy | | 2.7 GB | 2.7 GB |
| Name index | 7,960 | 30.9 GB | 7,855, 30.5 GB |

### Worth watching

- **Every big step slower than 2026-12-23b:** build 14% more time, themed 22%, kinds 20%, names 11%. The machine check at the start says the machine was busy then. All 8 cores at once took 0.61 s for the trig check against 0.33 s on one core. By the end they matched (0.34 s against 0.33 s). Some of the slowdown is likely the machine, and some the bigger output. This build can't say how much of each.
- **The packs grew 1.6 GB (3.5%):** the first build with coarse outlines (PR 907) and `@pop` tags (PR 892), on a day-newer planet. How much is the outlines can be measured from this build (issue 916).
- **kinds' by-kind trees took 66% longer** (90.5 s, from 54.5 s), more than the 19% of its split. Its peak rose to 9.7 GB, from 8.8 GB.
- **Memory:** build peaked at 14.0 GB on a machine with 15 GB and no swap, as before. names came down to 13.3 GB, from 14.1 GB.

## 2026-12-23b: names-8, huge shapes' areas, and kinds on every core

A full build, name index included, without PROFILE. The input is the same planet as 2026-12-23a's (OSM revision 125154). The changes since 2026-12-23a:
- kinds builds the tag index's sections and the copies' trees on every core (PR 864).
- A record with a huge shape has its area as an `@size` tag (PR 876).
- The name index is `names-8`: a row's size is its real area, not its box's (PR 879).
- Every step longer than about 5 s logs the time of each of its parts (PR 862).

All steps are compared with 2026-12-23a.

- **Machine:** a CPX42 again (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 250 GB of 301 GB used after the build.
- **Code:** commit `7ac9876`.
- **Input:** the planet GOB already in WORK (its file dated 2026-12-23), so no gob step.
- **Total:** 1 h 24 min of steps, then 1 min 34 s of upload after them (the packs' 6 min 35 s ran beside names). Start to finish: 22:09 to 23:36.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261223b/

| Step | Time | Peak memory | 2026-12-23a | What it made |
|---|---:|---:|---:|---|
| build | 28 min 0 s | **14.0 GB** | 50 min 0 s, 13.8 GB | the sidecar |
| themed | 16 min 33 s | 5.6 GB | 37 min 46 s, 5.7 GB | packs: 59,220 tiles, 48.5 GB |
| crossings | 3 min 40 s | 2.8 GB | 6 min 23 s, 3.0 GB | crossings.tsv, beside themed |
| cellparts | 20 s | 1.9 GB | 56 s, 1.9 GB | the packs' parts, cut at cells |
| kinds | 14 min 39 s | **8.8 GB** | 30 min 8 s, 9.0 GB | the by-kind copy: 18.6 GB, and the named-areas copy: 2.7 GB; tags.bin: 0.75 GB in 188 parts |
| columns | 29 s | 6.7 GB | 1 min 4 s, 6.6 GB | head columns |
| tilesbin | 5 s | 0.9 GB | 14 s, 0.9 GB | tiles.bin, in pieces |
| kindspieces | 3 s | 0.8 GB | 12 s, 0.8 GB | the by-kind directory, in pieces |
| areas | 2 s | 0.3 GB | 11 s, 0.3 GB | areas for the name index |
| qrank | 6 s | 0.0 GB | 10 s, 0.0 GB | QRank's SQLite copy, downloaded |
| names | 23 min 52 s | **14.1 GB** | 48 min 0 s, 13.8 GB | the name index: 30.5 GB |
| upload | 6 min 35 s | | 6 min 47 s | the packs, with rclone, beside names |
| upload-names | 1 min 34 s | | 1 min 42 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

kinds' parts (PR 862), the first build to log them:

| Part of kinds | Time |
|---|---:|
| split (its log's clock at the last tile) | 8 min 9 s |
| the by-kind copy: trees and directories | 54.5 s |
| the by-kind copy: pack written | 20.8 s |
| tag index | 22.4 s |
| the named-areas copy: trees and directories | 9.7 s |
| the named-areas copy: pack written | 2.8 s |

### What it made

| | Files | Size | 2026-12-23a |
|---|---:|---:|---:|
| Sidecar | 33,934 | 70.9 GB | 33,925, 70.9 GB |
| … its packs | | 48.5 GB | 48.5 GB |
| … the by-kind copy | | 18.6 GB | 18.6 GB |
| … tags.bin | | 0.75 GB | 0.74 GB |
| … the named-areas copy | | 2.7 GB | 2.7 GB |
| Name index | 7,855 | 30.5 GB | 7,832, 30.4 GB |

### Worth watching

- **Every step about twice as fast, on the same input:** build 44% less time, themed 56%, kinds 51%, names 50%. The machine checks say this machine was faster. All 8 cores at once took about as long as one core alone (trig: 0.28 s on one, 0.29 s on all 8, at the start and the end). 2026-12-23a's all-core checks took 0.67 s at the start. So 2026-12-23a's slowness was most likely its machine.
- **PR 864's own saving can't be told apart from the machine's:** kinds' split, which PR 864 didn't change, took 49% less time too (8 min 9 s, from 15 min 52 s). The parts it did change (both copies' trees and directories, and the tag index) took 1 min 27 s in all here. The next build on a comparable machine will show it.
- **Memory:** build peaked at 14.0 GB and names at 14.1 GB, on a machine with 15 GB and no swap. Both are a little higher than 2026-12-23a's.

## 2026-12-23a: names-7, zstd pack pieces, and machine checks

A full build, name index included, with PROFILE=1. The input is the same planet as 2026-12-22b's (OSM revision 125154), so the steps compare code with code. The changes since 2026-12-22b:
- The name index is `names-7`: rows' points are cells of the map data's grid (PR 840).
- The packs' pieces are compressed with zstd instead of gzip (PR 847).
- The first low-zoom batch's members are found during the junctions pass (PR 841).
- Each step logs its steal time, and the machine's speed is checked before and after the build (PR 848). PROFILE's perf samples the whole machine (PR 849), so this build's profiles can't be compared with earlier ones.

All steps are compared with 2026-12-22b.

- **Machine:** the same CPX42 (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 249 GB of 301 GB used after the build.
- **Code:** commit `8ed6eb9`.
- **Input:** the planet GOB already in WORK (its file dated 2026-12-23).
- **Total:** 2 h 49 min of steps, then 1 min 42 s of upload after them (the packs' 6 min 47 s ran beside names). Start to finish: 15:06 to 18:01.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261223a/

| Step | Time | Peak memory | 2026-12-22b | What it made |
|---|---:|---:|---:|---|
| gob | 47 s | 0.0 GB | 24 s, 0.0 GB | the planet GOB |
| build | 50 min 0 s | **13.8 GB** | 35 min 19 s, 13.9 GB | the sidecar |
| themed | 37 min 46 s | 5.7 GB | 25 min 45 s, 5.6 GB | packs: 59,220 tiles, 48.5 GB |
| crossings | 6 min 23 s | 3.0 GB | 4 min 41 s, 2.7 GB | crossings.tsv, beside themed |
| cellparts | 56 s | 1.9 GB | 51 s, 1.9 GB | the packs' parts, cut at cells |
| kinds | 30 min 8 s | **9.0 GB** | 23 min 56 s, 8.9 GB | the by-kind copy: 18.6 GB, and the named-areas copy: 2.7 GB; tags.bin: 0.74 GB in 187 parts |
| columns | 1 min 4 s | 6.6 GB | 55 s, 6.7 GB | head columns |
| tilesbin | 14 s | 0.9 GB | 10 s, 1.0 GB | tiles.bin, in pieces |
| kindspieces | 12 s | 0.8 GB | 8 s, 0.8 GB | the by-kind directory, in pieces |
| areas | 11 s | 0.3 GB | 5 s, 0.3 GB | areas for the name index |
| qrank | 10 s | 0.0 GB | 8 s, 0.0 GB | QRank's SQLite copy, downloaded |
| names | 48 min 0 s | **13.8 GB** | 39 min 8 s, 14.0 GB | the name index: 30.4 GB |
| upload | 6 min 47 s | | 6 min 48 s | the packs, with rclone, beside names |
| upload-names | 1 min 42 s | | 1 min 44 s | the name index, with rclone |

Every step logged 0.0 cores of steal time.

### What it made

| | Files | Size | 2026-12-22b |
|---|---:|---:|---:|
| Sidecar | 33,925 | 70.9 GB | 33,657, 70.5 GB |
| … its packs | | 48.5 GB | 48.1 GB |
| … the by-kind copy | | 18.6 GB | 18.7 GB |
| … tags.bin | | 0.74 GB | 0.77 GB |
| … the named-areas copy | | 2.7 GB | 2.7 GB |
| Name index | 7,832 | 30.4 GB | 7,706, 29.8 GB |

### Worth watching

- **Every step slower, on the same input:** build by 42%, themed by 47%, kinds by 26%, names by 23%. PRs 841 and 847 should each have made a step faster, not slower. The machine checks point to the machine. On one core, each check took about as long at the end as at the start (trig: 0.34 s, then 0.36 s). On all 8 cores at once, each took 35 to 48% less time at the end (trig: 0.67 s, then 0.44 s; zstd: 0.58 s, then 0.31 s). So early on, when build and themed ran, the machine gave the build far less of its 8 cores, while steal time read 0. That isn't confirmed. Rebuilding one step on both commits, back to back, would tell.
- **Memory:** build and names both peaked at 13.8 GB, on a machine with 15 GB and no swap.
- **Packs:** 0.44 GB (0.9%) bigger, with zstd pieces.
- **Points move by up to about 1 m in the name index (names-7):** one address on Waterloo's city line, n4035439261 (239 Benjamin Road), is now outside it. Waterloo has 14,026 addresses, not 14,027.

## 2026-12-22b: format pruning (#785), and the areas copy built in kinds' read

A full build, name index included, with PROFILE=1. The changes since 2026-12-22a:
- Older formats are no longer written or read: goblin-14, codec 11, tiles.bin 3 and tags.bin 2 only (PRs 813, 816, 818, 819). The ~2 m grid and key sets go (PRs 822, 823).
- The kinds root is binary again, with its boxes in cells (PR 824).
- The by-kind and named-areas copies are built from one read, and cells' latitudes come from a table (PR 812). There is no separate areacopy step.
- The low-zoom tiles' members are found first, each tile once (PR 828).
- crossings runs beside themed (PR 821). Steps' stderr goes into their logs too (PR 811).

The names index is still `names-6`: the cells format (PR 840) was merged after this build started.

All steps are compared with 2026-12-22a.

- **Machine:** the same CPX42 (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 248 GB of 301 GB used after the build.
- **Code:** commit `98c8171`.
- **Input:** the planet GOB already in WORK (its file dated 2026-12-23).
- **Total:** 2 h 7 min of steps, then 1 min 44 s of upload after them (the packs' 6 min 48 s ran beside names). Start to finish: 03:10 to 05:20.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261222b/

| Step | Time | Peak memory | 2026-12-22a | What it made |
|---|---:|---:|---:|---|
| gob | 24 s | 0.0 GB | 27 s, 0.0 GB | the planet GOB |
| build | 35 min 19 s | **13.9 GB** | 46 min 1 s, 13.0 GB | the sidecar |
| themed | 25 min 45 s | 5.6 GB | 20 min 8 s, 5.2 GB | packs: 59,220 tiles, 48.1 GB |
| crossings | 4 min 41 s | 2.7 GB | 1 min 49 s, 3.0 GB | crossings.tsv, beside themed |
| cellparts | 51 s | 1.9 GB | 19 s, 1.9 GB | the packs' parts, cut at cells |
| kinds | 23 min 56 s | **8.9 GB** | 15 min 46 s, 8.4 GB, and areacopy's 5 min 19 s | the by-kind copy: 18.7 GB, and the named-areas copy: 2.7 GB; tags.bin: 0.77 GB in 192 parts |
| columns | 55 s | 6.7 GB | 31 s, 6.9 GB | head columns |
| tilesbin | 10 s | 1.0 GB | 5 s, 1.1 GB | tiles.bin, in pieces |
| kindspieces | 8 s | 0.8 GB | 4 s, 0.8 GB | the by-kind directory, in pieces |
| areas | 5 s | 0.3 GB | 2 s, 0.3 GB | areas for the name index |
| qrank | 8 s | 0.0 GB | 9 s, 0.0 GB | QRank's SQLite copy, downloaded |
| names | 39 min 8 s | **14.0 GB** | 24 min 37 s, 13.4 GB | the name index: 29.8 GB |
| upload | 6 min 48 s | | 7 min 0 s | the packs, with rclone, beside names |
| upload-names | 1 min 44 s | | 1 min 39 s | the name index, with rclone |

### What it made

| | Files | Size | 2026-12-22a |
|---|---:|---:|---:|
| Sidecar | 33,657 | 70.5 GB | 33,617, 70.4 GB |
| … its packs | | 48.1 GB | 48.0 GB |
| … the by-kind copy | | 18.7 GB | 18.3 GB |
| … tags.bin | | 0.77 GB | 0.76 GB |
| … the named-areas copy | | 2.7 GB | 2.6 GB |
| Name index | 7,706 | 29.8 GB | 7,703, 29.8 GB |

### Worth watching

- **Slower, except build:** build was 23% faster. Every other step was slower: themed by 28%, kinds (with the areas copy) by 14%, and names by 59%. In names every area's steps were slower by about the same factor: area 00 took 53 s, against 29 s. That points to the machine (shared vCPUs, PROFILE's sampling) more than the code, but it isn't confirmed. Rebuilding one area on both commits would tell.
- **Memory:** names peaked at 14.0 GB and build at 13.9 GB, up 0.6 and 0.9 GB, on a machine with 15 GB and no swap. That's the closest either has come.
- **Towns with a country:** 3,386,325 of 3,386,368, up from 2,604,910. Which change did it is not looked into.
- **crossings:** beside themed it took 4 min 41 s, but it's off the critical path now.

## 2026-12-22a: has_tag completeness, rare kind keys copied, and a new name index

A full build, name index included. The changes since 2026-12-21d:
- The by-kind copy also holds roads, buildings and small points with a rare kind key (PR 772).
- Keys almost entirely in the copy are copied whole, and `tags.bin` says which keys it has whole, for `has_tag()` (PR 796).
- Routes blocks are cut by their rows' points (PR 782).
- Tiles and the copy keep whole tag sets only (PR 786).
- Every tagged node on a network way is a junction (PR 770).
- The name index gains addresses' `osm` columns (PR 790).

Without PROFILE.

Pack steps are compared with 2026-12-21d. The name index, crossings, areas and qrank steps are compared with 2026-12-21b, the last build that ran them.

- **Machine:** the same CPX42 (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 248 GB of 301 GB used after the build.
- **Code:** commit `a650c2a`.
- **Input:** the planet GOB already in WORK (its file dated 2026-12-22).
- **Total:** 1 h 55 min of steps, then 1 min 39 s of upload after them (the packs' 7 min ran beside names). Start to finish: 21:56 to 23:54.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261222a/

| Step | Time | Peak memory | Before | What it made |
|---|---:|---:|---:|---|
| gob | 27 s | 0.0 GB | 16 s, 0.0 GB | the planet GOB |
| build | 46 min 1 s | **13.0 GB** | 50 min 5 s, 12.9 GB | the sidecar |
| themed | 20 min 8 s | 5.2 GB | 20 min 0 s, 5.0 GB | packs: 59,209 tiles, 48.0 GB |
| cellparts | 19 s | 1.9 GB | 32 s, 1.8 GB | the packs' parts, cut at cells |
| kinds | 15 min 46 s | **8.4 GB** | 15 min 38 s, 8.2 GB | the by-kind copy: 18.3 GB; tags.bin: 0.76 GB in 192 parts |
| areacopy | 5 min 19 s | 5.7 GB | 6 min 11 s, 5.7 GB | the named-areas copy: 2.6 GB |
| columns | 31 s | 6.9 GB | 35 s, 6.9 GB | head columns |
| crossings | 1 min 49 s | 3.0 GB | 2026-12-21b: 2 min 19 s, 2.7 GB | crossings.tsv |
| tilesbin | 5 s | 1.1 GB | 5 s, 1.1 GB | tiles.bin, in pieces |
| kindspieces | 4 s | 0.8 GB | 4 s, 0.8 GB | the by-kind directory, in pieces |
| areas | 2 s | 0.3 GB | 2026-12-21b: 4 s, 0.2 GB | areas for the name index |
| qrank | 9 s | 0.0 GB | 2026-12-21b: 7 s, 0.0 GB | QRank's SQLite copy, downloaded |
| names | 24 min 37 s | **13.4 GB** | 2026-12-21b: 28 min 32 s, 12.2 GB | the name index: 29.8 GB |
| upload | 7 min 0 s | | 6 min 37 s | the packs, with rclone, beside names |
| upload-names | 1 min 39 s | | 2026-12-21b: 1 min 26 s | the name index, with rclone |

### What it made

| | Files | Size | Before |
|---|---:|---:|---:|
| Sidecar | 33,617 | 70.4 GB | 33,401, 69.5 GB |
| … its packs | | 48.0 GB | 47.8 GB |
| … the by-kind copy | | 18.3 GB | 18.1 GB |
| … tags.bin | | 0.76 GB | 0.74 GB |
| … the named-areas copy | | 2.6 GB | 2.6 GB |
| Name index | 7,703 | 29.8 GB | 2026-12-21b: 6,832, 26.3 GB |

### Worth watching

- **Memory:** names' peak rose to 13.4 GB from 12.2 GB, close to the machine's 15 GB with no swap. The name index grew 13% (3.5 GB), likely from addresses' `osm` columns (PR 790), not confirmed.
- **The copy:** only 1% bigger with rare kind keys and widened keys. kinds' log doesn't show how many keys were widened: the pipeline keeps only its stdout. The live files do show `tags.bin`'s complete-key counts: `brand` and `cuisine` complete, `surface` and `postal_code` not.
- **build:** 4 min faster than 2026-12-21d, on the same shared vCPUs. Not looked into.

## 2026-12-21d: goblin-14 themes in blocks, the by-kind copy deduped

The sidecar built again from the same planet GOB, then packs at goblin-14: a tile's themes in blocks of 32 kB, each with its box (PR 746, PR 749). With kinds' changes since 2026-12-21c: each block gzipped once (PR 740), records between its passes in recbin (PR 744), a record from several tiles once (PR 750), and `tags.bin` in parts (PR 745). Built with PACKS_ONLY=1: no crossings or name index, the site pairs it with planet-names-20261221b. Without PROFILE.

Compared with 2026-12-21c, and its build step with 2026-12-21b's, below.

- **Machine:** the same CPX42 (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 216 GB of 301 GB used after the build.
- **Code:** commit `dda6cb3`.
- **Input:** the planet GOB of 2026-12-21, already in WORK.
- **Total:** 1 h 33 min of steps, then 6 min 37 s of upload, and a second upload pass of 1 min 52 s that sent nothing.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261221d/

| Step | Time | Peak memory | 2026-12-21c | What it made |
|---|---:|---:|---:|---|
| gob | 16 s | 0.0 GB | 1 min 13 s, 0.1 GB | the planet GOB |
| build | 50 min 5 s | **12.9 GB** | not run (2026-12-21b: 53 min 57 s, 12.9 GB) | the sidecar |
| themed | 20 min 0 s | 5.0 GB | 14 min 49 s, 5.1 GB | packs: 59,209 tiles, 47.8 GB |
| cellparts | 32 s | 1.8 GB | 31 s, 0.6 GB | the packs' parts, cut at cells |
| kinds | 15 min 38 s | **8.2 GB** | 21 min 58 s, 7.1 GB | the by-kind copy: 18.1 GB; tags.bin: 0.74 GB in 186 parts |
| areacopy | 6 min 11 s | 5.7 GB | 6 min 40 s, 4.0 GB | the named-areas copy: 2.6 GB |
| columns | 35 s | 6.9 GB | 35 s, 6.2 GB | head columns |
| tilesbin | 5 s | 1.1 GB | 4 s, 0.4 GB | tiles.bin, in pieces |
| kindspieces | 4 s | 0.8 GB | 3 s, 0.4 GB | the by-kind directory, in pieces |
| upload | 6 min 37 s | | 6 min 38 s | the packs, with rclone |
| upload | 1 min 52 s | | not run | a second pass: 28,562 files checked, none sent |

### What it made

| | Files | Size | 2026-12-21b |
|---|---:|---:|---:|
| Sidecar | 33,401 | 69.5 GB | 32,077, 66.5 GB |
| … its packs | | 47.8 GB | 45.5 GB |
| … the by-kind copy | | 18.1 GB | 18.1 GB |
| … tags.bin | | 0.74 GB | none (2026-12-21c: 0.71 GB) |
| … the named-areas copy | | 2.6 GB | 2.6 GB |

### Worth watching

- **Memory:** kinds' peak rose to 8.2 GB from 7.1 GB, even with its records in recbin. Most other steps' peaks rose too (cellparts 0.6 to 1.8 GB, areacopy 4.0 to 5.7 GB); not looked into yet.
- **themed:** 5 min 11 s (35%) slower, and the packs 5% bigger, with themes in blocks.
- **kinds:** 6 min 20 s (29%) faster.

## 2026-12-21c: the tag index (packs only)

The packs of 2026-12-21b again, from its sidecar, with kinds' new tag index: `tags.bin`, every key and value of the by-kind copy and the blocks that have them, for `has_tag()` without a kind (PR 731). Built with PACKS_ONLY=1: no crossings or name index, the site pairs it with planet-names-20261221b. With PROFILE=1.

Compared with 2026-12-21b, below.

- **Machine:** the same CPX42 (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 175 GB of 301 GB used after the build.
- **Code:** commit `a8f1623`.
- **Input:** 2026-12-21b's sidecar, still in WORK: the build step wasn't run.
- **Total:** 45 min 53 s of steps, then 6 min 38 s of upload after them (with no name index to build beside).
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261221c/

| Step | Time | Peak memory | 2026-12-21b | What it made |
|---|---:|---:|---:|---|
| gob | 1 min 13 s | 0.1 GB | 48 s, 0.0 GB | the planet GOB |
| themed | 14 min 49 s | 5.1 GB | 15 min 53 s, 5.0 GB | packs: 59,199 tiles, 45.5 GB |
| cellparts | 31 s | 0.6 GB | 33 s, 0.6 GB | the packs' parts, cut at cells |
| kinds | 21 min 58 s | **7.1 GB** | 19 min 3 s, 6.0 GB | the by-kind copy: 18.1 GB; tags.bin: 0.71 GB |
| areacopy | 6 min 40 s | 4.0 GB | 6 min 55 s, 4.1 GB | the named-areas copy: 2.6 GB |
| columns | 35 s | 6.2 GB | 39 s, 6.2 GB | head columns |
| tilesbin | 4 s | 0.4 GB | 3 s, 0.4 GB | tiles.bin, in pieces |
| kindspieces | 3 s | 0.4 GB | 4 s, 0.4 GB | the by-kind directory, in pieces |
| upload | 6 min 38 s | | 6 min 23 s | the packs, with rclone |

### Worth watching

- **The tag index's cost:** kinds took 2 min 55 s (15%) longer and 1.0 GB more memory; `tags.bin` is 0.71 GB, 1% of the packs.
- **Everything else** is within a minute of 2026-12-21b.

## 2026-12-21b: addresses in local order, route_masters by name

A new planet GOB, of 2026-12-21, built with the name index's changes since 2026-12-21a: addresses in their country's order, with `addr:place` (PR 715), route_masters by name (PR 716), and QRank read without a lock around each value (PR 712). Built with PROFILE=1, the first build to have where each step's time went (PR 710, PR 727): a few percent slower.

Compared with 2026-12-21a, below.

- **Machine:** the same CPX42 (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 241 GB of 301 GB used after the build.
- **Code:** main after PR 716 for the steps; the record's own run was at commit `36bcb7f`.
- **Input:** the planet GOB of 2026-12-21, downloaded by vm-setup.sh: the gob step only checked its SHA-256.
- **Total:** 2 h 9 min of steps (2026-12-21a: 1 h 49 min), then 1 min 26 s of upload after them (the packs' 6 min 23 s ran beside names). The run stopped at the end on a false SHA-256 failure, fixed by PR 732, and its record on goblin-rs's missing cargo, fixed by PR 733; both re-run steps are left out.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261221b/

| Step | Time | Peak memory | 2026-12-21a | What it made |
|---|---:|---:|---:|---|
| gob | 48 s | 0.0 GB | 1 min 12 s, 0.0 GB | the planet GOB's SHA-256, checked |
| build | 53 min 57 s | **12.9 GB** | 42 min 38 s, 12.7 GB | the sidecar |
| themed | 15 min 53 s | 5.0 GB | 14 min 27 s, 5.1 GB | packs: 59,199 tiles, 45.5 GB |
| cellparts | 33 s | 0.6 GB | 59 s, 0.5 GB | the packs' parts, cut at cells |
| kinds | 19 min 3 s | 6.0 GB | 18 min 26 s, 5.7 GB | the by-kind copy: 18.1 GB |
| areacopy | 6 min 55 s | 4.1 GB | 6 min 17 s, 4.1 GB | the named-areas copy: 2.6 GB |
| columns | 39 s | 6.2 GB | 34 s, 5.8 GB | head columns |
| crossings | 2 min 19 s | 2.7 GB | not run | crossings.tsv |
| tilesbin | 3 s | 0.4 GB | 1 s, 0.4 GB | tiles.bin, in pieces |
| kindspieces | 4 s | 0.4 GB | 1 s, 0.3 GB | the by-kind directory, in pieces |
| areas | 4 s | 0.2 GB | 2 s, 0.2 GB | areas for the name index |
| qrank | 7 s | 0.0 GB | 8 s, 0.0 GB | QRank's SQLite copy, downloaded |
| names | 28 min 32 s | **12.2 GB** | 22 min 49 s, 12.2 GB | the name index: 26.3 GB |
| upload | 6 min 23 s | | 4 min 8 s | the packs, with rclone, beside names |
| upload-names | 1 min 26 s | | 1 min 22 s | the name index, with rclone |

### What it made

| | Files | Size | 2026-12-21a |
|---|---:|---:|---:|
| Sidecar | 32,077 | 66.5 GB | 32,025, 66.3 GB |
| … its packs | | 45.5 GB | 45.5 GB |
| … the by-kind copy | | 18.1 GB | 17.9 GB |
| … the named-areas copy | | 2.6 GB | 2.6 GB |
| Name index | 6,832 | 26.3 GB | 6,824, 26.3 GB |

### Where the time went (PROFILE=1)

- **build:** 13% decompressing the GOB's blocks, 8% `square::covered`, 6% decoding tiles. Its threads wait on each other (a lock) 52% of the time.
- **themed:** 44% zstd compressing the packs. Its threads are running 83% of the time.
- **kinds:** 11% deflate compressing, about 6% parsing numbers from text (`dec2flt`, `from_str`).
- **names:** spread out: zstd 7%, sorting 5%, `rows_of` 3%.
- **cellparts:** waits on the disk 55% of the time.

### Worth watching

- **Speed:** build and names were slower than 2026-12-21a (11 and 6 minutes), more than PROFILE=1's few percent. The shared vCPUs may explain it, but that isn't confirmed.
- **Memory:** the same as 2026-12-21a: 2.1 GB of headroom at the build's peak.

## 2026-12-21a: the tile grid, relations by id, and their own shapes back

The same planet GOB as 2026-12-20a, built with goblin-13: every point on the z14 tile grid, with tighter and mostly-square buildings (PR 681). Relations keep their own shapes in the packs again (PR 670). themed writes `relations.bin`, to look a relation up by its id anywhere (PR 686). The sidecar stores squared rings compactly (GR2, PR 693). Also: themed's and kinds' logs show progress (PR 688), kinds writes its pack on every core (PR 665), as themed does its end and cellparts their parts (PR 692), and names reads the boundaries from themed's file (PR 666, PR 691).

Compared with 2026-12-20a, below.

- **Machine:** the same CPX42 (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 227 GB of 301 GB used after the build.
- **Code:** commit `8a35df5`: main at PR 694, plus the names change that became PR 697.
- **Input:** the planet GOB of 2026-12-20, already on disk: the gob step only checked its SHA-256.
- **Total:** 1 h 49 min of steps, then 1 min 22 s of upload after them (the packs' 4 min 8 s ran beside names). From start to end it took 2 h 49 min: themed was restarted, and the steps had about 38 min of gaps between them. 2026-12-20a: 2 h 53 min.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261221a/

| Step | Time | Peak memory | 2026-12-20a | What it made |
|---|---:|---:|---:|---|
| gob | 1 min 12 s | 0.0 GB | 1 min 43 s, 0.1 GB | the planet GOB's SHA-256, checked |
| build | 42 min 38 s | **12.7 GB** | 59 min 29 s, 10.8 GB | the sidecar |
| themed | 14 min 27 s | 5.1 GB | 17 min 53 s, 5.1 GB | packs: 59,199 tiles, 45.5 GB; relations.bin |
| cellparts | 59 s | 0.5 GB | 1 min 12 s, 0.5 GB | the packs' parts, cut at cells |
| kinds | 18 min 26 s | 5.7 GB | 38 min 25 s, 4.1 GB | the by-kind copy: 17.9 GB |
| areacopy | 6 min 17 s | 4.1 GB | 8 min 56 s, 3.9 GB | the named-areas copy: 2.6 GB |
| columns | 34 s | 5.8 GB | 54 s, 4.9 GB | head columns, counts 91 MB |
| crossings | not run | | 3 min 18 s, 3.1 GB | 2026-12-20a's crossings.tsv was still in WORK |
| tilesbin | 1 s | 0.4 GB | 2 s, 0.4 GB | tiles.bin, in pieces |
| kindspieces | 1 s | 0.3 GB | 3 s, 0.3 GB | the by-kind directory, in pieces |
| areas | 2 s | 0.2 GB | 4 s, 0.1 GB | areas for the name index |
| qrank | 8 s | 0.0 GB | 5 s, 0.0 GB | QRank's SQLite copy, downloaded |
| names | 22 min 49 s | **12.2 GB** | 41 min 9 s, 10.7 GB | the name index: 26.3 GB |
| upload | 4 min 8 s | | 5 min 28 s | the packs, with rclone, beside names |
| upload-names | 1 min 22 s | | 1 min 24 s | the name index, with rclone |

```mermaid
xychart-beta horizontal
  title "Peak memory by step (GB); the line is the machine's 15 GB"
  x-axis [gob, build, themed, cellparts, kinds, areacopy, columns, tilesbin, kindspieces, areas, qrank, names]
  y-axis "GB" 0 --> 16
  bar [0.0, 12.7, 5.1, 0.5, 5.7, 4.1, 5.8, 0.4, 0.3, 0.2, 0.0, 12.2]
  line [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15]
```

### What it made

| | Files | Size | 2026-12-20a |
|---|---:|---:|---:|
| Sidecar | 32,025 | 66.3 GB | 26,536, 51.7 GB |
| … its packs | | 45.5 GB | 32.8 GB |
| … the by-kind copy | | 17.9 GB | 16.6 GB |
| … the named-areas copy | | 2.6 GB | 2.1 GB |
| Name index | 6,824 | 26.3 GB | 6,771, 26.1 GB |

In the packs: roads 11.4 GB (10.3 GB before), land 10.9 GB (9.7), buildings 8.1 GB (6.6), huge shapes 8.0 GB (0.7 GB before: relations' own shapes, PR 670), poi 3.5 GB (3.0), routes 1.6 GB (0.7). `relations.bin` holds 16.0M relations (17.2M copies in tiles) in 23.8 MB.

### Worth watching

- **Speed:** most steps were faster than 2026-12-20a, kinds and names about twice as fast. That fits the guess there that the shared vCPUs slowed that build, but it isn't confirmed.
- **Memory:** the build's peak rose to 12.7 GB (10.8 GB before) and names' to 12.2 GB (10.7 GB). The junctions' bits are the same 3.8 GB, so the cause isn't known. That leaves 2.3 GB of headroom.
- **The packs:** 39% bigger, mostly relations' own shapes. Buildings grew by 23% too, which hasn't been looked into.
- **Reads in the browser:** "bus routes in kitchener" on the map reads 13.1 MB (10.9 MB on 2026-12-20a). About 7 MB of that is the map scanning the area's tiles for something named "bus routes" after the name index found nothing.

## 2026-12-20a: shapes as mapped, parents and junctions

The same planet GOB as 2026-12-20, built with #646: shapes kept as mapped on a ~1 m grid, each feature's parent relations and each road's junctions (PR 652), and relations without their own shapes in the packs, the browser putting them together from their members (PR 654, with PR 657's fix for members in other tiles). The build step finds the junctions first, in a pass over the whole GOB. names reads the boundaries' shapes from the whole sidecar (fixed since by PR 666).

Compared with 2026-12-20, below.

- **Machine:** the same CPX42 (8 shared vCPUs, AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 270 GB of 301 GB used after the build.
- **Code:** commit `a5760f2`.
- **Input:** the planet GOB of 2026-12-20, 72.8 GB (the same one).
- **Total:** 2 h 53 min to build, then 1 min 24 s of upload after it (the packs' 5 min 28 s ran beside the names step). 2026-12-20: 1 h 28 min.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261220a/

| Step | Time | Peak memory | 2026-12-20 | What it made |
|---|---:|---:|---:|---|
| gob | 1 min 43 s | 0.1 GB | 1 min 35 s, 0.1 GB | the planet GOB, downloaded |
| build | 59 min 29 s | **10.8 GB** | 28 min 36 s, 8.7 GB | the sidecar |
| themed | 17 min 53 s | 5.1 GB | 9 min 7 s, 4.9 GB | packs: 59,183 tiles, 32.8 GB |
| cellparts | 1 min 12 s | 0.5 GB | 38 s, 0.5 GB | the packs' parts, cut at cells |
| kinds | 38 min 25 s | 4.1 GB | 16 min 57 s, 4.2 GB | the by-kind copy: 16.6 GB |
| areacopy | 8 min 56 s | 3.9 GB | 4 min 47 s, 4.2 GB | the named-areas copy: 2.1 GB |
| columns | 54 s | 4.9 GB | 32 s, 4.9 GB | head columns: 117 MB, counts 90 MB |
| crossings | 3 min 18 s | 3.1 GB | 1 min 59 s, 2.8 GB | 37.6M street crossings |
| tilesbin | 2 s | 0.4 GB | 2 s, 0.4 GB | tiles.bin, in pieces |
| kindspieces | 3 s | 0.3 GB | 2 s, 0.3 GB | the by-kind directory, in pieces |
| areas | 4 s | 0.1 GB | 2 s, 0.2 GB | 54 areas for the name index |
| qrank | 5 s | 0.0 GB | 16 s, 0.0 GB | QRank's SQLite copy, downloaded |
| names | 41 min 9 s | 10.7 GB | 23 min 24 s, 9.8 GB | the name index: 26.1 GB |
| upload | 5 min 28 s | | 3 min 56 s | the packs, 51.7 GB, with rclone, beside names |
| upload-names | 1 min 24 s | | 1 min 24 s | the name index, with rclone |

```mermaid
xychart-beta horizontal
  title "Peak memory by step (GB); the line is the machine's 15 GB"
  x-axis [gob, build, themed, cellparts, kinds, areacopy, columns, crossings, tilesbin, kindspieces, areas, qrank, names]
  y-axis "GB" 0 --> 16
  bar [0.1, 10.8, 5.1, 0.5, 4.1, 3.9, 4.9, 3.1, 0.4, 0.3, 0.1, 0.0, 10.7]
  line [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15]
```

### What it made

| | Files | Size | 2026-12-20 |
|---|---:|---:|---:|
| Sidecar | 26,536 | 51.7 GB | 20,112, 38.8 GB |
| … its packs | | 33.0 GB | 25.4 GB |
| … the by-kind copy | | 16.6 GB | 11.6 GB |
| … the named-areas copy | | 2.1 GB | 1.8 GB |
| Name index | 6,771 | 26.1 GB | 6,852, 26.5 GB |

In the packs: roads 10.3 GB, land 9.7 GB (6.0 GB before: it now also holds relations' untagged members, PR 657), buildings 6.6 GB, poi 3.0 GB, routes 0.7 GB, huge shapes 0.7 GB. The name index is much as before; its towns now nearly all have a country (3.39M of 3.39M, 2.24M before) and a region (3.35M, 2.74M before), from the boundaries' shapes in the sidecar.

### Worth watching

- **Speed:** every CPU-bound step took about twice as long: build, themed and kinds' first pass with all 8 cores busy, and names' areas about 1.5×. Code that changed little (themed, names' areas) slowed as much as the rest, and on Canada, in a test container, the build was only 5–7% slower than before #646, so most of it is probably the shared vCPUs (no steal time was reported). Not confirmed.
- **The build's memory:** 10.8 GB, up from 8.7 GB: the junctions' bits (about 1.6 GB held through the build). A first run was killed for lack of memory, but only because an earlier, stopped build was still running beside it (fixed since by PR 660).
- **names' towns pass:** 437 s, from 67 s, reading the whole sidecar for the boundaries' shapes. PR 666 reads them from a small file themed writes.
- **kinds' last phase:** copying the blocks into the pack on one core (fixed since by PR 665).
- **The disk:** 19 GB free of 301 GB after this build. The next one won't fit beside it: delete the old WORK first.
- **Reads in the browser:** queries whose results include relations now read most of their tiles' themes, to put the relations' shapes together from their members. Three of the SQL page's examples go over their 5 MB budget on this build: Waterloo's longest streets (1.1 → 5.1 MB), Waterloo's parks with their stops and routes (2.1 → 6.0 MB) and Kitchener's bus routes in their colours (0.8 → 7.0 MB).

## 2026-12-20: every shape its own, and uploads during the build

The first planet with every shape its own (IDS none, #608, PR 615): buildings, woods and streams keep their own outlines in place of borrowing the basemap's, so there's no `ids` step, and the packs are a quarter bigger. The name index files each crossing under both streets (#575), and its rows carry their OSM ids (#564). It also writes `qrank.bin` (#596), skips border lines for towns' countries (#583), and places ways at their label points (#582). The head columns' counts are exact (#585, `tallies.bin`). The packs upload with rclone while the name index builds (PR 622).

Compared with planet-20261219, which isn't written up here; its record is at https://files.furfle.com/site/goblin-baselines/planet-20261219/.

- **Machine:** the same: 8 cores (AMD EPYC Genoa), 15 GB of memory, no swap. Its disk: 242 GB of 301 GB used after the build.
- **Code:** commit `c87e282`.
- **Input:** the planet GOB of 2026-12-20, 72.8 GB.
- **Total:** 1 h 28 min to build, then 1 min 24 s of upload after it (the packs' 3 min 56 s ran beside the names step). planet-20261219: 1 h 58 min, then 21 min.
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261220/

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
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261218c/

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
- **Its files:** https://files.furfle.com/site/goblin-baselines/planet-20261218b/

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
