// SPDX-License-Identifier: AGPL-3.0-only
//! The SQL page's queries from a terminal (#726, #1056): on the live planet, or on a region's cut.
//! furfle-sql (src/main.rs), and furfle sql (tools/furfle).
use crate::latest::{Layer, Said};
use crate::live::Over;
use crate::{about, host::{Cut, Host}, live::Live, printed::{shows, Format, Printer}, prompt, Res, Rows, Sql};
use std::sync::Arc;
use std::time::Instant;
use rusqlite::types::Value;
use std::io::{IsTerminal, Read, Write};

const USAGE: &str = "[options] \"select …\"     (or - : the query from stdin; or none: a prompt)
  --cut DIR             a region's cut on disk, not the live planet
  --latest              use the minutely update changelog
  --format table|extended|csv|tsv|json|geojson
                        (table on a terminal, else csv; extended: a line a column; json: an object a line)
  --param name=value    a value for :name (again for each)
  --budget MB           the most to read from the network (5)
  --cache MB            the most to keep on disk between runs (1024; 0: nothing kept)";
/// After all of --help: for who works on the data, not who uses it (#1466, #640).
const DEVELOPMENT: &str = "Development environment variables:
  FURFLE_BUILD=planet-20261231a  read that build, and its names, not the live ones
  FURFLE_LATEST=DIR              where --latest reads from: a folder of goblin-rs latest's, or its URL;
                                 or a layer's folder, or several, each over the one before: DIR,DIR";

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

fn param(p: &str) -> Res<(String, Value)> {
    let (k, v) = p.split_once('=').filter(|(k, _)| !k.trim().is_empty()).ok_or(format!("name=value, not {p}"))?;
    Ok((k.trim().trim_start_matches(':').to_string(), value_of(v)))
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

/// Rayon's threads: one for each core, not each of the two a core can run (rayon's own default).
/// On a laptop of 8 cores and 16, 16 were slower than 8, by 10% on a big query and more on a small
/// one. RAYON_NUM_THREADS, if it's set, still says.
fn a_thread_a_core() {
    if std::env::var_os("RAYON_NUM_THREADS").is_none() {
        // (No more than it's let use: taskset, a container.)
        let may = std::thread::available_parallelism().map_or(1, |n| n.get());
        let _ = rayon::ThreadPoolBuilder::new().num_threads(num_cpus::get_physical().clamp(1, may)).build_global();
    }
}

/// The command: its arguments, not the program's name (`name`, for its usage).
pub fn run(name: &str, args: impl Iterator<Item = String>) -> Res<()> {
    let usage = || format!("usage: {name} {USAGE}");
    let (mut budget, mut keep) = (5.0, 1024.0);
    let (mut cut, mut latest, mut format, mut params, mut sql) = (None, false, None, Vec::new(), None);
    let mut args = args;
    // (After --, no more options.)
    let mut ended = false;
    while let Some(a) = args.next() {
        if a == "--" && !ended {
            ended = true;
            continue;
        }
        let (flag, had) = match a.split_once('=') {
            _ if ended => (String::new(), None),
            Some((f, v)) if f.starts_with("--") => (f.to_string(), Some(v.to_string())),
            _ => (a.clone(), None),
        };
        let mut value = || had.clone().or_else(|| args.next()).ok_or(format!("{flag}: a value"));
        match flag.as_str() {
            "--help" | "-h" => {
                return print(&format!("{}\n{}\n{}\n\n{DEVELOPMENT}\n", usage(), about::help(), crate::licence::NOTICE));
            }
            "--cut" => cut = Some(value()?),
            "--latest" if had.is_some() => return Err("--latest takes no value: FURFLE_LATEST says where it reads from".into()),
            "--latest" => latest = true,
            "--format" => format = Some(value()?),
            "--budget" => budget = value()?.parse().ok().filter(|n: &f64| *n > 0.0).ok_or("--budget: a number of MB")?,
            "--cache" => keep = value()?.parse().ok().filter(|n: &f64| *n >= 0.0).ok_or("--cache: a number of MB")?,
            "--param" => {
                params.push(param(&value()?).map_err(|e| format!("--param: {e}"))?);
            }
            // (One of several lines is a query, its first a comment.)
            f if f.starts_with("--") && !a.contains('\n') => return Err(format!("{f}?\n{}", usage())),
            _ => match &mut sql {
                None => sql = Some(a),
                // (.schema pois, with no quotes.)
                Some(s) if s.starts_with('.') => *s += &format!(" {a}"),
                Some(_) => return Err(usage()),
            },
        }
    }
    // (None, on a terminal: a prompt, for one after another.)
    let prompt = sql.is_none() && std::io::stdin().is_terminal() && std::io::stdout().is_terminal();
    let mut sql = if prompt { String::new() } else { sql.ok_or_else(usage)? };
    if sql == "-" {
        sql.clear();
        std::io::stdin().read_to_string(&mut sql).map_err(|e| e.to_string())?;
    }
    if let Some(said) = about::command(&sql) {
        return print(&said?);
    }
    let format = format.map(|f| Format::of(&f)).transpose()?;
    a_thread_a_core();
    let t = Instant::now();
    let latest: Vec<String> = match std::env::var("FURFLE_LATEST").ok().filter(|v| !v.is_empty()) {
        _ if !latest => Vec::new(),
        Some(v) => v.split(',').map(|d| d.trim().to_string()).collect(),
        None => vec![crate::live::LATEST.into()],
    };
    // (latest.json: which build they're over, and them. Else each is a layer.)
    let (mut layers, mut over, mut to) = (Vec::new(), None, None);
    for dir in &latest {
        if dir.starts_with("https://") || dir.starts_with("http://") {
            if latest.len() > 1 || cut.is_some() {
                return Err("--latest from the network is over the live planet, by itself".into());
            }
            over = Some(Over::At(dir.trim_end_matches('/').into()));
            continue;
        }
        let Ok(b) = std::fs::read(format!("{dir}/latest.json")) else {
            layers.push(Layer { host: Arc::new(Cut::open(dir)?), has: true, old: None });
            to = None;
            continue;
        };
        let said: Said = serde_json::from_slice(&b).map_err(|e| format!("{dir}/latest.json: {e}"))?;
        layers.extend(said.layers(&(Arc::new(Cut::layer(dir)) as Arc<dyn Host>), "")?);
        (over, to) = (Some(Over::Build([said.build, said.names])), Some(said.to));
    }
    let host: Arc<dyn Host> = match cut {
        Some(dir) => Arc::new(Cut::open(&dir)?),
        None => {
            let mut live = Live::open((budget * 1048576.0) as u64, (keep * 1048576.0) as u64, over)?;
            let said = live.said.take();
            let live: Arc<dyn Host> = Arc::new(live);
            if let Some((dir, said)) = said {
                layers = said.layers(&live, &dir)?;
                to = Some(said.to);
            }
            live
        }
    };
    let mut s = Session { engine: Sql::open_with(host.clone(), layers, to)?, host, params, format, was: None };
    if prompt {
        eprintln!("{}\n", crate::licence::NOTICE);
        // (Kept whatever --cache says: it's the person's, not the map data's.)
        return prompt::run(s, crate::live::state_dir().map(|d| d.join("history")));
    }
    s.ask(&sql, t)
}

/// What's asked of, and how it's answered: for one query, or a prompt's.
pub struct Session {
    pub engine: Sql,
    pub(crate) host: Arc<dyn Host>,
    pub params: Vec<(String, Value)>,
    /// None: a table on a terminal, else CSV.
    format: Option<Format>,
    /// What it was before \x.
    was: Option<Format>,
}
impl Session {
    pub fn format(&mut self, f: &str) -> Res<()> {
        self.format = Some(Format::of(f)?);
        Ok(())
    }
    /// Extended output, on or off (psql's \x): whether it's on now.
    pub fn extended(&mut self) -> bool {
        let on = self.format != Some(Format::Extended);
        if on {
            self.was = self.format.replace(Format::Extended);
        } else {
            self.format = self.was.take();
        }
        on
    }
    /// A parameter, as name=value.
    pub fn param(&mut self, p: &str) -> Res<()> {
        let (k, v) = param(p)?;
        self.params.retain(|(had, _)| *had != k);
        self.params.push((k, v));
        Ok(())
    }
    /// One query's rows, on stdout; how many, how long it took (since `t`) and any hints, on stderr.
    pub fn ask(&mut self, sql: &str, t: Instant) -> Res<()> {
        self.engine.begins();
        let engine = &self.engine;
        // (On a terminal, to be read; else for whatever reads it.)
        let wide = std::io::stdout().is_terminal().then(|| terminal_size::terminal_size().map_or(80, |s| s.0.0 as usize));
        let format = self.format.unwrap_or(if wide.is_some() { Format::Table } else { Format::Csv });
        engine.brief(shows(format, wide).map_or(0, |n| n + 1));
        let mut out = Printer::new(std::io::BufWriter::with_capacity(1 << 16, std::io::stdout().lock()), format, wide);
        // (Whether there were only nulls and 0s: a count of none.)
        let mut none = true;
        engine.each(sql, &self.params, &mut Seen(&mut out, &mut none))?;
        if !out.done()? {
            return Ok(());
        }
        let (rows, cut) = (out.rows, out.cut);
        drop(out);
        let read = engine.spent().map_or(String::new(), |s| said(&s));
        eprintln!("{} row{} · {:.2} s{read}", rows, if rows == 1 { "" } else { "s" }, t.elapsed().as_secs_f64());
        if cut {
            eprintln!("… is a value cut short: --format csv has all of each");
        }
        // (A cut has no budget to say it. Before the hints' own queries.)
        let slow = engine.spent().is_none() && t.elapsed().as_secs() >= SLOW && engine.asked().iter().any(|l| l.table == "pois" && l.key == "every kind");
        for note in engine.notes(sql, rows == 0 || rows == 1 && none) {
            eprintln!("{note}");
        }
        // (No rows, or a count of none.)
        if rows == 0 || rows == 1 && none {
            for hint in engine.nothing(sql) {
                eprintln!("{hint}");
            }
        }
        if slow {
            eprintln!("faster with a tag, if you want only some features: tags ->> 'amenity' is not null");
        }
        Ok(())
    }
}

/// What a query read, for its last line: " · 0.6 MB (0.4 MB live), 23 req (17 live)": its
/// bytes and requests in all, then the network's of them (the disk cache's reads count as
/// requests). Each piece once, for where it first came from.
fn said(s: &crate::host::Spent) -> String {
    // (An MB as --budget's and the site's are: 1,048,576 bytes.)
    let mb = |n: u64| if n == 0 { "0 MB".to_string() } else { format!("{:.1} MB", n as f64 / 1048576.0) };
    format!(" · {} ({} live), {} req ({} live)", mb(s.bytes + s.kept), mb(s.bytes), s.requests + s.kept_reads, s.requests)
}

#[cfg(test)]
mod said_tests {
    use super::said;
    use crate::host::Spent;
    #[test]
    fn says_the_network_and_the_cache_apart() {
        assert_eq!(said(&Spent { bytes: 400_000, requests: 17, kept: 200_000, kept_reads: 6 }), " · 0.6 MB (0.4 MB live), 23 req (17 live)");
        assert_eq!(said(&Spent { bytes: 0, requests: 0, kept: 700_000, kept_reads: 26 }), " · 0.7 MB (0 MB live), 26 req (0 live)");
        assert_eq!(said(&Spent { bytes: 40 << 20, requests: 1, kept: 0, kept_reads: 0 }), " · 40.0 MB (40.0 MB live), 1 req (1 live)");
    }
}
