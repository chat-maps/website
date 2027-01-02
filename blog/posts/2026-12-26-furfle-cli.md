---
title: "The `furfle` CLI tool"
date: 2026-12-26
description: "Query OSM data using SQL from the command line, with no database server."
---

[Furfle SQL](https://www.furfle.com/sql) can be used in the browser. You may also want to use it from the command line, for example, as part of a script.

_To learn more about the SQL schema and how to query the data, read the [Furfle SQL guide](https://www.furfle.com/sql/help)._

## Install

To install on Linux or Mac:

```bash
curl -fL --create-dirs -o ~/.local/bin/furfle "https://github.com/furflehq/website/releases/download/furfle/furfle-$(uname -s | sed 's/Linux/linux/;s/Darwin/macos/')-$(uname -m | sed s/aarch64/arm64/)"
chmod +x ~/.local/bin/furfle
```

*Note: `~/.local/bin` must be on your `PATH` variable.*

Once installed, you can keep it updated by periodically running `furfle update`.

## `furfle sql`

You can run arbitrary SQL:

```
$ furfle sql "select count(1) from pois where name = 'CN Tower'"
count(1)
────────
       5
1 row · 0.46 s · 0.3 MB (0.3 MB live), 15 req (15 live)
```

Running just `furfle sql` with no query will launch an interactive shell.

The long-lived process of the interactive shell can be a faster experience for iterating than one-off commands, as it is able to re-use the results of certain intermediate computation steps.

### Read budget

The CLI still obeys the [read budget](https://www.furfle.com/sql/help#budget) to prevent accidentally downloading tens of gigabytes of data.

You can increase it, for example with `--budget 100`.

The budget is not used if you are querying a local cut, see below.

### Cache

By default, up to one gigabyte of blocks will be cached locally so future queries don't need to use the live network.

You can adjust this with `--cache NN`, where NN is the size of the cache in megabytes.

### Output formats

`furfle sql` returns the results using a formatter that can be configured via `--format csv` or similar.

The options:

- `csv`
- `tsv`
- `json`
- `geojson`
- `table`
- `extended`

`table` and `extended` are not very machine-readable, but are convenient for humans.

## `furfle cut`

This is a somewhat experimental feature.

You can extract a specific region of the planet by running `furfle cut <region>`:

```
$ furfle cut "region of waterloo"
```

...that cut can then be queried without being online:

```
$ furfle sql --cut region-of-waterloo "select name from pois where tags->>'amenity' = 'cafe' limit 5"
name
─────────────────
Local Renaissance
Second Cup
MeMe's Cafe
Phidellia's
Tim Hortons
5 rows · 0.02 s · 0.2 MB (0 MB live), 13 req (0 live)
```

## License

The data furfle returns is from OpenStreetMap and is copyright OpenStreetMap contributors. It is available under the [Open Database License](https://opendatacommons.org/licenses/odbl/) (ODbL).

- If you publicly share something made with it, like a map, a chart or a screenshot, credit "© OpenStreetMap contributors" and link to https://www.openstreetmap.org/copyright.
- If you publicly share the data itself, or a database made from it (a cut, query results, or results combined with your own data), it must be under the ODbL too, with the same credit.

The OSM Foundation's [community guidelines](https://osmfoundation.org/wiki/Licence/Community_Guidelines) has more details.
