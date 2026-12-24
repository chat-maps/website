# What is Chat Maps

Chat Maps is a thematic map editor built for OSM. It prioritizes simplicity and makes many tradeoffs to achieve that goal.

The goal is ease of experimentation - quick to try something and easy to undo it if you don't like it. You shouldn't need to master OSM's elaborate tagging rules to get something useful.

You can try it at https://www.furfle.com/

Learn more at https://www.furfle.com/about

Feedback is welcome, either as an issue in this repo or an email to cldellow@gmail.com.

# I don't believe you

Fair, it's *actually* a science experiment: what can you build without resorting to modern contrivances like, y'know, web servers.

Chat Maps relies entirely on precomputed static files served on R2. The goal is to still enable some degree of exploratory analysis -- the sorts of queries you can do aren't known a priori.

Sometimes this results in a brutal amount of data being transferred.

Things I'm curious to build, to prove out the feasibility of the static file approach:

- city/province/country/continent boundaries API: see [data-places](https://www.github.com/chat-maps/data-places/) and its [demo page](https://chat-maps.github.io/data-places/demo/)
- place autosuggest/geocoder: see [data-geocoder](https://github.com/chat-maps/data-geocoder/) and its [demo page](https://chat-maps.github.io/data-geocoder/demo/)
  - cities, provinces, countries
  - pois like "Matter of Taste"
  - street addresses like “327 Northlake”
  - intersections like “king and university”
- `SELECT * FROM pois WHERE ...`: see https://www.furfle.com/sql
  - still to do: exposing this as a JS API/CLI tool
- JavaScript API for querying OSM and doing spatial operations
  - I explored this a bit, but nailing down the API is quite subjective. A thin wrapper around the SQL lib may be a better approach.
- router for walking/biking/driving
  - In theory, anything a router can do can be done from the underlying static files. The open question is can you get much faster routing with a precomputed static file without giving up too much flexibility about being able to consult tags to make routing decisions.

`website` is sort of the wild west. I'll mess around and prototype stuff. If something seems promising, it'll get extracted to a reusable library, as [data-places](https://github.com/chat-maps/data-places) did. In a perfect pure world, I'd implement Chat Maps in terms of entirely extracted, stable things. We'll see.

# Building the planet sidecar, name indexes

```
curl -fsSL https://raw.githubusercontent.com/chat-maps/website/main/tools/goblin/vm-setup.sh | sudo bash  # fresh Ubuntu VM: tools, repo, goblin-rs
aws configure  # R2 keys
. ~/.profile && cd ~/website && tmux new -s goblin
tools/goblin/pipeline.sh planet  # download, build, upload; NO_UPLOAD=1 to only build
```

When done, point the website at the new packs, or ask Claude to do so.

## Who wrote this

The guts of Chat Maps are written by Anthropic's Claude. You're welcome to look, but you might be horrified at what you find. This README and text on the website is maintained by a human. Anything else might be a cesspool of LLM-speak.

## License

AGPL-3.0-only (see [LICENSE](LICENSE)). The GOB reader is derived from
GeoDesk's AGPL-3.0 source.

Map data © OpenStreetMap contributors (ODbL). Tag catalog derived from
iD's tagging schema (ISC). The place index (in the R2 bucket, named by `site/places/latest.json`) is ODbL, derived
from © OpenStreetMap contributors, ranked with Wikidata QRank (CC0). Colours are Tailwind CSS's palette
(MIT, © Tailwind Labs Inc.). Transit timetables come from each agency's open
GTFS feed, by way of the Mobility Database (see [chat-maps/data-transit](https://github.com/chat-maps/data-transit)),
under that agency's open data licence (each built feed file records it).
