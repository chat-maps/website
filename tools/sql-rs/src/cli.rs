// SPDX-License-Identifier: AGPL-3.0-only
//! The SQL page's queries from a terminal (#726, #1056): on the live planet, or on a region's cut.
//! furfle-sql (src/main.rs), and furfle sql (tools/furfle).
use crate::{about, host::{Cut, Host}, live::Live, printed::{Format, Printer}, Res, Rows, Sql};
use std::sync::Arc;
use rusqlite::types::Value;
use std::io::{IsTerminal, Read, Write};

const USAGE: &str = "[options] \"select …\"     (or - : the query from stdin)
  --cut DIR             a region's cut on disk, not the live planet
  --format table|csv|tsv|json|geojson   (table on a terminal, else csv; json: an object a line)
  --param name=value    a value for :name (again for each)
  --budget MB           the most to read from the network (5)
  --cache MB            the most to keep on disk between runs (1024; 0: nothing kept)";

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

/// Text to stdout. (Its reader may stop: | head.)
fn print(s: &str) -> Res<()> {
    match std::io::stdout().write_all(s.as_bytes()) {
        Err(e) if e.kind() != std::io::ErrorKind::BrokenPipe => Err(e.to_string()),
        _ => Ok(()),
    }
}
struct Seen<'a, R>(&'a mut R, &'a mut bool);
impl<R: Rows> Rows for Seen<'_, R> {
    fn columns(&mut self, columns: &[String]) {
        *self.1 = true;
        self.0.columns(columns);
    }
    fn row(&mut self, r: Vec<Value>) -> bool {
        *self.1 &= r.iter().all(|v| matches!(v, Value::Null | Value::Integer(0)));
        self.0.row(r)
    }
}

/// A query this long, in seconds, is told what would make it faster.
const SLOW: u64 = 5;

/// The command: its arguments, not the program's name (`name`, for its usage).
pub fn run(name: &str, args: impl Iterator<Item = String>) -> Res<()> {
    let usage = || format!("usage: {name} {USAGE}");
    let (mut budget, mut keep) = (5.0, 1024.0);
    let (mut cut, mut format, mut params, mut sql) = (None, None, Vec::new(), None);
    let mut args = args;
    while let Some(a) = args.next() {
        let (flag, had) = match a.split_once('=') {
            Some((f, v)) if f.starts_with("--") => (f.to_string(), Some(v.to_string())),
            _ => (a.clone(), None),
        };
        let mut value = || had.clone().or_else(|| args.next()).ok_or(format!("{flag}: a value"));
        match flag.as_str() {
            "--help" | "-h" => {
                return print(&format!("{}\n{}", usage(), about::help()));
            }
            "--cut" => cut = Some(value()?),
            "--format" => format = Some(value()?),
            "--budget" => budget = value()?.parse().ok().filter(|n: &f64| *n > 0.0).ok_or("--budget: a number of MB")?,
            "--cache" => keep = value()?.parse().ok().filter(|n: &f64| *n >= 0.0).ok_or("--cache: a number of MB")?,
            "--param" => {
                let p = value()?;
                let (k, v) = p.split_once('=').filter(|(k, _)| !k.is_empty()).ok_or(format!("--param: name=value, not {p}"))?;
                params.push((k.trim_start_matches(':').to_string(), value_of(v)));
            }
            f if f.starts_with("--") => return Err(format!("{f}?\n{}", usage())),
            _ => match &mut sql {
                None => sql = Some(a),
                // (.schema pois, with no quotes.)
                Some(s) if s.starts_with('.') => *s += &format!(" {a}"),
                Some(_) => return Err(usage()),
            },
        }
    }
    let mut sql = sql.ok_or_else(usage)?;
    if sql == "-" {
        sql.clear();
        std::io::stdin().read_to_string(&mut sql).map_err(|e| e.to_string())?;
    }
    if let Some(said) = about::command(&sql) {
        return print(&said?);
    }
    // (On a terminal, to be read; else for whatever reads it.)
    let wide = std::io::stdout().is_terminal().then(|| terminal_size::terminal_size().map_or(80, |s| s.0.0 as usize));
    let format = format.map_or(Ok(if wide.is_some() { Format::Table } else { Format::Csv }), |f| Format::of(&f))?;
    let t = std::time::Instant::now();
    let host: Arc<dyn Host> = match cut {
        Some(dir) => Arc::new(Cut::open(&dir)?),
        None => Arc::new(Live::open((budget * 1048576.0) as u64, (keep * 1048576.0) as u64)?),
    };
    let engine = Sql::open(host)?;
    let mut out = Printer::new(std::io::BufWriter::with_capacity(1 << 16, std::io::stdout().lock()), format, wide);
    // (Whether there were only nulls and 0s: a count of none.)
    let mut none = true;
    engine.each(&sql, &params, &mut Seen(&mut out, &mut none))?;
    if !out.done()? {
        return Ok(());
    }
    let (rows, cut) = (out.rows, out.cut);
    drop(out);
    let mb = |n: u64| format!("{:.1} MB", n as f64 / 1e6);
    let read = match engine.spent() {
        None => String::new(),
        Some((n, 0)) => format!(" · {} read", mb(n)),
        Some((n, kept)) => format!(" · {} read, {} from the cache", mb(n), mb(kept)),
    };
    eprintln!("{} row{} · {:.2} s{read}", rows, if rows == 1 { "" } else { "s" }, t.elapsed().as_secs_f64());
    if cut {
        eprintln!("… is a value cut short: --format csv has all of each");
    }
    // (A cut has no budget to say it. Before the hints' own queries.)
    let slow = engine.spent().is_none() && t.elapsed().as_secs() >= SLOW && engine.asked().iter().any(|l| l.table == "pois" && l.key == "every kind");
    // (No rows, or a count of none.)
    if rows == 0 || rows == 1 && none {
        for hint in engine.nothing(&sql) {
            eprintln!("{hint}");
        }
    }
    if slow {
        eprintln!("faster with a tag, if you want only some features: tags ->> 'amenity' is not null");
    }
    Ok(())
}
