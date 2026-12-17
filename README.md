# Chat Maps

Chat Maps is a thematic map editor built for OSM. It prioritizes simplicity and makes many tradeoffs to achieve that goal.

The principle is that it should be easy to try something out, and easy to undo it if you don't like it. You shouldn't need to master OSM's elaborate tagging rules to get something useful.

You can try it at https://www.furfle.com/

Learn more at https://www.furfle.com/about

Feedback is welcome, either as an issue in this repo or an email to cldellow@gmail.com.

To work on the code, see [DEVELOPING.md](DEVELOPING.md).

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
