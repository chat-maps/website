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
#[derive(Default)]
pub struct Log {
    pub lines: Vec<Line>,
    by: FxHashMap<(&'static str, String, Vec<String>, Vec<String>), usize>,
    /// The line of the read being begun: its cursor's to take.
    now: Option<usize>,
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
        self.now = Some(i);
    }
    pub fn take(&mut self) -> Option<usize> {
        self.now.take()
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
    let value = |t: &Tag| match &t.want { Want::Any => "*".into(), Want::Is(v) => v.clone(), Want::Part(v) => format!("~{v}") };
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
