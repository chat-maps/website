// SPDX-License-Identifier: AGPL-3.0-only
//! The SQL page's queries from a terminal (#726, #1056): on the live planet, or on a region's cut.
//! furfle-sql (src/main.rs), and furfle sql (tools/furfle).
use crate::{host::{Cut, Host}, live::Live, Answer, Res, Sql};
use std::sync::Arc;
use rusqlite::types::Value;
use std::io::{Read, Write};

const USAGE: &str = "[options] \"select …\"     (or - : the query from stdin)
  --cut DIR             a region's cut on disk, not the live planet
  --format csv|tsv|json|geojson   (csv; json: an object a line)
  --param name=value    a value for :name (again for each)
  --budget MB           the most to read from the network (5)
  --cache MB            the most to keep on disk between runs (1024; 0: nothing kept)";

fn shown(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Integer(n) => n.to_string(),
        Value::Real(n) => ryu_js::Buffer::new().format(*n).into(),
        Value::Text(s) => s.clone(),
        Value::Blob(b) => b.iter().map(u8::to_string).collect::<Vec<_>>().join(","),
    }
}
fn csv(a: &Answer) -> String {
    let field = |s: String| if s.contains([',', '"', '\r', '\n']) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s };
    let head = a.columns.iter().map(|c| field(c.clone())).collect::<Vec<_>>().join(",");
    std::iter::once(head).chain(a.rows.iter().map(|r| r.iter().map(|v| field(shown(v))).collect::<Vec<_>>().join(","))).map(|l| l + "\r\n").collect()
}
/// (No quotes: a tab or a line's end in a value is a space, so a row is always a line, and its
/// columns are what cut, awk and sort take them for.)
fn tsv(a: &Answer) -> String {
    let line = |l: Vec<String>| l.iter().map(|s| s.replace("\r\n", " ").replace(['\t', '\r', '\n'], " ")).collect::<Vec<_>>().join("\t") + "\n";
    std::iter::once(line(a.columns.clone())).chain(a.rows.iter().map(|r| line(r.iter().map(shown).collect()))).collect()
}
fn json(a: &Answer) -> String {
    let quoted = |s: &str| serde_json::to_string(s).unwrap_or_default();
    a.rows.iter().map(|r| {
        // (A name twice: once, its last value, as a JS object has it.)
        let mut each: Vec<(&str, String)> = Vec::new();
        for (c, v) in a.columns.iter().zip(r) {
            let v = match v {
                Value::Null => "null".into(),
                Value::Integer(n) if n.unsigned_abs() > (1 << 53) - 1 => format!("\"{n}\""),
                Value::Real(n) if !n.is_finite() => "null".into(),
                Value::Text(s) => quoted(s),
                Value::Blob(_) => format!("[{}]", shown(v)),
                v => shown(v),
            };
            match each.iter_mut().find(|(k, _)| k == c) {
                Some(e) => e.1 = v,
                None => each.push((c, v)),
            }
        }
        format!("{{{}}}\n", each.iter().map(|(k, v)| format!("{}:{v}", quoted(k))).collect::<Vec<_>>().join(","))
    }).collect()
}
/// JSON as JS writes it once it's parsed it: numbers, and keys that are whole numbers first.
fn as_js(out: &mut String, v: &serde_json::Value) {
    use serde_json::Value as J;
    match v {
        J::Number(n) => out.push_str(ryu_js::Buffer::new().format(n.as_f64().unwrap_or(0.0))),
        J::Array(l) => {
            out.push('[');
            for (i, v) in l.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                as_js(out, v);
            }
            out.push(']');
        }
        J::Object(o) => {
            let index = |k: &str| k.parse::<u32>().ok().filter(|n| *n < u32::MAX && n.to_string() == k);
            let mut each: Vec<_> = o.iter().collect();
            each.sort_by_key(|(k, _)| index(k).map_or(u64::MAX, u64::from));
            out.push('{');
            for (i, (k, v)) in each.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(k).unwrap_or_default());
                out.push(':');
                as_js(out, v);
            }
            out.push('}');
        }
        v => out.push_str(&v.to_string()),
    }
}
/// Rows as a GeoJSON FeatureCollection (js/sqlpage/export.js toGeoJSON): each's shape its shape
/// column, else its first GeoJSON one, else its lon and lat.
fn geojson(a: &Answer) -> Res<String> {
    use serde_json::{json, Map, Value as J};
    let is_geo = |v: &Value| matches!(v, Value::Text(s) if s.starts_with("{\"type\":\""));
    let cols: Vec<usize> = (0..a.columns.len()).filter(|&k| a.rows.iter().any(|r| is_geo(&r[k]))).collect();
    let shape = cols.iter().find(|&&k| a.columns[k] == "shape").or(cols.first()).copied();
    let at = |name: &str| a.columns.iter().position(|c| c == name);
    let lon_lat = at("lon").zip(at("lat"));
    if shape.is_none() && lon_lat.is_none() {
        return Err("no shapes: geojson needs a geom or shape column, or lon and lat".into());
    }
    let parse = |s: &str| serde_json::from_str::<J>(s).ok();
    let plain = |v: &Value| match v {
        Value::Null => J::Null,
        Value::Integer(n) if n.unsigned_abs() > (1 << 53) - 1 => json!(n.to_string()),
        Value::Integer(n) => json!(n),
        Value::Real(n) => json!(n),
        Value::Text(s) if s.starts_with('{') => parse(s).unwrap_or_else(|| json!(s)),
        Value::Text(s) => json!(s),
        Value::Blob(b) => json!(b),
    };
    let mut out = String::from("{\"type\":\"FeatureCollection\",\"features\":[");
    for (i, r) in a.rows.iter().enumerate() {
        let geometry = match (shape, lon_lat) {
            (Some(k), _) => match &r[k] { Value::Text(s) if is_geo(&r[k]) => parse(s).unwrap_or_default(), _ => J::Null },
            (None, Some((x, y))) if r[x] != Value::Null && r[y] != Value::Null => json!({ "type": "Point", "coordinates": [plain(&r[x]), plain(&r[y])] }),
            _ => J::Null,
        };
        let mut properties = Map::new();
        for (k, v) in r.iter().enumerate().filter(|(k, v)| Some(*k) != shape && !is_geo(v)) {
            properties.insert(a.columns[k].clone(), plain(v));
        }
        if i > 0 {
            out.push(',');
        }
        as_js(&mut out, &json!({ "type": "Feature", "geometry": geometry, "properties": properties }));
    }
    out.push_str("]}\n");
    Ok(out)
}
/// A parameter's value (js/sqlpage/params.js valueOf): none, null; 12 or -1.5, a number; else text.
fn value_of(s: &str) -> Value {
    if s.is_empty() {
        return Value::Null;
    }
    let t = s.trim();
    let digits = t.strip_prefix('-').unwrap_or(t);
    if !digits.bytes().any(|b| b.is_ascii_digit()) || !digits.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return Value::Text(s.into());
    }
    t.parse().map(Value::Integer).or_else(|_| t.parse().map(Value::Real)).unwrap_or_else(|_| Value::Text(s.into()))
}

/// A query this long, in seconds, is told what would make it faster.
const SLOW: u64 = 5;

/// The command: its arguments, not the program's name (`name`, for its usage).
pub fn run(name: &str, args: impl Iterator<Item = String>) -> Res<()> {
    let usage = || format!("usage: {name} {USAGE}");
    let (mut budget, mut keep) = (5.0, 1024.0);
    let (mut cut, mut format, mut params, mut sql) = (None, "csv".to_string(), Vec::new(), None);
    let mut args = args;
    while let Some(a) = args.next() {
        let (flag, had) = match a.split_once('=') {
            Some((f, v)) if f.starts_with("--") => (f.to_string(), Some(v.to_string())),
            _ => (a.clone(), None),
        };
        let mut value = || had.clone().or_else(|| args.next()).ok_or(format!("{flag}: a value"));
        match flag.as_str() {
            "--help" | "-h" => {
                println!("{}", usage());
                return Ok(());
            }
            "--cut" => cut = Some(value()?),
            "--format" => format = value()?,
            "--budget" => budget = value()?.parse().ok().filter(|n: &f64| *n > 0.0).ok_or("--budget: a number of MB")?,
            "--cache" => keep = value()?.parse().ok().filter(|n: &f64| *n >= 0.0).ok_or("--cache: a number of MB")?,
            "--param" => {
                let p = value()?;
                let (k, v) = p.split_once('=').filter(|(k, _)| !k.is_empty()).ok_or(format!("--param: name=value, not {p}"))?;
                params.push((k.trim_start_matches(':').to_string(), value_of(v)));
            }
            f if f.starts_with("--") => return Err(format!("{f}?\n{}", usage())),
            _ if sql.is_none() => sql = Some(a),
            _ => return Err(usage()),
        }
    }
    let mut sql = sql.ok_or_else(usage)?;
    if sql == "-" {
        sql.clear();
        std::io::stdin().read_to_string(&mut sql).map_err(|e| e.to_string())?;
    }
    let write: fn(&Answer) -> Res<String> = match format.as_str() {
        "csv" => |a| Ok(csv(a)),
        "tsv" => |a| Ok(tsv(a)),
        "json" => |a| Ok(json(a)),
        "geojson" => geojson,
        f => return Err(format!("--format: csv, tsv, json or geojson, not {f}")),
    };
    let t = std::time::Instant::now();
    let host: Arc<dyn Host> = match cut {
        Some(dir) => Arc::new(Cut::open(&dir)?),
        None => Arc::new(Live::open((budget * 1048576.0) as u64, (keep * 1048576.0) as u64)?),
    };
    let engine = Sql::open(host)?;
    let a = engine.query(&sql, &params)?;
    match std::io::stdout().write_all(write(&a)?.as_bytes()) {
        Err(e) if e.kind() != std::io::ErrorKind::BrokenPipe => return Err(e.to_string()),
        _ => {}
    }
    let mb = |n: u64| format!("{:.1} MB", n as f64 / 1e6);
    let read = match engine.spent() {
        None => String::new(),
        Some((n, 0)) => format!(" · {} read", mb(n)),
        Some((n, kept)) => format!(" · {} read, {} from the cache", mb(n), mb(kept)),
    };
    eprintln!("{} row{} · {:.2} s{read}", a.rows.len(), if a.rows.len() == 1 { "" } else { "s" }, t.elapsed().as_secs_f64());
    // (A cut has no budget to say it. Before the hints' own queries.)
    let slow = engine.spent().is_none() && t.elapsed().as_secs() >= SLOW && engine.asked().iter().any(|l| l.table == "pois" && l.key == "every kind");
    // (No rows, or a count of none.)
    let none = |v: &Value| matches!(v, Value::Null | Value::Integer(0));
    if a.rows.is_empty() || a.rows.len() == 1 && a.rows[0].iter().all(none) {
        for hint in engine.nothing(&sql) {
            eprintln!("{hint}");
        }
    }
    if slow {
        eprintln!("faster with a tag, if you want only some features: tags ->> 'amenity' is not null");
    }
    Ok(())
}
