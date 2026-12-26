// SPDX-License-Identifier: AGPL-3.0-only
//! The SQL page's queries from a terminal: src/cli.rs.
//!   cargo install --path tools/sql-rs     (from the checkout; then furfle-sql "select …" anywhere)
fn main() {
    if let Err(e) = furfle_sql::cli::run("furfle-sql", std::env::args().skip(1)) {
        eprintln!("{e}");
        std::process::exit(1);
    }
}
