---
title: "Building serverless autosuggest"
date: 2026-12-08T12:00
description: "How to build an autosuggest service without the service part."
---

Place names are, unsurprisingly, very important to a map.

`bike lanes in victoria` needs us to figure out where `Victoria` is, potentially disambiguating it via implicit hints (the user's IP, the current map viewport).

Similarly, the autosuggest needs to convert `sa`, `san`, `san f` into a series of meaningful suggestions, refining with each keystroke.

OSM provides a source of place names in its administrative boundaries. The problem is how to package them up for consumption by the client.

One of the goals with Furfle Maps is to not have a server component. Servers cost money, need maintenance, fall over under load, etc, etc.

How can we drive autosuggest without a server?

## Version 1: a big bucket of TSVs

The first cut was a collection of TSVs. Conceptually, it was 676 files:

- aa.tsv
- ab.tsv
- ...
- zy.tsv
- zz.tsv

In practice, there weren't *really* 676 files. No place names start with `Zx`, for example!

In fact, it only required 2,380 files.

Wait, what?

Yeah, languages that don't normalize to Latin characters exist, and they occupied another ~1,700 buckets.

Altogether, it was about 16 MB of compressed TSV files. A sample row looked like:

```
r2062153	Kitchener	8	Ontario, Canada	-80.573,43.354,-80.378,43.507	16	10
```

It says that my hometown:

- is [relation 2062153 in OSM](https://www.openstreetmap.org/relation/2062153)
- is named Kitchener
- is a `place=city` (8)
- is in Ontario, Canada
- is in a bounding box that encapsulates the extent of its administrative boundary
- has a normalized popularity score of 16 (from a raw [qrank](https://qrank.toolforge.org/) of 220,471)
- has a normalized population score of 10 (from an actual population of 256,855)

This turns out to be pretty powerful! Plop these files in an R2 bucket, and clients can now do autosuggest themselves by making a single request for `ki.tsv` and then filtering within it.

Want to customize the ranking based on where the user is? Knock yourself out, you have a bbox and a computer can just brute force compute the distance between the user's location and every entry in the shard.

There are some downsides to this simplicity, though. Shards can be quite lopsided:

- `ki` is a modestly sized prefix, with 2,539 entries and 72 KB gzipped (197 KB raw)
- `sa` is the biggest prefix -- Christendom's `San`, `Santa`, `São`, and `Saint` city names result in 21,208 entries and a whopping 578 KB gzipped size (1.7 MB raw)

## Version 2: a single TSV (ish)

Honestly, the TSV bucket version worked OK! Wrangling thousands of TSVs was a bit of a chore, though.

Three slight tweaks:

- shove 'em all in one file, fetched with [HTTP range requests](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Range_requests)
- split the sorted rows into ~64 KB chunks, and put a table of contents at the front saying which chunk each key starts in
  - prefixes too big to read in one go (like `sa`) get a pre-computed summary of their top 1,000 rows and a flag to the client that it's not complete
- encode the rows slightly more cleverly to save a bit more space

Perfect. Typing `san` now costs one 32 KB read instead of 578 KB. (Plus a one-time 16 KB read of the table of contents, which is reused across queries.)

Is that still an absurd amount of data relative to what a purpose-built API would need? Yes. Do I care? No.
