// SPDX-License-Identifier: AGPL-3.0-only
//! furfle-sql as a script runs it: what it prints, and its errors. (Its answers from the map's
//! data: compare.mjs.) On an empty cut: nothing read, and no network.
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::OnceLock;

/// Its exit code, stdout and stderr.
fn run(args: &[&str], stdin: &str) -> (i32, String, String) {
    static CUT: OnceLock<PathBuf> = OnceLock::new();
    let cut = CUT.get_or_init(|| {
        let cut = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("empty-cut");
        std::fs::create_dir_all(&cut).unwrap();
        std::fs::write(cut.join("region.json"), "{\"files\":{}}").unwrap();
        cut
    });
    let mut p = Command::new(env!("CARGO_BIN_EXE_furfle-sql")).arg("--cut").arg(cut).args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    let _ = p.stdin.take().unwrap().write_all(stdin.as_bytes());
    let o = p.wait_with_output().unwrap();
    (o.status.code().unwrap(), String::from_utf8(o.stdout).unwrap(), String::from_utf8(o.stderr).unwrap())
}
fn out(args: &[&str]) -> String {
    let (code, out, err) = run(args, "");
    assert_eq!(code, 0, "{err}");
    out
}
fn err(args: &[&str]) -> String {
    let (code, out, err) = run(args, "");
    assert_eq!((code, out.as_str()), (1, ""), "{args:?}");
    err
}

#[test]
fn csv_with_its_quotes_and_nulls() {
    assert_eq!(out(&["select 1 a, 'x,\"y\"' b, null c, 1.5 d, 2.0 e"]), "a,b,c,d,e\r\n1,\"x,\"\"y\"\"\",,1.5,2\r\n");
    assert_eq!(out(&["select 1 a where 0"]), "a\r\n");
    // (SQLite built as .cargo/config.toml says.)
    // Several statements: the rows of the one that has any.
    for sql in [
        "create temp view v as select 1 a; select a from v;",
        "create table t(a); create trigger g after insert on t begin update t set a = a + 1; end; insert into t values (0); select a from t; -- done",
        "select 1 a; drop table if exists t; ;",
    ] {
        assert_eq!(out(&[sql]), "a\r\n1\r\n", "{sql}");
    }
    assert_eq!(out(&["select sqrt(16) a, median(column1) b from (values (1), (5), (3))"]), "a,b\r\n4,3\r\n");
}
#[test]
fn tsv_a_line_a_row_with_no_quotes() {
    let q = "select 'a\"b,c' \"x\ty\", 'one' || char(13, 10) || 'two' || char(9) || 'three' || char(10) b, null c, 0.5 d, '{\"n\":\"a\\\\b\"}' e";
    assert_eq!(out(&["--format", "tsv", q]), "x y\tb\tc\td\te\na\"b,c\tone two three \t\t0.5\t{\"n\":\"a\\\\b\"}\n");
}
#[test]
fn json_an_object_a_line() {
    assert_eq!(
        out(&["--format", "json", "select 1 a, 'é\"' b, null c, 9007199254740993 d, x'0102' e, 1e400 f union all select 2, '', 0.5, 3, x'', 4"]),
        "{\"a\":1,\"b\":\"é\\\"\",\"c\":null,\"d\":\"9007199254740993\",\"e\":[1,2],\"f\":null}\n{\"a\":2,\"b\":\"\",\"c\":0.5,\"d\":3,\"e\":[],\"f\":4}\n"
    );
}
#[test]
fn geojson_by_a_shape_or_by_lon_and_lat() {
    // (With OpenStreetMap's credit, as the map's exports have it.)
    let point = "{\"type\":\"FeatureCollection\",\"credits\":[{\"name\":\"© OpenStreetMap contributors\",\"licence\":\"ODbL 1.0\",\"url\":\"https://www.openstreetmap.org/copyright\"}],\"features\":[{\"type\":\"Feature\",\"geometry\":{\"type\":\"Point\",\"coordinates\":[-80.5,43]},\"properties\":{\"name\":\"a\"";
    assert_eq!(out(&["--format=geojson", "select 'a' name, '{\"type\":\"Point\",\"coordinates\":[-80.5,43]}' geom"]), format!("{point}}}}}]}}\n"));
    assert_eq!(out(&["--format=geojson", "select 'a' name, -80.5 lon, 43 lat"]), format!("{point},\"lon\":-80.5,\"lat\":43}}}}]}}\n"));
    assert!(err(&["--format=geojson", "select 1 a"]).starts_with("no shapes: "));
}
#[test]
fn a_table_and_what_there_is() {
    assert_eq!(out(&["--format", "table", "select 'n1' osm, 5 n union all select 'n234', 10"]), "osm    n\n────  ──\nn1     5\nn234  10\n");
    assert!(out(&[".tables"]).contains("pois") && out(&[".schema", ]).contains("popularity") && out(&["--help"]).contains(".schema"));
    assert!(out(&["--help"]).contains("© OpenStreetMap contributors, under the Open Database License (ODbL)"));
    assert_eq!(out(&[".schema", "pois"]), out(&[".schema pois"]));
    assert_eq!(err(&[".schema", "poi"]), "no such table: poi. Did you mean pois?\n");
    assert_eq!(err(&[".schema poi"]), "no such table: poi. Did you mean pois?\n");
}
#[test]
fn extended_a_line_a_column() {
    let q = "select 'n1' osm, '{\"amenity\":\"cafe\",\"cuisine\":\"coffee_shop\"}' t union all select 'n2', null";
    assert_eq!(out(&["--format", "extended", q]), "─[ 1 ]────────────\nosm │ n1\nt   │ amenity=cafe\n    │ cuisine=coffee_shop\n─[ 2 ]────────────\nosm │ n2\nt   │\n");
}
/// (Rows are printed as they come: those before an error too.)
#[test]
fn an_error_partway() {
    let (code, out, err) = run(&["select abs(column1) a from (values (1), (-9223372036854775807 - 1))"], "");
    assert_eq!((code, out.as_str(), err.as_str()), (1, "a\r\n1\r\n", "integer overflow\n"));
}
#[test]
fn a_query_from_stdin_and_a_line_of_its_own_on_stderr() {
    let (code, out, err) = run(&["-"], "select 1 a\nunion all select 2");
    assert_eq!((code, out.as_str()), (0, "a\r\n1\r\n2\r\n"));
    assert!(err.starts_with("2 rows · "), "{err}");
}
#[test]
fn parameters_each_with_a_value() {
    let typed = "select :a a, typeof(:b) b, typeof(:c) c, typeof(:d) d, typeof(:e) e";
    assert_eq!(out(&["--param", "a=x=y", "--param", ":b=7", "--param", "c=1.5", "--param", "d=", "--param", "e=1e5", typed]), "a,b,c,d,e\r\nx=y,integer,real,null,text\r\n");
    assert_eq!(err(&["--param", "a=1", "select :a, :b, :c"]), "no value for :b, :c\n");
    for (sql, n) in [("select @a", "@a"), ("select $a", "$a"), ("select ?", "?"), ("select ?2", "?")] {
        assert_eq!(err(&["--param", "a=1", sql]), format!("parameters are written :name, not {n}\n"));
    }
    assert_eq!(out(&["select ':a' a -- :b"]), "a\r\n:a\r\n");
    assert_eq!(err(&["--param", "a", "select 1"]), "--param: name=value, not a\n");
}
#[test]
fn a_query_that_begins_with_a_hyphen() {
    for args in [&["-- one\nselect 1 a"][..], &["--a=b\nselect 1 a"], &["--", "select 1 a"], &["--format", "csv", "--", "-- one\nselect 1 a"]] {
        assert_eq!(out(args), "a\r\n1\r\n", "{args:?}");
    }
    // (- is stdin, after it too; and an option there isn't one.)
    assert_eq!(run(&["--", "-"], "-- one\nselect 1 a").1, "a\r\n1\r\n");
    err(&["--", "--format"]);
    assert!(err(&["--nope", "select 1"]).starts_with("--nope?"));
}

#[test]
fn errors_on_stderr_and_exit_1() {
    assert_eq!(err(&["select nope"]), "no such column: nope\n");
    assert!(err(&["select 1; select 2"]).starts_with("one query at a time"));
    assert!(err(&["delete from pois"]).contains("may not be modified"));
    assert!(err(&[]).starts_with("usage: furfle-sql"));
    assert!(err(&["select 1", "select 2"]).starts_with("usage: furfle-sql"));
    assert!(err(&["--nope", "select 1"]).starts_with("--nope?"));
    assert_eq!(err(&["--format", "xml", "select 1"]), "--format: table, extended, csv, tsv, json or geojson, not xml\n");
    assert_eq!(err(&["--budget", "x", "select 1"]), "--budget: a number of MB\n");
    assert!(err(&["--cut", "/no/such", "select 1"]).contains("not a region's cut"));
}
