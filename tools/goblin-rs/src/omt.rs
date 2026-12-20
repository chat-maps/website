// SPDX-License-Identifier: AGPL-3.0-only
// The OpenMapTiles rules that decide which OSM features reach OpenFreeMap's z14
// tiles and whether they keep their id there: Planetiler bf79fa5b with
// planetiler-openmaptiles 92c0cf9 (OpenMapTiles 3.16.0), run with
// --languages=default,tok --transliterate=false. omt_tables.json is the
// MAPPING expressions of that profile's Tables.java; omt_langs.json the name:*
// keys it keeps. Each feature gives Emits: a layer, where in the geometry, a
// buffer, and the attributes features merge by in a tile (none: never merged).

use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

pub type Tags<'a> = &'a [(crate::tile::Str, crate::tile::Str)];

pub fn get<'a>(t: Tags<'a>, k: &str) -> Option<&'a str> {
    t.iter().find(|(key, _)| &**key == k).map(|(_, v)| &**v)
}
/// Python's truthiness of a tag: present and not empty.
fn nz<'a>(t: Tags<'a>, k: &str) -> Option<&'a str> {
    get(t, k).filter(|v| !v.is_empty())
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum GType {
    Point,
    Line,
    Polygon,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub enum Layer {
    Transportation,
    TransportationName,
    Building,
    Landuse,
    Boundary,
    Housenumber,
    Poi,
    Landcover,
    Water,
    WaterName,
    Waterway,
    Aeroway,
    AerodromeLabel,
    Park,
    MountainPeak,
    Place,
}

pub const LAYERS: [&str; 16] = [
    "transportation", "transportation_name", "building", "landuse", "boundary", "housenumber", "poi", "landcover", "water", "water_name",
    "waterway", "aeroway", "aerodrome_label", "park", "mountain_peak", "place",
];

impl Layer {
    pub fn name(self) -> &'static str {
        LAYERS[self as usize]
    }
    pub fn from_index(i: u8) -> Layer {
        use Layer::*;
        [Transportation, TransportationName, Building, Landuse, Boundary, Housenumber, Poi, Landcover, Water, WaterName, Waterway, Aeroway, AerodromeLabel, Park, MountainPeak, Place][i as usize]
    }
}

/// Where in the feature's geometry the tile feature is.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum At {
    Geom,
    PointOnSurface,
    /// The centroid of a convex polygon, else a point on the surface.
    CentroidIfConvex,
    Centroid,
}

/// A building's merge attributes; hide_3d may only be known once parts are.
#[derive(Clone, Debug)]
pub struct Bld {
    pub attrs: String,
    pub outline: bool,
    pub is_part: bool,
}

#[derive(Clone, Debug)]
pub struct Hn {
    pub display: String,
    pub partition: String,
    pub has_name: bool,
}

#[derive(Clone, Debug)]
pub struct Emit {
    pub layer: Layer,
    pub at: At,
    /// Planetiler's buffer, in pixels of a 256-pixel tile.
    pub buf: f64,
    /// Merge attributes: None, never merged; several, it could be any one.
    pub keys: Option<Vec<String>>,
    pub bld: Option<Bld>,
    pub hn: Option<Hn>,
}

fn emit(layer: Layer, at: At, buf: f64, keys: Option<Vec<String>>) -> Emit {
    Emit { layer, at, buf, keys, bld: None, hn: None }
}

// ---- mapping expressions (Tables.java MAPPING) ----

enum Expr {
    And(Vec<Expr>),
    Or(Vec<Expr>),
    Not(Box<Expr>),
    Type(GType),
    Field(usize),
    False,
    /// Key, values, whether "" (missing) matches, and %substring% patterns.
    Any(usize, rustc_hash::FxHashSet<String>, bool, Vec<String>),
}

/// The keys the expressions name: an expression's key is its place here (key_at).
const MAX_KEYS: usize = 64;
fn key_at(keys: &mut Vec<String>, k: String) -> usize {
    keys.iter().position(|x| *x == k).unwrap_or_else(|| {
        keys.push(k);
        assert!(keys.len() <= MAX_KEYS, "omt_tables.json: more than {MAX_KEYS} keys");
        keys.len() - 1
    })
}

fn parse_expr(v: &serde_json::Value, keys: &mut Vec<String>) -> Expr {
    let a = v.as_array().expect("an expression");
    let op = a[0].as_str().unwrap();
    let s = |i: usize| a[i].as_str().unwrap().to_string();
    match op {
        "and" => Expr::And(a[1..].iter().map(|x| parse_expr(x, keys)).collect()),
        "or" => Expr::Or(a[1..].iter().map(|x| parse_expr(x, keys)).collect()),
        "not" => Expr::Not(Box::new(parse_expr(&a[1], keys))),
        "type" => Expr::Type(match a[1].as_str().unwrap() {
            "point" => GType::Point,
            "linestring" => GType::Line,
            _ => GType::Polygon,
        }),
        "field" => Expr::Field(key_at(keys, s(1))),
        "false" => Expr::False,
        "any" => {
            let vals: Vec<String> = a[2].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
            let pats = vals.iter().filter(|w| w.len() >= 2 && w.starts_with('%') && w.ends_with('%')).map(|w| w[1..w.len() - 1].to_string()).collect();
            let empty = vals.iter().any(|w| w.is_empty());
            Expr::Any(key_at(keys, s(1)), vals.into_iter().collect(), empty, pats)
        }
        _ => panic!("omt_tables.json: unknown op {op}"),
    }
}

/// t: each key's value (get's: its first tag's), by its place in Tables' keys.
fn eval(e: &Expr, t: &[Option<&str>; MAX_KEYS], g: GType) -> bool {
    match e {
        Expr::And(xs) => xs.iter().all(|x| eval(x, t, g)),
        Expr::Or(xs) => xs.iter().any(|x| eval(x, t, g)),
        Expr::Not(x) => !eval(x, t, g),
        Expr::Type(want) => *want == g,
        Expr::Field(k) => t[*k].is_some_and(|v| !v.is_empty()),
        Expr::False => false,
        Expr::Any(k, vals, empty, pats) => match t[*k] {
            None | Some("") if *empty => true,
            None => false,
            Some(v) => vals.contains(v) || pats.iter().any(|p| v.contains(p.as_str())),
        },
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Table {
    WaterPolygon,
    WaterwayLinestring,
    LandcoverPolygon,
    LandusePolygon,
    PeakPoint,
    MountainLinestring,
    ParkPolygon,
    BoundaryPolygon,
    AerowayPolygon,
    AerowayLinestring,
    AerowayPoint,
    HighwayLinestring,
    RailwayLinestring,
    AerialwayLinestring,
    ShipwayLinestring,
    HighwayPolygon,
    HighwayPoint,
    BuildingPolygon,
    MarinePoint,
    ContinentPoint,
    CountryPoint,
    IslandPolygon,
    IslandPoint,
    StatePoint,
    CityPoint,
    HousenumberPoint,
    PoiPoint,
    PoiPolygon,
    AerodromeLabelPoint,
}

fn table_of(name: &str) -> Option<Table> {
    use Table::*;
    Some(match name {
        "OsmWaterPolygon" => WaterPolygon,
        "OsmWaterwayLinestring" => WaterwayLinestring,
        "OsmLandcoverPolygon" => LandcoverPolygon,
        "OsmLandusePolygon" => LandusePolygon,
        "OsmPeakPoint" => PeakPoint,
        "OsmMountainLinestring" => MountainLinestring,
        "OsmParkPolygon" => ParkPolygon,
        "OsmBoundaryPolygon" => BoundaryPolygon,
        "OsmAerowayPolygon" => AerowayPolygon,
        "OsmAerowayLinestring" => AerowayLinestring,
        "OsmAerowayPoint" => AerowayPoint,
        "OsmHighwayLinestring" => HighwayLinestring,
        "OsmRailwayLinestring" => RailwayLinestring,
        "OsmAerialwayLinestring" => AerialwayLinestring,
        "OsmShipwayLinestring" => ShipwayLinestring,
        "OsmHighwayPolygon" => HighwayPolygon,
        "OsmHighwayPoint" => HighwayPoint,
        "OsmBuildingPolygon" => BuildingPolygon,
        "OsmMarinePoint" => MarinePoint,
        "OsmContinentPoint" => ContinentPoint,
        "OsmCountryPoint" => CountryPoint,
        "OsmIslandPolygon" => IslandPolygon,
        "OsmIslandPoint" => IslandPoint,
        "OsmStatePoint" => StatePoint,
        "OsmCityPoint" => CityPoint,
        "OsmHousenumberPoint" => HousenumberPoint,
        "OsmPoiPoint" => PoiPoint,
        "OsmPoiPolygon" => PoiPolygon,
        "OsmAerodromeLabelPoint" => AerodromeLabelPoint,
        _ => return None,
    })
}

struct Tables {
    by_type: [Vec<(Table, Expr)>; 3],
    /// The keys the expressions name, and their places.
    keys: rustc_hash::FxHashMap<String, usize>,
    langs: HashSet<String>,
}

fn tables() -> &'static Tables {
    static T: OnceLock<Tables> = OnceLock::new();
    T.get_or_init(|| {
        let m: serde_json::Value = serde_json::from_str(include_str!("omt_tables.json")).unwrap();
        let mut by_type: [Vec<(Table, Expr)>; 3] = [Vec::new(), Vec::new(), Vec::new()];
        let mut keys = Vec::new();
        for (name, e) in m.as_object().unwrap() {
            let tb = table_of(name).unwrap_or_else(|| panic!("omt_tables.json: unknown table {name}"));
            // (A table is tried for each geometry type its expression names.)
            let text = e.to_string();
            for (n, g) in ["\"point\"", "\"linestring\"", "\"polygon\""].iter().enumerate() {
                if text.contains(g) {
                    by_type[n].push((tb, parse_expr(e, &mut keys)));
                }
            }
        }
        let langs: Vec<String> = serde_json::from_str(include_str!("omt_langs.json")).unwrap();
        let keys = keys.into_iter().enumerate().map(|(i, k)| (k, i)).collect();
        Tables { by_type, keys, langs: langs.into_iter().collect() }
    })
}

/// The tables a feature with these tags, as this geometry type, is in.
pub fn tables_for(t: Tags, g: GType) -> Vec<Table> {
    let n = match g {
        GType::Point => 0,
        GType::Line => 1,
        GType::Polygon => 2,
    };
    let tb = tables();
    let mut vals: [Option<&str>; MAX_KEYS] = [None; MAX_KEYS];
    for (k, v) in t {
        if let Some(&i) = tb.keys.get(&**k) {
            vals[i].get_or_insert(&**v);
        }
    }
    tb.by_type[n].iter().filter(|(_, e)| eval(e, &vals, g)).map(|(tb, _)| *tb).collect()
}

// ---- Planetiler's parsing ----

fn pbool(v: Option<&str>) -> bool {
    !matches!(v, None | Some("") | Some("0") | Some("false") | Some("no"))
}
fn direction(v: Option<&str>) -> i64 {
    match v {
        Some("1") | Some("yes") | Some("true") => 1,
        Some("-1") => -1,
        _ => 0,
    }
}
fn leading_int() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^\s*(-?\d+)").unwrap())
}
fn plong_or_none(v: Option<&str>) -> Option<i64> {
    let v = v?;
    if let Ok(n) = v.trim().parse::<i64>() {
        return Some(n);
    }
    leading_int().captures(v).and_then(|c| c[1].parse().ok())
}
fn plong(v: Option<&str>) -> i64 {
    plong_or_none(v).unwrap_or(0)
}
fn pdouble(v: Option<&str>) -> Option<f64> {
    v?.trim().parse::<f64>().ok()
}
fn dist_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        Regex::new(r#"(?i)(?P<value>-?[\d.]+)\s*((?P<mi>mi)|(?P<m>m|$)|(?P<km>km|kilom)|(?P<ft>ft|')|(?P<in>in|")|(?P<nmi>nmi|international nautical mile|nautical))"#).unwrap()
    })
}
/// A length in meters (Parse.meters).
pub fn meters(v: Option<&str>) -> Option<f64> {
    let v = v?;
    if let Some(c) = dist_re().captures(v) {
        let mut val: f64 = c["value"].parse().ok()?;
        if c.name("km").is_some() {
            val *= 1000.0;
        } else if c.name("mi").is_some() {
            val *= 1609.344;
        } else if c.name("ft").is_some() {
            val *= 0.3048;
        } else if c.name("in").is_some() {
            val *= 0.0254;
        } else if c.name("nmi").is_some() {
            val *= 1852.0;
        }
        return Some(val);
    }
    v.trim().parse().ok()
}
fn brunnel(b: bool, t: bool, f: bool) -> Option<&'static str> {
    if b {
        Some("bridge")
    } else if t {
        Some("tunnel")
    } else if f {
        Some("ford")
    } else {
        None
    }
}
fn null_if(v: i64, x: i64) -> Option<i64> {
    if v == x { None } else { Some(v) }
}

/// Merge attributes, as a sorted "key=value" list without the missing ones.
#[derive(Default)]
struct Attrs(Vec<(String, String)>);
impl Attrs {
    fn s(&mut self, k: &str, v: Option<&str>) -> &mut Self {
        if let Some(v) = v {
            self.0.retain(|(kk, _)| kk != k);
            self.0.push((k.to_string(), format!("s{v}")));
        }
        self
    }
    fn i(&mut self, k: &str, v: Option<i64>) -> &mut Self {
        if let Some(v) = v {
            self.0.retain(|(kk, _)| kk != k);
            self.0.push((k.to_string(), format!("i{v}")));
        }
        self
    }
    fn key(mut self) -> String {
        self.0.sort();
        let mut out = String::new();
        for (k, v) in &self.0 {
            out.push_str(k);
            out.push('=');
            out.push_str(v);
            out.push('\u{1f}');
        }
        out
    }
}

// ---- names (LanguageUtils / Translations, without transliteration) ----

/// Is c a letter whose Unicode name starts with LATIN (approximated by block)?
fn is_latin_letter(c: char) -> bool {
    let u = c as u32;
    c.is_ascii_alphabetic()
        || (0xC0..=0x24F).contains(&u) && u != 0xD7 && u != 0xF7
        || (0x250..=0x2AF).contains(&u)
        || (0x1D00..=0x1D2B).contains(&u)
        || (0x1E00..=0x1EFF).contains(&u)
        || (0x2C60..=0x2C7F).contains(&u)
        || (0xA722..=0xA787).contains(&u)
        || (0xA78B..=0xA7FF).contains(&u)
        || (0xAB30..=0xAB5A).contains(&u)
        || (0xFB00..=0xFB06).contains(&u)
        || (0xFF21..=0xFF3A).contains(&u)
        || (0xFF41..=0xFF5A).contains(&u)
}

fn only_latin(s: Option<&str>) -> bool {
    match s {
        None => false,
        Some(s) => s.chars().all(|c| !c.is_alphabetic() || is_latin_letter(c)),
    }
}

fn valid_name() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^name:[a-z]{2,3}(-[A-Z][a-z]{3})?([-_](x-)?[a-z]{2,})?(-([A-Z]{2}|\d{3}))?$").unwrap())
}

fn names(t: Tags, a: &mut Attrs) {
    let name = nz(t, "name");
    let int_name = nz(t, "int_name");
    let en = nz(t, "name:en");
    let de = nz(t, "name:de");
    let is_latin = only_latin(name);
    let latin = if is_latin {
        name
    } else {
        let rest = t.iter().filter(|(k, _)| &**k != "name:en" && &**k != "name:de" && valid_name().is_match(k)).map(|(_, v)| Some(&**v));
        [en, int_name, de].into_iter().chain(rest).flatten().find(|c| !c.is_empty() && only_latin(Some(c)))
    };
    let mut nonlatin: Option<String> = None;
    if !is_latin {
        if let Some(n) = name {
            let s: String = n.chars().filter(|c| !is_latin_letter(*c)).collect();
            let s = s.trim();
            if !s.is_empty() {
                nonlatin = Some(s.to_string());
            }
        }
    }
    if Some(nonlatin.as_deref().unwrap_or("")) == latin {
        nonlatin = None;
    }
    a.s("name", name);
    a.s("name_en", en.or(name));
    a.s("name_de", de.or(name).or(en));
    a.s("name:latin", latin);
    a.s("name:nonlatin", nonlatin.as_deref());
    a.s("name_int", int_name.or(en).or(latin).or(name));
    let langs = &tables().langs;
    for (k, v) in t.iter() {
        if langs.contains(&**k) && !v.is_empty() && !a.0.iter().any(|(kk, _)| kk == &**k) {
            a.s(k, Some(v));
        }
    }
}

// ---- relations a way is in ----

/// A route=road or route=hiking relation, as the transportation layers read it.
#[derive(Clone, Debug, PartialEq)]
pub struct Route {
    pub ref_: String,
    pub network: Option<String>,
    pub name: Option<String>,
    pub colour: Option<String>,
    pub nt: Option<&'static str>,
    pub rank: u8,
    pub id: u64,
}

/// An admin boundary relation (level 2 to 10).
#[derive(Clone, Debug)]
pub struct Bound {
    pub level: i64,
    pub disputed: bool,
    pub name: Option<String>,
    pub claimed_by: Option<String>,
    pub id: u64,
}

const NET_ORDER: [&str; 14] = [
    "us-interstate", "us-highway", "us-state", "ca-transcanada", "ca-provincial-arterial", "ca-provincial", "gb-motorway", "gb-trunk", "gb-primary",
    "ie-motorway", "ie-national", "ie-regional", "e-road", "a-road",
];

fn network_type(network: Option<&str>, r: Option<&str>) -> Option<&'static str> {
    let n = network?;
    let len = n.chars().count();
    if n == "US:I" {
        return Some("us-interstate");
    }
    if n == "US:US" {
        return Some("us-highway");
    }
    if len == 5 && n.starts_with("US:") {
        return Some("us-state");
    }
    if n.starts_with("CA:transcanada") {
        return Some("ca-transcanada");
    }
    if n == "CA:QC:A" {
        return Some("ca-provincial-arterial");
    }
    if n == "CA:ON:primary" {
        if r.is_some_and(|r| r.chars().count() == 3 && r.starts_with('4')) || r == Some("QEW") {
            return Some("ca-provincial-arterial");
        }
        return Some("ca-provincial");
    }
    if n == "CA:MB:PTH" && r == Some("75") {
        return Some("ca-provincial-arterial");
    }
    if n == "CA:AB:primary" && matches!(r, Some("2") | Some("3") | Some("4")) {
        return Some("ca-provincial-arterial");
    }
    if n == "CA:BC" && matches!(r, Some("3") | Some("5") | Some("99")) {
        return Some("ca-provincial-arterial");
    }
    if (len == 5 && n.starts_with("CA:")) || (len >= 6 && n.starts_with("CA:") && n.chars().nth(5) == Some(':')) {
        return Some("ca-provincial");
    }
    None
}

pub fn is_disputed(t: Tags) -> bool {
    pbool(get(t, "disputed")) || pbool(get(t, "dispute")) || get(t, "border_status") == Some("dispute") || get(t, "disputed_by").is_some() || get(t, "claimed_by").is_some()
}

/// A relation's route, if it's one the transportation layers use.
pub fn route_of(t: Tags, id: u64) -> Option<Route> {
    if !matches!(get(t, "route"), Some("road") | Some("hiking")) {
        return None;
    }
    let network = get(t, "network");
    let r = get(t, "ref");
    let rank = match network {
        Some("iwn") | Some("nwn") | Some("rwn") => 1,
        Some("lwn") => 2,
        _ if get(t, "osmc:symbol").is_some() || get(t, "colour").is_some() => 2,
        _ => 3,
    };
    if network.is_none() && rank >= 3 {
        return None;
    }
    Some(Route {
        ref_: r.unwrap_or("").to_string(),
        network: network.map(String::from),
        name: nz(t, "name").map(String::from),
        colour: nz(t, "colour").or(nz(t, "ref:colour")).map(String::from),
        nt: network_type(network, r),
        rank,
        id,
    })
}

/// Python's round(): halves to even.
fn round_half_even(v: f64) -> f64 {
    let r = v.round();
    if (v - v.trunc()).abs() == 0.5 && r % 2.0 != 0.0 { r - v.signum() } else { r }
}

pub fn bound_of(t: Tags, id: u64) -> Option<Bound> {
    if get(t, "type") != Some("boundary") || get(t, "boundary") != Some("administrative") {
        return None;
    }
    let level = round_half_even(get(t, "admin_level")?.trim().parse::<f64>().ok()?);
    if !(2.0..=10.0).contains(&level) {
        return None;
    }
    let disputed = is_disputed(t);
    Some(Bound {
        level: level as i64,
        disputed,
        name: get(t, "name").map(String::from),
        claimed_by: if disputed { get(t, "claimed_by").map(String::from) } else { None },
        id,
    })
}

/// Routes in the order the profile ranks them (ties: by relation id, a PBF's order).
pub fn sort_routes(rs: &mut Vec<Route>) {
    rs.sort_by_key(|r| r.id);
    rs.dedup();
    rs.sort_by(|a, b| {
        let ka = (a.nt.and_then(|n| NET_ORDER.iter().position(|x| *x == n)).unwrap_or(1 << 30), a.network.as_deref().unwrap_or(""), a.ref_.chars().count(), &a.ref_);
        let kb = (b.nt.and_then(|n| NET_ORDER.iter().position(|x| *x == n)).unwrap_or(1 << 30), b.network.as_deref().unwrap_or(""), b.ref_.chars().count(), &b.ref_);
        ka.cmp(&kb)
    });
}

// ---- transportation ----

pub fn highway_class_value(h: &str) -> u8 {
    match h {
        "motorway" => 6,
        "trunk" => 5,
        "primary" => 4,
        "secondary" => 3,
        "tertiary" => 2,
        "unclassified" => 1,
        _ => 0,
    }
}

fn highway_class(h: Option<&str>, pt: Option<&str>, constr: Option<&str>, mm: Option<&str>) -> Option<String> {
    let (hs, ps) = (h.unwrap_or(""), pt.unwrap_or(""));
    if !hs.is_empty() || !ps.is_empty() {
        let cls = match hs {
            "motorway" | "motorway_link" => Some("motorway"),
            "trunk" | "trunk_link" => Some("trunk"),
            "primary" | "primary_link" => Some("primary"),
            "secondary" | "secondary_link" => Some("secondary"),
            "tertiary" | "tertiary_link" => Some("tertiary"),
            "unclassified" | "residential" | "living_street" | "road" => Some("minor"),
            "pedestrian" | "path" | "footway" | "cycleway" | "steps" | "bridleway" | "corridor" => Some("path"),
            _ if ps == "platform" => Some("path"),
            "service" => Some("service"),
            "track" => Some("track"),
            "raceway" => Some("raceway"),
            "busway" => Some("busway"),
            "bus_guideway" => Some("bus_guideway"),
            "shipway" => Some("ferry"),
            _ => None,
        };
        if let Some(c) = cls {
            return Some(c.to_string());
        }
        if hs == "construction" {
            let c = constr.unwrap_or("");
            let table: [(&str, &[&str]); 10] = [
                ("motorway", &["motorway", "motorway_link"]),
                ("trunk", &["trunk", "trunk_link"]),
                ("primary", &["primary", "primary_link"]),
                ("secondary", &["secondary", "secondary_link"]),
                ("tertiary", &["tertiary", "tertiary_link"]),
                ("minor", &["", "unclassified", "residential", "living_street", "road"]),
                ("path", &["pedestrian", "path", "footway", "cycleway", "steps", "bridleway", "corridor"]),
                ("service", &["service"]),
                ("track", &["track"]),
                ("raceway", &["raceway"]),
            ];
            for (cls, vals) in table {
                if vals.contains(&c) || (cls == "path" && ps == "platform") {
                    return Some(format!("{cls}_construction"));
                }
            }
        }
        return None;
    }
    match mm {
        Some(m @ ("bridge" | "pier")) => Some(m.to_string()),
        _ => None,
    }
}

fn service(v: Option<&str>) -> Option<&str> {
    v.filter(|v| matches!(*v, "spur" | "yard" | "siding" | "crossover" | "driveway" | "alley" | "parking_aisle"))
}

fn surface(v: Option<&str>) -> Option<&'static str> {
    const PAVED: [&str; 12] =
        ["paved", "asphalt", "cobblestone", "concrete", "concrete:lanes", "concrete:plates", "metal", "paving_stones", "sett", "unhewn_cobblestone", "wood", "grade1"];
    const UNPAVED: [&str; 20] = [
        "unpaved", "compacted", "dirt", "earth", "fine_gravel", "grass", "grass_paver", "gravel", "gravel_turf", "ground", "ice", "mud", "pebblestone", "salt", "sand",
        "snow", "woodchips", "rock", "clay", "laterite",
    ];
    let v = v?;
    if PAVED.contains(&v) {
        Some("paved")
    } else if UNPAVED.contains(&v) {
        Some("unpaved")
    } else {
        None
    }
}

fn official(h: Option<&str>, informal: Option<&str>, operator: Option<&str>) -> Option<i64> {
    if !matches!(h, Some("path") | Some("footway") | Some("cycleway") | Some("bridleway")) {
        return None;
    }
    if informal == Some("yes") {
        return Some(0);
    }
    if informal == Some("no") || operator.is_some() {
        return Some(1);
    }
    None
}

fn trans_minzoom(t: Tags, cls: &str, rels: &[Route]) -> i64 {
    let h = get(t, "highway");
    let constr = get(t, "construction");
    let rank = rels.iter().map(|r| r.rank).min().unwrap_or(3).min(3);
    let mut mz = if get(t, "man_made") == Some("pier") {
        13
    } else if matches!(h, Some("residential") | Some("unclassified")) {
        12
    } else {
        let base = cls.replace("_construction", "");
        match base.as_str() {
            "service" => {
                if matches!(service(get(t, "service")), Some("parking_aisle") | Some("driveway")) {
                    14
                } else {
                    13
                }
            }
            "track" | "path" => {
                if rank == 1 {
                    12
                } else if nz(t, "name").is_some() || rank <= 2 || nz(t, "sac_scale").is_some() {
                    13
                } else {
                    14
                }
            }
            b => {
                let mz = match b {
                    "minor" => 13,
                    "raceway" => 12,
                    "tertiary" | "busway" | "bus_guideway" => 11,
                    "secondary" => 9,
                    "primary" => 7,
                    "trunk" => 6,
                    "motorway" => 4,
                    _ => 99,
                };
                if b == "trunk" || b == "motorway" { mz.min(6) } else { mz }
            }
        }
    };
    if h.unwrap_or("").ends_with("_link") || constr.unwrap_or("").ends_with("_link") {
        mz = mz.max(9);
    }
    mz
}

fn highway_line(t: Tags, closed: bool, rels: &[Route], out: &mut Vec<Emit>) {
    if pbool(get(t, "area")) {
        return;
    }
    let h = get(t, "highway");
    let pt = get(t, "public_transport");
    let mm = get(t, "man_made");
    if let Some(cls) = highway_class(h, pt, get(t, "construction"), mm) {
        if !(mm == Some("pier") && closed) && trans_minzoom(t, &cls, rels) <= 14 {
            let link = h.unwrap_or("").ends_with("_link");
            let ramp = pbool(get(t, "ramp"));
            let oneway = null_if(direction(get(t, "oneway")), 0);
            if oneway.is_some() {
                out.push(emit(Layer::Transportation, At::Geom, 4.0, None));
            } else {
                let mut a = Attrs::default();
                a.s("cls", Some(&cls))
                    .s("sub", if cls == "path" { nz(t, "public_transport").or(h) } else { None })
                    .s("net", rels.first().and_then(|r| r.nt))
                    .s("brunnel", brunnel(pbool(get(t, "bridge")), pbool(get(t, "tunnel")), pbool(get(t, "ford"))))
                    .i("exp", if pbool(get(t, "expressway")) && h != Some("motorway") && !(ramp || link) { Some(1) } else { None })
                    .i("layer", null_if(plong(get(t, "layer")), 0))
                    .s("bicycle", nz(t, "bicycle"))
                    .s("foot", nz(t, "foot"))
                    .s("horse", nz(t, "horse"))
                    .s("mtb", nz(t, "mtb:scale"))
                    .i("official", official(h, get(t, "informal"), nz(t, "operator")))
                    .s("access", if matches!(get(t, "access"), Some("private") | Some("no")) { Some("no") } else { None })
                    .i("toll", if pbool(get(t, "toll")) { Some(1) } else { None })
                    .i("ramp", if link || ramp { Some(1) } else { None })
                    .s("service", service(get(t, "service")))
                    .s("surface", surface(get(t, "surface").filter(|v| !v.is_empty()).or(get(t, "tracktype"))));
                if matches!(h, Some("footway") | Some("steps")) {
                    a.i("level", plong_or_none(get(t, "level"))).i("indoor", if pbool(get(t, "indoor")) { Some(1) } else { None });
                }
                out.push(emit(Layer::Transportation, At::Geom, 4.0, Some(vec![a.key()])));
            }
        }
    }
    // transportation_name
    let fr = rels.iter().find(|r| r.nt.is_some());
    let mut r = get(t, "ref");
    if let Some(f) = fr {
        if !f.ref_.is_empty() {
            r = Some(&f.ref_);
        }
    }
    let name = nz(t, "name");
    let r = r.filter(|v| !v.is_empty());
    let h = h.filter(|v| !v.is_empty());
    let Some(hh) = h else { return };
    let Some(cls2) = highway_class(h, None, get(t, "construction"), mm) else { return };
    if name.is_none() && r.is_none() {
        return;
    }
    let base = cls2.replace("_construction", "");
    let mz = if base == "trunk" {
        8
    } else if base == "motorway" {
        6
    } else if hh.ends_with("_link") {
        13
    } else {
        12
    };
    if mz.max(trans_minzoom(t, &cls2, rels)) > 14 {
        return;
    }
    let mut a = Attrs::default();
    names(t, &mut a);
    a.s("ref", r)
        .i("ref_length", r.map(|r| r.chars().count() as i64))
        .s("network", if let Some(f) = fr { f.nt } else if r.is_some() { Some("road") } else { None })
        .s("cls", Some(&cls2))
        .s("sub", if cls2 == "path" { h } else { None });
    let mut seen: Vec<String> = Vec::new();
    for rel in rels {
        let s = format!("{}={}={}={}", rel.network.as_deref().unwrap_or("None"), rel.ref_, rel.name.as_deref().unwrap_or(""), rel.colour.as_deref().unwrap_or(""));
        if !seen.contains(&s) {
            seen.push(s);
            let p = format!("route_{}_", seen.len());
            a.s(&format!("{p}network"), rel.network.as_deref())
                .s(&format!("{p}ref"), Some(rel.ref_.as_str()).filter(|v| !v.is_empty()))
                .s(&format!("{p}name"), rel.name.as_deref())
                .s(&format!("{p}colour"), rel.colour.as_deref());
        }
    }
    if matches!(h, Some("footway") | Some("steps")) {
        a.i("layer", null_if(plong(get(t, "layer")), 0))
            .i("level", plong_or_none(get(t, "level")))
            .i("indoor", if pbool(get(t, "indoor")) { Some(1) } else { None });
    }
    out.push(emit(Layer::TransportationName, At::Geom, 8.0, Some(vec![a.key()])));
}

fn line_attrs(cls: Option<&str>, sub: Option<&str>, t: Tags) -> Attrs {
    let mut a = Attrs::default();
    a.s("cls", cls)
        .s("sub", sub)
        .s("service", service(nz(t, "service")))
        .i("ramp", if pbool(get(t, "ramp")) { Some(1) } else { None })
        .s("brunnel", brunnel(pbool(get(t, "bridge")), pbool(get(t, "tunnel")), pbool(get(t, "ford"))))
        .i("layer", null_if(plong(get(t, "layer")), 0));
    a
}

fn named(t: Tags, cls: Option<&str>, sub: Option<&str>) -> String {
    let mut a = Attrs::default();
    names(t, &mut a);
    a.s("cls", cls).s("sub", sub);
    a.key()
}

// ---- buildings, housenumbers ----

fn material_colour(m: &str) -> Option<&'static str> {
    Some(match m {
        "cement_block" => "#6a7880",
        "brick" | "traditional" | "masonry" => "#bd8161",
        "plaster" => "#dadbdb",
        "wood" => "#d48741",
        "concrete" => "#d3c2b0",
        "metal" | "steel" => "#b7b1a6",
        "stone" => "#b4a995",
        "mud" => "#9d8b75",
        "glass" => "#5a81a0",
        _ => return None,
    })
}

fn building(t: Tags, outline: bool) -> Option<Emit> {
    let mut colour = get(t, "building:colour").map(String::from);
    if colour.is_none() {
        if let Some(m) = get(t, "building:material") {
            colour = material_colour(m).map(String::from);
        }
    }
    let colour = colour.map(|c| c.to_lowercase());
    let h = meters(nz(t, "height").or(nz(t, "building:height")));
    let mh = meters(nz(t, "min_height").or(nz(t, "building:min_height")));
    let lv = pdouble(get(t, "levels")).or(pdouble(get(t, "building:levels")));
    let ml = pdouble(get(t, "min_level")).or(pdouble(get(t, "building:min_level")));
    let rh = h.unwrap_or_else(|| lv.map_or(5.0, |l| l * 3.66)).ceil();
    let rmh = mh.unwrap_or_else(|| ml.map_or(0.0, |l| l * 3.66)).floor();
    if !rh.is_finite() || !rmh.is_finite() || rh >= 3660.0 || rmh >= 3660.0 {
        return None;
    }
    let attrs = format!("{}|{}|{}", rh as i64, rmh as i64, colour.as_deref().unwrap_or("\u{0}"));
    Some(Emit { layer: Layer::Building, at: At::Geom, buf: 4.0, keys: None, bld: Some(Bld { attrs, outline, is_part: get(t, "building:part").is_some() }), hn: None })
}

/// The housenumber as shown: a range for "1;3", as Planetiler's housenumber layer.
pub fn display_housenumber(h: &str) -> String {
    if !h.contains(';') {
        return h.to_string();
    }
    let nums: Vec<&str> = h.split(';').map(|x| x.trim()).filter(|x| !x.is_empty()).collect();
    if nums.is_empty() {
        return h.to_string();
    }
    if h.chars().any(|c| !c.is_ascii_digit() && c != ';') {
        return format!("{}–{}", nums[0], nums[nums.len() - 1]);
    }
    let v: Vec<u128> = nums.iter().filter_map(|x| x.parse().ok()).collect();
    if v.len() != nums.len() {
        return format!("{}–{}", nums[0], nums[nums.len() - 1]);
    }
    format!("{}–{}", v.iter().min().unwrap(), v.iter().max().unwrap())
}

// ---- one feature ----

/// What a feature needs beyond its tags.
pub struct Context<'a> {
    /// Its route relations, ranked (ways).
    pub routes: &'a [Route],
    /// The highest class of highway through it (motorway_junction nodes).
    pub junction: u8,
    /// Is it a building relation's outline?
    pub outline: bool,
    /// Is a line closed (piers)?
    pub closed: bool,
    /// Is it a way (the polygon highway rule)?
    pub is_way: bool,
}

/// The layers a feature as this geometry type goes to (the profile's process()).
pub fn process(t: Tags, g: GType, cx: &Context) -> Vec<Emit> {
    let mut out = Vec::new();
    for tb in tables_for(t, g) {
        use Table::*;
        match tb {
            HousenumberPoint => {
                let h = get(t, "addr:housenumber").unwrap_or("");
                let display = display_housenumber(h);
                let partition = format!("{}{}{}", get(t, "addr:street").unwrap_or(""), get(t, "addr:block_number").unwrap_or(""), display);
                out.push(Emit {
                    layer: Layer::Housenumber,
                    at: At::CentroidIfConvex,
                    buf: 8.0,
                    keys: None,
                    bld: None,
                    hn: Some(Hn { display, partition, has_name: nz(t, "name").is_some() }),
                });
            }
            PoiPoint | PoiPolygon => out.push(emit(Layer::Poi, At::CentroidIfConvex, 64.0, None)),
            LandcoverPolygon => out.push(emit(Layer::Landcover, At::Geom, 4.0, None)),
            LandusePolygon => {
                let clazz = ["landuse", "amenity", "leisure", "tourism", "place", "waterway"].iter().find_map(|k| nz(t, k));
                if let Some(c) = clazz {
                    let keys = if c == "residential" { Some(vec!["residential".to_string()]) } else { None };
                    out.push(emit(Layer::Landuse, At::Geom, 4.0, keys));
                }
            }
            WaterPolygon => {
                if get(t, "natural") != Some("bay") {
                    out.push(emit(Layer::Water, At::Geom, 4.0, None));
                }
                if nz(t, "name").is_some() && get(t, "leisure") != Some("swimming_pool") {
                    out.push(emit(Layer::WaterName, At::PointOnSurface, 256.0, None));
                }
            }
            WaterwayLinestring => out.push(emit(Layer::Waterway, At::Geom, 4.0, None)),
            HighwayLinestring => highway_line(t, cx.closed, cx.routes, &mut out),
            RailwayLinestring => {
                let rw = get(t, "railway");
                let cls = match rw {
                    Some("rail" | "narrow_gauge" | "preserved" | "funicular") => Some("rail"),
                    Some("subway" | "light_rail" | "monorail" | "tram") => Some("transit"),
                    _ => None,
                };
                if cls.is_some() {
                    out.push(emit(Layer::Transportation, At::Geom, 4.0, Some(vec![line_attrs(cls, rw, t).key()])));
                }
            }
            AerialwayLinestring => {
                let keys = if null_if(direction(get(t, "oneway")), 0).is_some() {
                    None
                } else {
                    Some(vec![line_attrs(Some("aerialway"), get(t, "aerialway"), t).key()])
                };
                out.push(emit(Layer::Transportation, At::Geom, 4.0, keys));
                if nz(t, "name").is_some() {
                    out.push(emit(Layer::TransportationName, At::Geom, 8.0, Some(vec![named(t, Some("aerialway"), get(t, "aerialway"))])));
                }
            }
            ShipwayLinestring => {
                out.push(emit(Layer::Transportation, At::Geom, 4.0, Some(vec![line_attrs(get(t, "route"), None, t).key()])));
                if nz(t, "name").is_some() {
                    out.push(emit(Layer::TransportationName, At::Geom, 8.0, Some(vec![named(t, get(t, "route"), None)])));
                }
            }
            HighwayPolygon => {
                let mm = get(t, "man_made");
                let can_line = cx.is_way && get(t, "area") != Some("yes");
                if (matches!(mm, Some("bridge") | Some("pier")) || (!can_line && plong(get(t, "layer")) >= 0))
                    && highway_class(get(t, "highway"), get(t, "public_transport"), None, mm).is_some()
                {
                    out.push(emit(Layer::Transportation, At::Geom, 4.0, None));
                }
            }
            HighwayPoint => {
                if cx.junction > 0 {
                    out.push(emit(Layer::TransportationName, At::Geom, 8.0, None));
                }
            }
            BuildingPolygon => out.extend(building(t, cx.outline)),
            AerowayPolygon | AerowayLinestring | AerowayPoint => out.push(emit(Layer::Aeroway, At::Geom, 4.0, None)),
            AerodromeLabelPoint => out.push(emit(Layer::AerodromeLabel, At::Centroid, 64.0, None)),
            ParkPolygon => {
                out.push(emit(Layer::Park, At::Geom, 4.0, None));
                if get(t, "name").is_some() {
                    out.push(emit(Layer::Park, At::PointOnSurface, 256.0, None));
                }
            }
            PeakPoint => {
                if meters(get(t, "ele")).is_some_and(|e| e.abs() < 10000.0) || nz(t, "name").is_some() {
                    out.push(emit(Layer::MountainPeak, At::Geom, 64.0, None));
                }
            }
            MountainLinestring => out.push(emit(Layer::MountainPeak, At::Geom, 100.0, None)),
            BoundaryPolygon => {
                out.push(emit(Layer::Boundary, At::Geom, 4.0, None));
                out.push(emit(Layer::Place, At::PointOnSurface, 256.0, None));
            }
            CityPoint | IslandPoint => out.push(emit(Layer::Place, At::Geom, 256.0, None)),
            IslandPolygon => out.push(emit(Layer::Place, At::PointOnSurface, 256.0, None)),
            MarinePoint => {
                if !get(t, "name").unwrap_or("").trim().is_empty() {
                    out.push(emit(Layer::WaterName, At::Geom, 256.0, None));
                }
            }
            StatePoint => out.push(emit(Layer::Place, At::Geom, 256.0, Some(vec!["unsure-state".into(), "x".into()]))),
            CountryPoint | ContinentPoint => {}
        }
    }
    out
}

/// A way's boundary line, from the admin boundaries it's in.
pub fn boundary_line(t: Tags, bounds: &[Bound]) -> Option<Emit> {
    if bounds.is_empty() {
        return None;
    }
    let level = bounds.iter().map(|b| b.level).min().unwrap();
    let mut disputed = bounds.iter().any(|b| b.disputed);
    let mut dname = bounds.iter().find(|b| b.disputed).and_then(|b| b.name.clone());
    let mut claimed = bounds.iter().find(|b| b.disputed).and_then(|b| b.claimed_by.clone());
    if is_disputed(t) {
        disputed = true;
        dname = dname.or(get(t, "name").map(String::from));
        claimed = claimed.or(get(t, "claimed_by").map(String::from));
    }
    let maritime = pbool(get(t, "maritime")) || get(t, "natural") == Some("coastline") || get(t, "boundary_type") == Some("maritime");
    let dn = dname.map(|d| {
        let s: String = d.replace(" at ", "").split_whitespace().collect();
        s.replace("Extentof", "")
    });
    let mut a = Attrs::default();
    a.i("al", Some(level)).i("disp", Some(disputed as i64)).i("mar", Some(maritime as i64)).s("cb", claimed.as_deref()).s("dn", dn.as_deref());
    Some(emit(Layer::Boundary, At::Geom, 4.0, Some(vec![a.key()])))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tile::Str;

    fn tags(kv: &[(&str, &str)]) -> Vec<(Str, Str)> {
        kv.iter().map(|(k, v)| (Str::from(*k), Str::from(*v))).collect()
    }
    fn cx() -> Context<'static> {
        Context { routes: &[], junction: 0, outline: false, closed: false, is_way: true }
    }
    fn layers(e: &[Emit]) -> Vec<&'static str> {
        e.iter().map(|e| e.layer.name()).collect()
    }

    #[test]
    fn highway_layers() {
        let t = tags(&[("highway", "residential"), ("name", "Main Street")]);
        let e = process(&t, GType::Line, &cx());
        assert_eq!(layers(&e), ["transportation", "transportation_name"]);
        assert!(e[0].keys.is_some(), "two-way streets merge");
        // One-way streets are never merged.
        let t = tags(&[("highway", "residential"), ("oneway", "yes")]);
        let e = process(&t, GType::Line, &cx());
        assert_eq!(layers(&e), ["transportation"]);
        assert!(e[0].keys.is_none());
        // Driveways: minzoom 14, so in.
        let t = tags(&[("highway", "service"), ("service", "driveway")]);
        assert_eq!(layers(&process(&t, GType::Line, &cx())), ["transportation"]);
        // area=yes ways aren't lines; unnamed paths without a route have minzoom 14.
        let t = tags(&[("highway", "footway"), ("area", "yes")]);
        assert!(process(&t, GType::Line, &cx()).is_empty());
        assert_eq!(layers(&process(&t, GType::Polygon, &cx())), ["transportation"]);
        // Construction of an unknown class: no class at all.
        let t = tags(&[("highway", "construction"), ("construction", "parking")]);
        assert!(process(&t, GType::Line, &cx()).is_empty());
    }

    #[test]
    fn merge_attributes() {
        let a = tags(&[("highway", "residential"), ("surface", "asphalt"), ("name", "A")]);
        let b = tags(&[("highway", "residential"), ("surface", "paved"), ("name", "B")]);
        let c = tags(&[("highway", "residential"), ("surface", "gravel")]);
        let k = |t: &Vec<(Str, Str)>| process(t, GType::Line, &cx())[0].keys.clone().unwrap();
        assert_eq!(k(&a), k(&b), "names don't split transportation, paved surfaces are alike");
        assert_ne!(k(&a), k(&c));
        // transportation_name: name_int defaults to name, so these two are alike.
        let d = tags(&[("highway", "residential"), ("name", "A"), ("int_name", "A")]);
        let n = |t: &Vec<(Str, Str)>| process(t, GType::Line, &cx())[1].keys.clone().unwrap();
        assert_eq!(n(&a), n(&d));
        assert_ne!(n(&a), n(&b));
    }

    #[test]
    fn layer_filters() {
        assert_eq!(layers(&process(&tags(&[("building", "yes")]), GType::Polygon, &cx())), ["building"]);
        assert!(process(&tags(&[("building", "no")]), GType::Polygon, &cx()).is_empty());
        assert!(process(&tags(&[("building", "yes")]), GType::Line, &cx()).is_empty());
        // Buildings over 3660 m tall are dropped.
        assert!(process(&tags(&[("building", "yes"), ("height", "4 km")]), GType::Polygon, &cx()).is_empty());
        let e = process(&tags(&[("landuse", "residential")]), GType::Polygon, &cx());
        assert_eq!(e[0].keys, Some(vec!["residential".to_string()]));
        assert!(process(&tags(&[("landuse", "industrial")]), GType::Polygon, &cx())[0].keys.is_none());
        assert_eq!(layers(&process(&tags(&[("natural", "water"), ("name", "Lake")]), GType::Polygon, &cx())), ["water", "water_name"]);
        assert_eq!(layers(&process(&tags(&[("natural", "bay"), ("name", "Bay")]), GType::Polygon, &cx())), ["water_name"]);
        assert_eq!(layers(&process(&tags(&[("addr:housenumber", "12")]), GType::Point, &cx())), ["housenumber"]);
        assert_eq!(layers(&process(&tags(&[("amenity", "cafe")]), GType::Point, &cx())), ["poi"]);
        assert!(process(&tags(&[("highway", "motorway_junction")]), GType::Point, &cx()).is_empty());
        let j = Context { junction: 6, ..cx() };
        assert_eq!(layers(&process(&tags(&[("highway", "motorway_junction")]), GType::Point, &j)), ["transportation_name"]);
    }

    #[test]
    fn parsing() {
        assert_eq!(meters(Some("12 ft")), Some(12.0 * 0.3048));
        assert_eq!(meters(Some("3.5")), Some(3.5));
        assert_eq!(meters(Some("2km")), Some(2000.0));
        assert_eq!(meters(Some("x")), None);
        assert_eq!(display_housenumber("1;3;2"), "1–3");
        assert_eq!(display_housenumber("1a;3"), "1a–3");
        assert_eq!(display_housenumber("7"), "7");
        assert_eq!(round_half_even(2.5), 2.0);
        assert_eq!(round_half_even(3.5), 4.0);
        assert_eq!(plong(Some("-1;2")), -1);
        let b = bound_of(&tags(&[("type", "boundary"), ("boundary", "administrative"), ("admin_level", "4")]), 1).unwrap();
        assert_eq!(b.level, 4);
        assert!(route_of(&tags(&[("route", "road")]), 1).is_none(), "no network, no colour");
        assert_eq!(route_of(&tags(&[("route", "road"), ("network", "CA:NS"), ("ref", "102")]), 1).unwrap().nt, Some("ca-provincial"));
    }
}
