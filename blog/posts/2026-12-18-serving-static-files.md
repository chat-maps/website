---
title: "Serving static files"
date: 2026-12-18
description: "How do you serve a bunch of static files?"
---

The core of Furfle Maps is slicing and dicing OpenStreetMap data into a bunch of static files that can be used efficiently by arbitrary client applications.

So, how do you serve those files?

## Cloud providers

The big cloud providers offer bucket storage that excels at serving files, with infinitely scalable storage and bandwidth.

...they can also cost an arm and a leg.

Let’s say we store 100 GB, serve 1,000,000 requests/day and do 50 GB/day of transfer.

Rough monthly cost estimate:

|  | Storage | Requests | Egress | **Total** |
| --- | --- | --- | --- | --- |
| **Cloudflare R2** | $1.67 | $7.20 | $0 | **$8.87** |
| **Amazon S3** | $2.30 | $12.00 | $126.00 | **$140.30** |
| **Google Cloud Storage (GCS)** | $1.90 | $11.98 | $168.00 | **$181.88** |

Well, one of these things isn’t like the other. GCS and S3 are right out.

### Cloudflare R2

R2 is somewhat notorious for having worse latency than S3 or GCS.

Still, the price can’t be beat.

The variable cost that increases with use mainly comes from the number of requests.

You can mitigate the number of requests that reach R2 by enabling Cloudflare’s cache in front of the R2 bucket.

Enabling caching, though, has some surprising behaviour. Requests -- which are already somewhat slow! -- can become much slower, all depending on how your data is structured.

It’s common to store a single file with a pyramid of tiles, as [popularized by Protomaps](https://protomaps.com/blog/pmtiles-v3-layout-compression/). That single file is huge, and browsers access slices of it by making HTTP `Range` requests.

Cloudflare’s cache can cache these kinds of requests. Cache hits will be served with very low latency, but their cache miss behaviour is atrocious. It seems to pull the whole file up to your desired offset into its POP for caching, meaning you pay a latency penalty the further into the file you’re fetching:

![Cold-cache time for a 30 kB range request to R2 behind Cloudflare's cache, by offset into the file: about 0.5 s up to 2 MB, rising to a median of 3.2 s at 85 MB](https://files.furfle.com/site/blog/r2-cache-miss-latency.c99ad2276c.webp "none")

The workaround is to either front R2 with a worker (as [protomaps does](https://docs.protomaps.com/deploy/cloudflare)), or chunk your single-file archive into many files, each no bigger than, say, 2 MB.

## Cheapo VPS

We could also use R2 for storage only and have a low-end VPS mirror it for active serving.

This is attractive because it caps the monthly bill. The failure mode of R2 being abused by crawlers is that my credit card stops working. The failure mode of a VPS being heavily crawled is that the service stops. Probably that’s the right tradeoff.

The OpenFreeMap project’s [self-hosting docs](https://github.com/hyperknot/openfreemap/blob/main/docs/self_hosting.md) mention Contabo’s [storage VPS](https://contabo.com/en/storage-vps/) as a good option here.

For $8/month, you get 300 GB of storage and an unmetered 200 Mbit/sec link.

## Current decision

Right now, I’m just using R2 with a budget alert. If usage patterns cause the R2 expense to increase or be unpredictable, I’ll shift to a VPS mirror.
