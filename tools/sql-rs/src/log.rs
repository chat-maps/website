// SPDX-License-Identifier: AGPL-3.0-only
//! What each table was asked in a query, for the page's Details: by what, where, how many
//! rows it gave, and how many times.
use crate::tiles::{Tag, Want};
use rustc_hash::FxHashMap;

/// (A join that asks for something else each time: so many lines of a table's, then one for the rest.)
const LINES: usize = 20;

#[derive(serde::Serialize, Clone, Default)]
pub struct Line {
    pub table: &'static str,
    pub key: String,
    pub places: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub crossing: Vec<String>,
    pub rows: u64,
    pub times: u64,
}
/// What became of a huge shape a query asked for: the later, the more it was good for.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Fate {
    /// Its read failed: over the budget, say.
    Needed,
    /// Read, and didn't match.
    Missed,
    Used,
}
/// So many of the biggest huge shapes are named.
const NAMED: usize = 3;
/// The huge shapes of a fate: how many, their bytes, and the biggest's names and bytes.
#[derive(serde::Serialize, Default, Debug, PartialEq)]
pub struct Shapes {
    pub n: usize,
    pub bytes: u64,
    pub top: Vec<(String, u64)>,
}
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct AllShapes {
    pub needed: Shapes,
    pub missed: Shapes,
    pub used: Shapes,
}

#[derive(Default)]
pub struct Log {
    pub lines: Vec<Line>,
    /// The huge shapes asked for, by where they are: bytes, whose, and what became of each.
    /// (Bytes: of runs of it, runs.rs, and then of all of it, if it was read whole too.)
    shapes: FxHashMap<u64, ([u64; 2], String, Fate)>,
    by: FxHashMap<(&'static str, String, Vec<String>, Vec<String>), usize>,
    /// The line of the read being begun: its cursor's to take.
    now: Option<usize>,
    /// The lines added to since a part of a read began (Engine::tries). None: none has.
    pub said: Option<Vec<usize>>,
}
impl Log {
    pub fn asked(&mut self, table: &'static str, key: String, places: Vec<String>, crossing: Vec<String>) {
        let mut k = (table, key, places, crossing);
        if !self.by.contains_key(&k) && self.by.keys().filter(|k| k.0 == table).count() >= LINES {
            k = (table, "others".into(), Vec::new(), Vec::new());
        }
        let lines = &mut self.lines;
        let i = *self.by.entry(k).or_insert_with_key(|k| {
            lines.push(Line { table, key: k.1.clone(), places: k.2.clone(), crossing: k.3.clone(), rows: 0, times: 0 });
            lines.len() - 1
        });
        self.lines[i].times += 1;
        if let Some(s) = &mut self.said {
            s.push(i);
        }
        self.now = Some(i);
    }
    /// What's been said since a part of a read began, unsaid: it's to be said again.
    pub fn unsay(&mut self) {
        for i in self.said.take().unwrap_or_default() {
            self.lines[i].times -= 1;
        }
    }
    pub fn take(&mut self) -> Option<usize> {
        self.now.take()
    }
    /// A huge shape asked for. (One two features have is one: whose, the one it was most good for.)
    pub fn shape(&mut self, at: u64, bytes: u64, name: impl Fn() -> String, fate: Fate) {
        self.read(at, name, fate)[1] = bytes;
    }
    /// So much of one read, and not all of it.
    pub fn some_of(&mut self, at: u64, bytes: u64, name: impl Fn() -> String, fate: Fate) {
        self.read(at, name, fate)[0] += bytes;
    }
    fn read(&mut self, at: u64, name: impl Fn() -> String, fate: Fate) -> &mut [u64; 2] {
        let had = self.shapes.entry(at).or_insert_with(|| ([0; 2], name(), fate));
        if fate > had.2 {
            (had.1, had.2) = (name(), fate);
        }
        &mut had.0
    }
    /// One that was good for something, if this query read it.
    pub fn used(&mut self, at: u64, name: impl Fn() -> String) {
        if let Some(had) = self.shapes.get_mut(&at).filter(|h| h.2 == Fate::Missed) {
            (had.1, had.2) = (name(), Fate::Used);
        }
    }
    pub fn shapes(&self) -> AllShapes {
        let of = |fate| {
            let mut all: Vec<_> = self.shapes.values().filter(|s| s.2 == fate).map(|s| (s.0[0] + s.0[1], &s.1)).collect();
            all.sort_unstable_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(b.1)));
            Shapes { n: all.len(), bytes: all.iter().map(|s| s.0).sum(), top: all.iter().take(NAMED).map(|s| (s.1.clone(), s.0)).collect() }
        };
        AllShapes { needed: of(Fate::Needed), missed: of(Fate::Missed), used: of(Fate::Used) }
    }
    /// Rows a read of a line's gave.
    pub fn gave(&mut self, line: usize, rows: u64) {
        if let Some(l) = self.lines.get_mut(line) {
            l.rows += rows;
        }
    }
}

/// Tags as a line says them: those of each read (an in's: one a value).
pub fn key_of(each: &[(Vec<Tag>, Option<String>)]) -> String {
    let value = |t: &Tag| match &t.want { Want::Any => "*".into(), Want::Is(v) => v.clone(), Want::Part(v) => format!("~{v}"), Want::Folded(v) => format!("^{v}") };
    let one = |t: &Tag| format!("{}={}", t.key, value(t));
    let Some((first, _)) = each.first() else { return "nothing".into() };
    // (A key's any value, beside one of its values: said already.)
    let more = |i: usize| match first[i].want {
        Want::Any => !first.iter().enumerate().any(|(j, t)| t.key == first[i].key && (j > i || t.want != Want::Any)),
        _ => !first[i + 1..].contains(&first[i]),
    };
    let mut said: Vec<String> = (0..first.len()).filter(|&i| more(i)).map(|i| one(&first[i])).collect();
    // (An in's value: the last.)
    if let (true, Some(last)) = (each.len() > 1, said.last_mut()) {
        for (tags, _) in &each[1..] {
            let (t, was) = (&tags[tags.len() - 1], &first[first.len() - 1]);
            *last += &format!(", {}", if t.key == was.key { value(t) } else { one(t) });
        }
    }
    if said.is_empty() { "every kind".into() } else { said.join(" and ") }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn key(each: &[&[&str]]) -> String {
        key_of(&each.iter().map(|t| (t.iter().map(|s| Tag::parse(s)).collect(), None)).collect::<Vec<_>>())
    }
    #[test]
    fn tags_as_said() {
        assert_eq!(key(&[&[]]), "every kind");
        assert_eq!(key(&[]), "nothing");
        assert_eq!(key(&[&["highway"]]), "highway=*");
        assert_eq!(key(&[&["outdoor_seating=yes", "amenity=cafe"]]), "outdoor_seating=yes and amenity=cafe");
        assert_eq!(key(&[&["highway=*", "highway=primary"], &["highway=*", "highway=trunk"]]), "highway=primary, trunk");
        assert_eq!(key(&[&["highway", "highway"]]), "highway=*");
        assert_eq!(key(&[&["a=b", "a=b"]]), "a=b");
        assert_eq!(key(&[&["leisure=park"], &["natural=wood"]]), "leisure=park, natural=wood");
    }
    #[test]
    fn huge_shapes_by_what_became_of_them() {
        let mut l = Log::default();
        for (at, n, name) in [(1, 10, "a"), (2, 40, "b"), (3, 30, "c"), (4, 20, "d"), (5, 50, "e")] {
            l.shape(at, n, || name.into(), Fate::Missed);
        }
        // (Another feature's too, that matches; one that no read of this query's was of: not said.)
        l.used(5, || "f".into());
        l.used(9, || "g".into());
        l.shape(5, 50, || "e".into(), Fate::Missed);
        l.shape(7, 70, || "h".into(), Fate::Needed);
        let said = |n, bytes, top: &[(&str, u64)]| Shapes { n, bytes, top: top.iter().map(|t| (t.0.into(), t.1)).collect() };
        assert_eq!(l.shapes(), AllShapes { needed: said(1, 70, &[("h", 70)]), missed: said(4, 100, &[("b", 40), ("c", 30), ("d", 20)]), used: said(1, 50, &[("f", 50)]) });
    }
    #[test]
    fn the_same_asked_again_is_one_line_and_too_many_are_one() {
        let mut l = Log::default();
        for _ in 0..3 {
            l.asked("pois", "a=b".into(), Vec::new(), Vec::new());
            let line = l.take().unwrap();
            l.gave(line, 2);
        }
        assert_eq!((l.lines.len(), l.lines[0].rows, l.lines[0].times), (1, 6, 3));
        assert_eq!(l.take(), None);
        for i in 0..100 {
            l.asked("names", i.to_string(), Vec::new(), Vec::new());
        }
        // (pois', the names' first, and one for the rest.)
        assert_eq!(l.lines.len(), 1 + LINES + 1);
        assert_eq!((l.lines[LINES + 1].key.as_str(), l.lines[LINES + 1].times), ("others", 100 - LINES as u64));
    }
}
