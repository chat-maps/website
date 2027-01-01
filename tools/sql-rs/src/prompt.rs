// SPDX-License-Identifier: AGPL-3.0-only
//! furfle-sql with no query, on a terminal: a prompt, to ask one after another (#1217). What's been
//! read stays in memory, so the next is sooner.
use crate::cli::Session;
use crate::hints::{FUNCTIONS, TABLES};
use crate::{about, tagsql, Res};
use rustyline::completion::Completer;
use rustyline::error::ReadlineError;
use rustyline::validate::{ValidationContext, ValidationResult, Validator};
use rustyline::{Config, Context, Editor, Helper, Highlighter, Hinter};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::Arc;

const KEPT: usize = 1000;
const HELP: &str = "End a query with ; or an empty line. Ctrl-C stops one, Ctrl-D leaves.
  .tables, .schema [table], .functions          what there is
  .format table|extended|csv|tsv|json|geojson   how rows are printed
  \\x                                            extended, a line a column: on, or off again
  .param name=value                             a value for :name (.param: those there are)
  .budget MB                                    the most a query may read from the network (.budget: what it is)
  .quit
";

#[derive(Helper, Highlighter, Hinter)]
struct Typed {
    words: Vec<String>,
}
/// Whether what's typed is to be run: a command, or a query that's ended.
fn ended(s: &str) -> bool {
    let t = s.trim();
    t.is_empty() || t.starts_with(['.', '\\']) || is_quit(t) || s.trim_end_matches([' ', '\t']).ends_with('\n') || tagsql::tokens(s).last().is_some_and(|k| k.s == ";")
}
fn is_quit(s: &str) -> bool {
    ["quit", "exit", ".quit", ".exit"].contains(&s.trim().trim_end_matches(';').to_lowercase().as_str())
}
impl Validator for Typed {
    fn validate(&self, c: &mut ValidationContext) -> rustyline::Result<ValidationResult> {
        Ok(if ended(c.input()) { ValidationResult::Valid(None) } else { ValidationResult::Incomplete })
    }
}
/// The word being typed: where it starts, and those it may be.
fn may_be<'a>(words: &'a [String], line: &str, at: usize) -> (usize, Vec<&'a String>) {
    let start = line[..at].rfind(|c: char| !(c.is_alphanumeric() || c == '_' || c == '.')).map_or(0, |i| i + line[i..].chars().next().map_or(1, char::len_utf8));
    // (p.na: na. But .ta, a command, is all of it.)
    let start = line[start..at].rfind('.').filter(|&i| i > 0 || !line[..start].trim().is_empty()).map_or(start, |i| start + i + 1);
    let typed = line[start..at].to_lowercase();
    (start, words.iter().filter(|w| !typed.is_empty() && w.starts_with(&typed)).collect())
}
impl Completer for Typed {
    type Candidate = String;
    fn complete(&self, line: &str, at: usize, _: &Context<'_>) -> rustyline::Result<(usize, Vec<String>)> {
        let (start, l) = may_be(&self.words, line, at);
        Ok((start, l.into_iter().cloned().collect()))
    }
}
fn words(columns: Vec<String>) -> Vec<String> {
    let mut l: Vec<String> = TABLES.iter().map(|t| t.to_string()).chain(columns).chain(FUNCTIONS.iter().map(|f| format!("{}(", f.0))).collect();
    l.extend(["select", "from", "where", "group by", "order by", "limit", "count(*)", "distinct", "join", "and", "not", "is not null", ".tables", ".schema", ".functions", ".format", ".param", ".budget", ".help", ".quit"].map(String::from));
    l.sort_unstable();
    l.dedup();
    l
}

/// Asks, and answers, till there's no more. (history: the file it's kept in, if it is.)
pub fn run(mut s: Session, history: Option<PathBuf>) -> Res<()> {
    let say = |e: ReadlineError| e.to_string();
    let config = Config::builder().max_history_size(KEPT).map_err(say)?.history_ignore_space(true).auto_add_history(true).build();
    let mut ed: Editor<Typed, _> = Editor::with_config(config).map_err(say)?;
    ed.set_helper(Some(Typed { words: words(s.engine.column_names()) }));
    if let Some(h) = &history {
        let _ = ed.load_history(h);
    }
    // (Ctrl-C while a query runs: it's stopped, at its next row. Again, sooner than that: the program is.)
    let stops = Arc::new(AtomicUsize::new(0));
    let (pressed, stop) = (stops.clone(), s.engine.stopper());
    ctrlc::set_handler(move || {
        if pressed.fetch_add(1, Relaxed) > 0 {
            std::process::exit(130);
        }
        stop.interrupt();
    }).map_err(|e| e.to_string())?;
    // (As psql does. The version: furfle's, of its User-Agent.)
    let version = crate::live::AGENT.get().and_then(|a| a.split_once(' ')).map(|a| a.1);
    eprintln!("{}\n\nType \".help\" for help", version.map_or("furfle-sql".into(), |v| format!("furfle ({v})")));
    loop {
        let sql = match ed.readline("sql> ") {
            Ok(l) => l,
            Err(ReadlineError::Interrupted) => continue,
            Err(ReadlineError::Eof) => return Ok(()),
            Err(e) => return Err(e.to_string()),
        };
        if let Some(h) = &history {
            let _ = crate::live::make_dir(h);
            let _ = ed.append_history(h);
        }
        if sql.trim().trim_matches(';').trim().is_empty() {
            continue;
        }
        if is_quit(&sql) {
            return Ok(());
        }
        stops.store(0, Relaxed);
        if let Err(e) = said(&mut s, &sql) {
            eprintln!("{}", with_budget(&e));
        }
    }
}
/// An error that's over budget, at a prompt: a budget it might take, to say so (.budget 50). Not
/// for a query that reads the whole planet, which no budget is for.
fn with_budget(e: &str) -> String {
    let Some(at) = e.strip_prefix("over budget: this query needs at least ") else { return e.into() };
    let (n, unit) = at.split_once(' ').unwrap_or((at, ""));
    let Ok(n) = n.parse::<f64>() else { return e.into() };
    // (What it needs "at least": it often reads more, so twice that, at a round number.)
    let mb = if unit.starts_with("kB") { n / 1024.0 } else { n } * 2.0;
    let round = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000].into_iter().find(|&r| r as f64 >= mb).unwrap_or(10000);
    format!("{}. Or a bigger budget: .budget {round}", e.trim_end_matches('.'))
}
/// .budget: what it is; .budget MB: what it's to be, for the queries after.
fn budget(s: &Session, mb: &str) -> Res<()> {
    let shown = |b: u64| crate::live::mb(b);
    if mb.is_empty() {
        return match s.host.budget() {
            Some(b) => { println!("The budget is {}: the most a query may read from the network", shown(b)); Ok(()) }
            None => Err("This reads a region's cut, on disk here: it has no budget".into()),
        };
    }
    let n: f64 = mb.trim_end_matches(|c: char| c.eq_ignore_ascii_case(&'b') || c.eq_ignore_ascii_case(&'m')).trim().parse().ok().filter(|n: &f64| *n > 0.0 && n.is_finite()).ok_or(format!("{mb}? .budget takes a number of MB: .budget 100"))?;
    let bytes = (n * 1048576.0) as u64;
    if !s.host.set_budget(bytes) {
        return Err("This reads a region's cut, on disk here: it has no budget".into());
    }
    println!("The budget is {}, from the next query on", shown(bytes));
    Ok(())
}
fn said(s: &mut Session, sql: &str) -> Res<()> {
    let t = sql.trim().trim_end_matches(';').trim();
    let (word, rest) = t.split_once(char::is_whitespace).map_or((t, ""), |(w, r)| (w, r.trim()));
    match word {
        ".format" => s.format(rest),
        "\\x" if rest.is_empty() => {
            eprintln!("Extended output is {}", if s.extended() { "on" } else { "off" });
            Ok(())
        }
        w if w.starts_with('\\') => Err(format!("{t}? There's only \\x: .help for the rest")),
        ".param" if rest.is_empty() => {
            s.params.iter().for_each(|(k, v)| println!(":{k} = {}", crate::printed::shown(v)));
            Ok(())
        }
        ".param" => s.param(rest),
        ".budget" => budget(s, rest),
        ".help" => {
            print!("{HELP}");
            Ok(())
        }
        _ => match about::command(sql) {
            Some(said) => { print!("{}", said?); Ok(()) }
            None => s.ask(sql, std::time::Instant::now()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_query_ends_at_its_semicolon_or_an_empty_line() {
        for s in ["", " ", "select 1;", "select 1; -- done", ".tables", "\\x", "quit", "Exit;", "select 1\n", "select 1\n  "] {
            assert!(ended(s), "{s:?}");
        }
        for s in ["select 1", "select ';'", "select 1 -- ;", "select 1\nfrom pois"] {
            assert!(!ended(s), "{s:?}");
        }
    }
    #[test]
    fn a_word_is_finished() {
        let w = words(vec!["popularity".into(), "name".into()]);
        let l = |s: &str| { let (at, l) = may_be(&w, s, s.len()); (at, l.into_iter().map(String::as_str).collect::<Vec<_>>()) };
        assert_eq!(l("select popu"), (7, vec!["popularity"]));
        assert_eq!(l("select p.na"), (9, vec!["name"]));
        assert_eq!(l("select dw"), (7, vec!["dwithin("]));
        assert_eq!(l(".ta"), (0, vec![".tables"]));
        assert_eq!(l("select 'é' WHE"), (12, vec!["where"]));
        assert_eq!(l("select ").1.len(), 0);
    }
}

#[cfg(test)]
mod budget_tests {
    use super::with_budget;
    #[test]
    fn says_a_budget_to_try() {
        let e = "over budget: this query needs at least 11 MB, over its 5.0 MB budget. Add a tag (tags ->> 'amenity' = 'cafe'), or a smaller box";
        assert!(with_budget(e).ends_with("or a smaller box. Or a bigger budget: .budget 50"), "{}", with_budget(e));
        assert!(with_budget("over budget: this query needs at least 600 kB, over its 0.5 MB budget").ends_with(".budget 10"));
        let planet = "over budget: with no tag and no box, this query reads the whole planet, over 5.0 MB. Add a tag";
        assert_eq!(with_budget(planet), planet);
        assert_eq!(with_budget("no such column: x"), "no such column: x");
    }
}
