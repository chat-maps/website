// SPDX-License-Identifier: AGPL-3.0-only
// The data's licence, as everything made from it says it: OpenStreetMap's data, © OpenStreetMap
// contributors, under the ODbL. A build's index.json and its name index's (`license`), a cut's
// (and its LICENSE.txt, tools/furfle), the furfle CLI's help and its GeoJSON (tools/sql-rs
// cli.rs, printed.rs), as the map's exports (js/shared/osmcredit.js). (tools/sql-rs has this file too.)

/// What the CLI says of it: its help, a cut's end, the prompt's start.
pub const NOTICE: &str = "Data © OpenStreetMap contributors, under the Open Database License (ODbL): https://www.openstreetmap.org/copyright
Sharing a map or other work made from it? Credit OpenStreetMap contributors. Sharing the data, or a database made from it? It must be under the ODbL too.";

/// An index.json's `license`.
pub fn said() -> serde_json::Value {
    serde_json::json!({
        "name": "Open Database License 1.0",
        "id": "ODbL-1.0",
        "url": "https://opendatacommons.org/licenses/odbl/1-0/",
        "attribution": "© OpenStreetMap contributors",
        "attributionUrl": "https://www.openstreetmap.org/copyright",
    })
}

/// A GeoJSON FeatureCollection's `credits` (js/shared/osmcredit.js OSM_CREDIT's).
pub const CREDITS: &str = r#"[{"name":"© OpenStreetMap contributors","licence":"ODbL 1.0","url":"https://www.openstreetmap.org/copyright"}]"#;

/// A cut's LICENSE.txt: of what (a place's name, or a box), when, and of which build.
pub fn text(of: &str, made: &str, build: &str) -> String {
    format!("This folder is a cut of OpenStreetMap data from furfle.com: {of}, made {made}, from {build}.

The data is © OpenStreetMap contributors, and available under the Open Database License
(ODbL) 1.0: https://opendatacommons.org/licenses/odbl/1-0/

If you publicly share something made with it, like a map, a chart or a screenshot, credit
\"© OpenStreetMap contributors\" and link to https://www.openstreetmap.org/copyright.

If you publicly share the data itself, or a database made from it (this folder, query
results, or results combined with your own data), it must be under the ODbL too, with the
same credit.

The OSM Foundation's community guidelines have more details:
https://osmfoundation.org/wiki/Licence/Community_Guidelines
")
}
