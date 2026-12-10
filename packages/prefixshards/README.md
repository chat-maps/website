# prefixshards

Search-as-you-type over hundreds of thousands of names, from one static file
on any host that serves HTTP range requests (S3, R2, GCS, most CDNs). No
server code, no index service.

The file is rows sorted by key, cut into shards of at most 32 KB compressed:
a prefix with too many rows is split by its next character until each piece
fits. A table of contents at the start lists the shards. Opening the file
reads it (the first 64 KB); after that, every search is at most one request:

- a prefix whose rows would take more than 64 KB (in the place index that's
  "s", "sa", "san", "munic"…) reads its **summary** instead: its best 1,000
  rows, about 30 KB. The answer is marked incomplete.
- any other prefix reads every row under it, from the shards next to each
  other in the file: one request, at most 64 KB. The answer is complete, so the
  caller can rank it however it likes (by distance, say).

Rows whose key the query runs past ("jasper alberta" finds "Jasper") sit next
to the table of contents and arrive with it: they're the rows whose key is
exactly a prefix that was split, a few hundred at most. (If there are more
than fit in `exactBytes`, 16 KB compressed, they get shards of their own,
read alongside the search's request.)

For 720,000 place names the file is 31 MB: 10,900 shards, 47 KB of contents
and exact rows, and 189 summaries (a chain of prefixes with the same best rows, like
"munic", "munici", "municip", shares one).

## Use

Build the file in Node:

```js
import { writeFileSync } from "node:fs";
import { build } from "prefixshards/build";

const bytes = build([
  { key: "Kitchener", score: 160, data: "Kitchener\tOntario, Canada" },
  { key: "Waterloo", score: 150, data: "Waterloo\tOntario, Canada" },
  // ...
]);
writeFileSync("places-v1.bin", bytes);
```

Read it in a browser (or Node 18+):

```js
import { open } from "prefixshards";

const index = await open("https://example.com/places-v1.bin");
const { records, complete } = await index.lookup("kitch");
records[0].text; // "Kitchener\tOntario, Canada"
```

Keys are compared normalized: decomposed, lowercased, accents and anything
but letters and digits dropped ("St. Albert" → "stalbert"). A row whose key
has no letters or digits left would match every query, so it's left out
(`index.info.dropped` counts them). `score` is a
non-negative integer, higher first. `data` is text without line breaks.

Options to `build`: `shardBytes` (32768), `summaryBytes` (65536), `k`
(1000), `exactBytes` (16384), `meta` (JSON returned as `index.meta`), and `keyOf`: where a row's
key can be worked out from its data, a function that does it, so the file
needn't store it (for the place index, 4 MB of 35). Pass the same `keyOf` to
`open`.

Give each build its own URL: shards from two builds don't fit together.
