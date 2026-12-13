---
title: "Speeding up osmium"
date: 2026-12-12
description: "Can the osmium CLI tool be faster?"
---

*tl;dr: I publish a patched osmium tool for x86 and ARM that speeds up `tags-filter` and `export` operations by ~4x. You can download the patched version as a [GitHub release here](https://github.com/cldellow/osmium-tool/releases). Separately, I asked Claude to do a greenfield implementation of `tags-filter` ; [its version](https://github.com/cldellow/tag-filter) was ~10x faster than stock osmium.*

`osmium-tool` is a venerable part of the OpenStreetMap ecosystem.  I believe its roots date back to 2010. It's a tremendous contribution by Jochen Topf to anyone who uses OSM data.

It is *the* de facto standard for transforming and extracting data from OSM archives, be they PBFs or XML dumps.

...it's also a little slower than it needs to be.

Happily, it's also open source, so it's easy to ask Claude to spend an hour or two looking for opportunities in it.

For my purposes, I care about two of its operations:

- `tags-filter`, to strip a planet PBF (~90GB) down to just the bits I care about (~3GB)
- `export`, to export tags and geometries for boundaries

## Changes

### Defaults

`osmium` defaults to reserving two threads for work other than decoding. You can override this via `OSMIUM_POOL_THREADS`, but in practice, my workload is always best served by using all the CPUs, so I just changed the default.

On a 4-core system, moving from 2 threads to 4 threads didn't double throughput, which suggests some other bottlenecks may exist.

### `Sort.Type_then_ID`

osmium builds geometries by reading ways and relations. In order to get to those groups, it must first painstakingly wade through many blocks that contain only nodes, decompressing them just to throw them away.

However, many PBFs people use for analysis have the `Sort.Type_then_ID` flag set. This means the PBF guarantees a certain layout: nodes, then ways, then relations, and within each of those groups, objects are sorted by their IDs.

You can exploit this to avoid I/O and zlib decompression costs. Instead of doing a linear scan through all OSMData blocks, you can do a binary search straight to the things you care about.

This is particularly important for planet-scale PBFs, since they rarely fit inside of RAM, so your buffer cache can't even help you with the I/O cost.

`tilemaker` [adopted this trick in 2023](https://github.com/systemed/tilemaker/pull/590). I asked Claude to extend it to osmium, too.

### `libdeflate`

`libdeflate` has a faster path than `zlib` for uncompressing a block when its size is known. Adding support for it is straightforward.

### Untagged nodes

If you know that certain objects are not needed (e.g., because of a filter expression), you can just not decode them.

### Export: faster coordinate serialization

Much of OSM manipulation is to do with coordinates. Optimizing the serialization of floats is a surprisingly active area of research.

Swap out the slower, old-school `snprintf` formatter for one that is faster.

### Export: faster JSON serialization

The code previously built up a JSON OM in memory, and then serialized it. Going straight to serializing provides a noticeable improvement.

### Export: move work off the main thread

Some work is expensive -- assembling geometries, serializing JSON. It was previously done on the main thread; farming it out to the threadpool removes that as a bottleneck.

## The result

`osmium tags-filter` on a planet PBF, 4 cores, 16 GB RAM:

- stock osmium: 35m28s
- fork osmium: 8m36s **(-76%, ~4x throughput)**

Hmm.

That's a big improvement, in my view.

Some of the patches are quite aggressive. Some of them are low-hanging fruit: small and conservative, yet yielding big gains. However, the author of osmium is [quite clear](https://github.com/osmcode/osmium-tool/issues/322#issuecomment-7237866619) about the fact that he [does not wish to review AI-generated patches](https://github.com/osmcode/osmium-tool/pull/321#issuecomment-7040396802), so I don't intend to submit these as upstream patches.

And to be explicit: that's his right. I'm grateful he's licensed osmium in a way that allows LLMs to improve upon his work, whether he incorporates their changes or not.

On the other hand, if there's no hope of upstreaming improvements, perhaps we should consider doing a greenfield implementation? Perhaps, for example, osmium has certain architectural assumptions baked into it that put an artificial ceiling on what can be achieved.

On a planet PBF, 4 cores, 16 GB RAM:

- stock osmium: 35m28s
- greenfield implementation: 3m23s (**-90%, ~10x throughput**)

Hmm.

The greenfield implementation is [here](https://github.com/cldellow/tag-filter). Granted: it is not as general as osmium. On the other hand, with the advent of LLMs, it's perhaps an open question how valuable general tooling is versus specific tooling, at least for sufficiently mainstream use cases.

There's an interesting discussion here. I know maintainers get a lot of slop thrown at them, which can burn them out on LLM contributions. I also know some people have principled objections to LLMs for various reasons.

On the other hand, I can also count to 10x...

It'll be interesting to see if/how hobbyist open-source ecosystems fracture along LLM usage lines.

## The actual commands

### Osmium

The filter:

```
./osmium tags-filter -v planet-XXXXXX.osm.pbf \
  nwr/boundary=administrative,national_park,protected_area,place \
  nwr/place \
  wr/leisure=park,nature_reserve \
  wr/landuse=winter_sports \
  wr/tourism=camp_site \
  wr/amenity=university \
  -o areas.osm.pbf 
```

The export:

```
./osmium export -O -c config.json --geometry-types=point,polygon -f geojsonseq -x print_record_separator=false areas.osm.pbf -o areas.geojsonseq
```

...where `config.json` is:

```
{
  "attributes":{"type":true,"id":true},
  "include_tags":["name","name:en","admin_level","boundary","place","population","wikidata"]
}
```

### Greenfield

```
./tag-filter -v planet-XXXXXX.osm.pbf nwr/boundary=administrative,national_park,protected_area,place nwr/place wr/leisure=park,nature_reserve wr/landuse=winter_sports wr/tourism=camp_site wr/amenity=university -o areas-tf.osm.pbf
```
