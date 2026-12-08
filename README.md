# Chat Maps

Chat Maps is a thematic map editor built for OSM. It prioritizes simplicity and makes many tradeoffs to achieve that goal.

The principle is that it should be easy to try something out, and easy to undo it if you don't like it. You shouldn't need to master OSM's elaborate tagging rules to get something useful.

Use cases that Chat Maps might be well-suited to:

- getting a quick overview of transit networks in new cities
- exporting GeoJSON of interesting objects for further analysis
- building a personalized map of places to visit, hotels/houses/rentals of interest

Uses cases for which it's a poor fit:

- maps larger than a metro area

You can try it at https://maps.cldellow.com/

Feedback is welcome, either as an issue in this repo or an email to cldellow@gmail.com.

To work on the code, see [DEVELOPING.md](DEVELOPING.md).

## Who wrote this

The guts of Chat Maps are written by Anthropic's Claude. You're welcome to look, but you might be horrified at what you find. This README and text on the website is maintained by a human. Anything else might be a cesspool of LLM-speak.

## License

AGPL-3.0-only (see [LICENSE](LICENSE)). The GOB reader is derived from
GeoDesk's AGPL-3.0 source.

Map data © OpenStreetMap contributors (ODbL). Tag catalog derived from
iD's tagging schema (ISC). The place index in `data/places/` is ODbL, derived
from © OpenStreetMap contributors via Overture Maps Foundation (only fields
Overture attributes to OpenStreetMap), ranked with Wikidata QRank (CC0). Colours are Tailwind CSS's palette
(MIT, © Tailwind Labs Inc.). Transit timetables come from each agency's open
GTFS feed, by way of the Mobility Database (see `data/transit/feeds.json`),
under that agency's open data licence (each built feed file records it).
