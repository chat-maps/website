// SPDX-License-Identifier: AGPL-3.0-only
//! The SQL page's queries from a terminal, over a region's cut, as tools/sql/cli.mjs prints them.
use furfle_sql::{host::{Cut, Host}, live::Live, Answer, Res, Sql};
use std::sync::Arc;
use rusqlite::types::Value;
use std::io::{Read, Write};

const USAGE: &str = "usage: furfle-sql [options] \"select …\"     (or - : the query from stdin)
  --cut DIR             a region's cut on disk, not the live planet
  --format csv|json     (csv; json: an object a line)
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
/// A parameter's value (js/sql/params.js valueOf): none, null; 12 or -1.5, a number; else text.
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

fn run() -> Res<()> {
    let (mut budget, mut keep) = (5.0, 1024.0);
    let (mut cut, mut format, mut params, mut sql) = (None, "csv".to_string(), Vec::new(), None);
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let (flag, had) = match a.split_once('=') {
            Some((f, v)) if f.starts_with("--") => (f.to_string(), Some(v.to_string())),
            _ => (a.clone(), None),
        };
        let mut value = || had.clone().or_else(|| args.next()).ok_or(format!("{flag}: a value"));
        match flag.as_str() {
            "--help" | "-h" => {
                println!("{USAGE}");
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
            f if f.starts_with("--") => return Err(format!("{f}?\n{USAGE}")),
            _ if sql.is_none() => sql = Some(a),
            _ => return Err(USAGE.into()),
        }
    }
    let mut sql = sql.ok_or(USAGE)?;
    if sql == "-" {
        sql.clear();
        std::io::stdin().read_to_string(&mut sql).map_err(|e| e.to_string())?;
    }
    let write = match format.as_str() {
        "csv" => csv,
        "json" => json,
        f => return Err(format!("--format: csv or json, not {f}")),
    };
    let t = std::time::Instant::now();
    let host: Arc<dyn Host> = match cut {
        Some(dir) => Arc::new(Cut::open(&dir)?),
        None => Arc::new(Live::open((budget * 1048576.0) as u64, (keep * 1048576.0) as u64)?),
    };
    let engine = Sql::open(host)?;
    let a = engine.query(&sql, &params)?;
    match std::io::stdout().write_all(write(&a).as_bytes()) {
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
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1);
    }
}
