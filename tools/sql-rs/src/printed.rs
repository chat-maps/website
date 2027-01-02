// SPDX-License-Identifier: AGPL-3.0-only
//! A result's rows, printed as they come (#1219): CSV, TSV, JSON, a table lined up (#1215), or
//! extended, a line a column (#1334).
//! GeoJSON's all at once, once it's known which column has the shapes.
use crate::{Answer, Res, Rows};
use rusqlite::types::Value;
use std::io::Write;
use std::time::{Duration, Instant};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Format { Csv, Tsv, Json, Geojson, Table, Extended }
impl Format {
    pub fn of(s: &str) -> Res<Format> {
        Ok(match s {
            "csv" => Format::Csv,
            "tsv" => Format::Tsv,
            "json" => Format::Json,
            "geojson" => Format::Geojson,
            "table" => Format::Table,
            "extended" => Format::Extended,
            f => return Err(format!("--format: table, extended, csv, tsv, json or geojson, not {f}")),
        })
    }
}

/// How many rows a table's columns are made wide enough for.
const MEASURED: usize = 1000;
/// The least a column is cut to: an OSM id's width.
const LEAST: usize = 12;
const GAP: usize = 2;
/// What's printed waits no longer than this for more.
const WAIT: Duration = Duration::from_millis(100);

/// The most lines of a value that extended output shows on a terminal.
const LINES: usize = 4;

/// How much of a value a terminal this wide could show, in letters (some take no width). None: all of it.
pub fn shows(format: Format, wide: Option<usize>) -> Option<usize> {
    match format {
        Format::Table => wide.map(|w| 4 * (w + LEAST)),
        Format::Extended => wide.map(|w| 4 * LINES * (w + LEAST)),
        _ => None,
    }
}

pub struct Printer<W: Write> {
    to: W,
    format: Format,
    /// A terminal's width, in letters: a table's cut to it.
    wide: Option<usize>,
    columns: Vec<String>,
    /// GeoJSON's rows, or a table's first.
    held: Vec<Vec<Value>>,
    /// A table's columns' widths, and which are numbers, once measured.
    cols: Option<Vec<(usize, bool)>>,
    headed: bool,
    pub rows: usize,
    /// Whether a value was cut short.
    pub cut: bool,
    flushed: Instant,
    /// Why it stopped: a pipe shut at its other end is no error.
    failed: Option<std::io::Error>,
}

impl<W: Write> Rows for Printer<W> {
    fn columns(&mut self, columns: &[String]) {
        self.columns = columns.to_vec();
        (self.held, self.cols, self.headed, self.rows) = (Vec::new(), None, false, 0);
    }
    fn row(&mut self, mut r: Vec<Value>) -> bool {
        self.rows += 1;
        // (No more of a value than could be shown: a country's shape is megabytes.)
        // (Extended: once it's known whether it's tags.)
        if let (Format::Table, Some(most)) = (self.format, shows(self.format, self.wide)) {
            for v in &mut r {
                if let Value::Text(s) = v {
                    if let Some((at, _)) = s.char_indices().nth(most) {
                        *s = s[..at].into();
                    }
                }
            }
        }
        if self.format == Format::Geojson || self.format == Format::Table && self.cols.is_none() {
            self.held.push(r);
            if self.format == Format::Table && self.held.len() >= MEASURED {
                self.measured();
            }
        } else {
            self.head();
            let l = self.line(&r);
            self.put(&l);
        }
        self.failed.is_none()
    }
}
impl<W: Write> Printer<W> {
    pub fn new(to: W, format: Format, wide: Option<usize>) -> Self {
        Printer { to, format, wide, columns: Vec::new(), held: Vec::new(), cols: None, headed: false, rows: 0, cut: false, flushed: Instant::now(), failed: None }
    }
    /// The rest of it. False: whoever was reading it stopped (head).
    pub fn done(&mut self) -> Res<bool> {
        match self.format {
            Format::Geojson => {
                let a = Answer { columns: self.columns.clone(), rows: std::mem::take(&mut self.held), outlines: Vec::new() };
                let s = geojson(&a)?;
                self.put(&s);
            }
            Format::Table if self.cols.is_none() => self.measured(),
            _ => self.head(),
        }
        if self.failed.is_none() {
            self.failed = self.to.flush().err();
        }
        match self.failed.take() {
            None => Ok(true),
            Some(e) if e.kind() == std::io::ErrorKind::BrokenPipe => Ok(false),
            Some(e) => Err(e.to_string()),
        }
    }
    fn put(&mut self, s: &str) {
        if self.failed.is_some() {
            return;
        }
        let mut r = self.to.write_all(s.as_bytes());
        if r.is_ok() && self.flushed.elapsed() > WAIT {
            r = self.to.flush();
            self.flushed = Instant::now();
        }
        self.failed = r.err();
    }
    fn head(&mut self) {
        if self.headed {
            return;
        }
        self.headed = true;
        // (A statement that gives no rows, create, has no columns.)
        let names: Vec<Value> = self.columns.iter().cloned().map(Value::Text).collect();
        let s = match self.format {
            Format::Csv | Format::Tsv => self.line(&names),
            Format::Table if !names.is_empty() => {
                let under = self.cols.iter().flatten().map(|c| "─".repeat(c.0)).collect::<Vec<_>>().join(&" ".repeat(GAP));
                self.line(&names) + &under + "\n"
            }
            _ => return,
        };
        self.put(&s);
    }
    fn line(&mut self, r: &[Value]) -> String {
        match self.format {
            Format::Csv => csv(r),
            Format::Tsv => tsv(r),
            Format::Json => json(&self.columns, r),
            Format::Geojson => String::new(),
            Format::Extended => self.extended(r),
            Format::Table => {
                let mut out = String::new();
                for (v, &(wide, number)) in r.iter().zip(self.cols.iter().flatten()) {
                    let s = plain(v);
                    let n = s.width();
                    if n > wide {
                        self.cut = true;
                        let (s, n) = short(&s, wide);
                        out += &s;
                        out += &" ".repeat(wide - n + GAP);
                    } else if number {
                        out += &" ".repeat(wide - n);
                        out += &s;
                        out += &" ".repeat(GAP);
                    } else {
                        out += &s;
                        out += &" ".repeat(wide - n + GAP);
                    }
                }
                out.truncate(out.trim_end_matches(' ').len());
                out + "\n"
            }
        }
    }
    /// A row, a line a column: its name, and its value over a few lines if it's long; tags one a line.
    fn extended(&mut self, r: &[Value]) -> String {
        // (Names, of expressions, may be long: no more than half the terminal.)
        let names: Vec<String> = self.columns.iter().map(|c| plain(&Value::Text(c.clone()))).collect();
        let most = self.wide.map_or(usize::MAX, |w| (w / 2).max(LEAST));
        let left = names.iter().map(|n| n.width()).max().unwrap_or(0).min(most);
        let wide = self.wide.map(|w| w.saturating_sub(left + 3).max(LEAST));
        let letters = shows(self.format, self.wide);
        let title = format!("─[ {} ]", self.rows);
        let mut out = title.clone() + &"─".repeat(self.wide.unwrap_or(left + 3 + LEAST).saturating_sub(title.width())) + "\n";
        for (name, v) in names.iter().zip(r) {
            let mut lines = Vec::new();
            match tags(v) {
                Some(l) => for (k, v) in l {
                    self.cut |= folded(&mut lines, &format!("{k}={v}"), wide, letters, "  ");
                },
                None => self.cut |= folded(&mut lines, &shown(v), wide, letters, ""),
            }
            let (name, n) = if name.width() > left { short(name, left) } else { (name.clone(), name.width()) };
            for (i, l) in lines.iter().enumerate() {
                let name = if i == 0 { name.clone() + &" ".repeat(left - n) } else { " ".repeat(left) };
                out += format!("{name} │ {l}").trim_end_matches(' ');
                out.push('\n');
            }
        }
        out
    }
    /// A table's columns' widths, by the rows it has so far, and those rows.
    fn measured(&mut self) {
        let rows = std::mem::take(&mut self.held);
        let mut cols: Vec<(usize, bool)> = self.columns.iter().enumerate().map(|(i, c)| {
            let all = || rows.iter().map(|r| &r[i]);
            let number = all().any(|v| *v != Value::Null) && all().all(|v| matches!(v, Value::Null | Value::Integer(_) | Value::Real(_)));
            (all().map(|v| plain(v).width()).chain([plain(&Value::Text(c.clone())).width()]).max().unwrap_or(0), number)
        }).collect();
        if let Some(wide) = self.wide {
            let gaps = GAP * cols.len().saturating_sub(1);
            let total = |most: usize| gaps + cols.iter().map(|c| c.0.min(most)).sum::<usize>();
            // (The widest are cut, as far as is needed. Too many columns: the lines wrap.)
            let widest = cols.iter().map(|c| c.0).max().unwrap_or(0);
            let most = (LEAST..=widest).rev().find(|&m| total(m) <= wide).unwrap_or(LEAST);
            cols.iter_mut().for_each(|c| c.0 = c.0.min(most));
        }
        self.cols = Some(cols);
        self.head();
        for r in &rows {
            let l = self.line(r);
            self.put(&l);
        }
    }
}

/// A feature's tags, in their order, if that's what a value is: a JSON object of only texts.
fn tags(v: &Value) -> Option<Vec<(String, String)>> {
    struct Texts(Vec<(String, String)>);
    impl<'de> serde::Deserialize<'de> for Texts {
        fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
            struct Each;
            impl<'de> serde::de::Visitor<'de> for Each {
                type Value = Texts;
                fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                    f.write_str("texts by name")
                }
                fn visit_map<A: serde::de::MapAccess<'de>>(self, mut m: A) -> Result<Texts, A::Error> {
                    let mut l = Vec::new();
                    while let Some(e) = m.next_entry()? {
                        l.push(e);
                    }
                    Ok(Texts(l))
                }
            }
            // (A shape's no further than its coordinates.)
            d.deserialize_map(Each)
        }
    }
    match v {
        Value::Text(s) if s.starts_with('{') => serde_json::from_str::<Texts>(s).ok().map(|t| t.0).filter(|l| !l.is_empty()),
        _ => None,
    }
}
/// A value over as many lines this wide as it needs, or the most there may be, with a … after:
/// whether it was cut so. `after`: before each line but its first.
fn folded(to: &mut Vec<String>, s: &str, wide: Option<usize>, letters: Option<usize>, after: &str) -> bool {
    let end = letters.and_then(|n| s.char_indices().nth(n)).map(|(at, _)| at);
    let s = plain(&Value::Text(s[..end.unwrap_or(s.len())].into()));
    let Some(wide) = wide else {
        to.push(s);
        return false;
    };
    let (first, mut line, mut n) = (to.len(), String::new(), 0);
    let mut cut = end.is_some();
    for c in s.chars() {
        let w = c.width().unwrap_or(0);
        if n + w > wide {
            if to.len() - first + 1 == LINES {
                cut = true;
                break;
            }
            to.push(std::mem::replace(&mut line, after.into()));
            n = after.width();
        }
        line.push(c);
        n += w;
    }
    if cut {
        while line.width() + 1 > wide {
            line.pop();
        }
        line.push('…');
    }
    to.push(line);
    cut
}
/// A value in a table: on one line, and with nothing a terminal would act on.
fn plain(v: &Value) -> String {
    let s = shown(v);
    if s.contains(char::is_control) { s.replace("\r\n", " ").replace(char::is_control, " ") } else { s }
}
/// As much of it as fits, with a … after; and its width.
fn short(s: &str, wide: usize) -> (String, usize) {
    let mut out = String::new();
    for c in s.chars() {
        out.push(c);
        if out.width() > wide.saturating_sub(1) {
            out.pop();
            break;
        }
    }
    out.push('…');
    let n = out.width();
    (out, n)
}
pub fn shown(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Integer(n) => n.to_string(),
        Value::Real(n) => ryu_js::Buffer::new().format(*n).into(),
        Value::Text(s) => s.clone(),
        Value::Blob(b) => b.iter().map(u8::to_string).collect::<Vec<_>>().join(","),
    }
}
fn csv(r: &[Value]) -> String {
    let field = |s: String| if s.contains([',', '"', '\r', '\n']) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s };
    r.iter().map(|v| field(shown(v))).collect::<Vec<_>>().join(",") + "\r\n"
}
/// (No quotes: a tab or a line's end in a value is a space, so a row is always a line, and its
/// columns are what cut, awk and sort take them for.)
fn tsv(r: &[Value]) -> String {
    r.iter().map(|v| shown(v).replace("\r\n", " ").replace(['\t', '\r', '\n'], " ")).collect::<Vec<_>>().join("\t") + "\n"
}
fn json(columns: &[String], r: &[Value]) -> String {
    let quoted = |s: &str| serde_json::to_string(s).unwrap_or_default();
    // (A name twice: once, its last value, as a JS object has it.)
    let mut each: Vec<(&str, String)> = Vec::new();
    for (c, v) in columns.iter().zip(r) {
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
    let mut out = format!("{{\"type\":\"FeatureCollection\",\"credits\":{},\"features\":[", crate::licence::CREDITS);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn printed(format: Format, wide: Option<usize>, columns: &[&str], rows: Vec<Vec<Value>>) -> (String, bool) {
        let mut out = Vec::new();
        let mut p = Printer::new(&mut out, format, wide);
        p.columns(&columns.iter().map(|c| c.to_string()).collect::<Vec<_>>());
        assert!(rows.into_iter().all(|r| p.row(r)));
        assert!(p.done().unwrap());
        let cut = p.cut;
        (String::from_utf8(out).unwrap(), cut)
    }
    fn t(s: &str) -> Value {
        Value::Text(s.into())
    }

    #[test]
    fn a_table_is_lined_up_and_cut_to_the_terminal() {
        let rows = || vec![vec![t("n1"), t("東京タワー"), Value::Integer(5)], vec![t("w12345"), t("a\n\u{1b}[31mb"), Value::Null], vec![t("r7"), Value::Null, Value::Real(12.5)]];
        let cols = ["osm", "name", "n"];
        assert_eq!(printed(Format::Table, None, &cols, rows()), ("osm     name           n\n──────  ──────────  ────\nn1      東京タワー     5\nw12345  a  [31mb\nr7                  12.5\n".into(), false));
        let (s, cut) = printed(Format::Table, Some(40), &["osm", "tags"], vec![vec![t("w1234567890"), t(&"東".repeat(50))]]);
        assert!(cut && s.lines().all(|l| l.width() <= 40) && s.contains("w1234567890  東") && s.contains("東…"), "{s}");
        let (s, cut) = printed(Format::Table, Some(40), &["x"], vec![vec![t(&"é".repeat(1 << 20))]]);
        assert!(cut && s.ends_with(&format!("\n{}…\n", "é".repeat(39))));
        // (Past those measured, a wider value is cut to what was.)
        let many: Vec<_> = (0..MEASURED + 5).map(|i| vec![t(if i < MEASURED { "ab" } else { "abcdef" })]).collect();
        let (s, cut) = printed(Format::Table, None, &["x"], many);
        assert!(cut && s.lines().count() == MEASURED + 7 && s.ends_with("a…\n"));
        assert_eq!(printed(Format::Table, Some(40), &["x"], vec![]).0, "x\n─\n");
        assert_eq!(printed(Format::Table, None, &[], vec![]).0, "");
    }
    #[test]
    fn extended_is_a_line_a_column() {
        let point = "{\"type\":\"Point\",\"coordinates\":[1,2]}";
        let rows = || vec![
            vec![t("東京\n\u{1b}[31m"), t("{\"type\":\"route\",\"b\":\"x \\\"y\\\"\",\"a\":\"1\\n2\"}"), t(point), Value::Null],
            vec![Value::Real(0.5), t("{}"), t("{\"a\":1}"), t("{no")],
        ];
        let cols = ["name", "tags", "geom", "x"];
        let (s, cut) = printed(Format::Extended, None, &cols, rows());
        assert_eq!(s, format!("─[ 1 ]─────────────\nname │ 東京  [31m\ntags │ type=route\n     │ b=x \"y\"\n     │ a=1 2\ngeom │ {point}\nx    │\n─[ 2 ]─────────────\nname │ 0.5\ntags │ {{}}\ngeom │ {{\"a\":1}}\nx    │ {{no\n"));
        assert!(!cut);
        assert_eq!(printed(Format::Extended, None, &cols, vec![]).0, "");
        assert_eq!(printed(Format::Extended, None, &[], vec![]).0, "");
    }
    #[test]
    fn extended_folds_what_is_long() {
        // (A terminal of 21: 16 for a value, after "x  │ ".)
        let of = |v: &str| printed(Format::Extended, Some(21), &["x", "yy"], vec![vec![t(v), t("z")]]);
        let title = format!("─[ 1 ]{}\n", "─".repeat(15));
        assert_eq!(of(&"a".repeat(16)), (format!("{title}x  │ {}\nyy │ z\n", "a".repeat(16)), false));
        assert_eq!(of(&"a".repeat(18)), (format!("{title}x  │ {}\n   │ aa\nyy │ z\n", "a".repeat(16)), false));
        // (All four lines full, and one letter more.)
        assert!(!of(&"a".repeat(64)).1);
        for v in ["a".repeat(65), "é".repeat(1 << 20), "東".repeat(500), "e\u{301}".repeat(5000)] {
            let (s, cut) = of(&v);
            assert!(cut && s.lines().count() == 6 && s.lines().all(|l| l.width() <= 21) && s.contains("…\nyy"), "{s}");
        }
        // Tags are all there, each folded by itself.
        let (s, cut) = of(&format!("{{\"k\":\"{}\",{}}}", "v".repeat(20), (0..50).map(|i| format!("\"n{i}\":\"1\"")).collect::<Vec<_>>().join(",")));
        assert!(!cut && s.starts_with(&format!("{title}x  │ k={}\n   │   {}\n   │ n0=1\n", "v".repeat(14), "v".repeat(6))) && s.contains("n49=1"), "{s}");
        // A name's no more than half of it.
        let (s, cut) = printed(Format::Extended, Some(40), &[&"n".repeat(99)], vec![vec![t("z")]]);
        assert!(!cut && s.ends_with(&format!("\n{}… │ z\n", "n".repeat(19))), "{s}");
    }
    #[test]
    fn a_line_a_row() {
        let rows = || vec![vec![t("a,b"), Value::Null], vec![t("c\td"), Value::Integer(2)]];
        assert_eq!(printed(Format::Csv, None, &["x", "y"], rows()).0, "x,y\r\n\"a,b\",\r\nc\td,2\r\n");
        assert_eq!(printed(Format::Tsv, None, &["x", "y"], rows()).0, "x\ty\na,b\t\nc d\t2\n");
        assert_eq!(printed(Format::Json, None, &["x", "x"], rows()).0, "{\"x\":null}\n{\"x\":2}\n");
        assert_eq!(printed(Format::Csv, None, &["x"], vec![]).0, "x\r\n");
        assert_eq!(printed(Format::Json, None, &["x"], vec![]).0, "");
    }
    #[test]
    fn a_pipe_shut_stops_it() {
        struct Shut;
        impl Write for Shut {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let mut p = Printer::new(Shut, Format::Csv, None);
        p.columns(&["x".into()]);
        assert!(!p.row(vec![Value::Null]) && !p.done().unwrap());
    }
}
