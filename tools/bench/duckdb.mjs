// Runs the benchmark's DuckDB queries (tools/bench/queries.mjs) with the DuckDB CLI, on the
// local Ontario copies or the published files:
//   node tools/bench/duckdb.mjs local|remote [QUERY_ID…]
//   DUCKDB     the CLI (default: duckdb on the PATH)
//   BENCH_DIR  the local copies: BENCH_DIR/layercake/LAYER.parquet, BENCH_DIR/overture/THEME-TYPE.parquet;
//              and, for remote, Overture's files by name, BENCH_DIR/overture-files.json
//              (tools/bench/overture_files.py: its bucket refuses a listing)
// Prints each query's row count and first rows, and its wall time.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { QUERIES } from "./queries.mjs";

let ovFiles = null;
const overtureFiles = (dir) => (ovFiles ||= JSON.parse(readFileSync(`${dir}/overture-files.json`, "utf8")));
export function files(sql, mode, dir = process.env.BENCH_DIR) {
  return sql
    .replace(/\{lc:([a-z_]+)\}/g, (_, l) => (mode === "local" ? `${dir}/layercake/${l}.parquet` : `https://data.openstreetmap.us/layercake/${l}.parquet`))
    // (Quoted, a file; remote, read_parquet of the list of them: in a box, those whose STAC
    // bbox meets it.)
    .replace(/'\{ov:([a-z_]+)\/([a-z_]+)(?:@([-\d.,]+))?\}'/g, (_, t, y, box) => {
      if (mode === "local") return `'${dir}/overture/${t}-${y}.parquet'`;
      const [w, s, e, n] = box ? box.split(",").map(Number) : [-180, -90, 180, 90];
      const hit = overtureFiles(dir)[`${t}/${y}`].filter(({ bbox: b }) => b[0] <= e && b[2] >= w && b[1] <= n && b[3] >= s);
      return `read_parquet([${hit.map((f) => `'${f.href}'`).join(", ")}])`;
    });
}

// (geometry_always_xy: lon, lat, as GeoParquet has them, for the spheroid functions.)
const HEAD = "LOAD spatial; LOAD httpfs; SET geometry_always_xy = true;";
export function run(sql, { duckdb = process.env.DUCKDB || "duckdb" } = {}) {
  const t0 = performance.now();
  const r = spawnSync(duckdb, ["-no-agent", "-json", "-c", `${HEAD} ${sql}`], { encoding: "utf8", maxBuffer: 1 << 30 });
  const ms = performance.now() - t0;
  if (r.status) throw new Error(r.stderr.trim() || `duckdb exited ${r.status}`);
  // (A JSON array, on lines of its own, for each statement that returns rows: the query's, last, "[]" if it has none. Warnings come first, coloured.)
  const out = "\n" + r.stdout.replace(/\x1b\[[0-9;]*m/g, "").trim();
  const at = out.lastIndexOf("\n[");
  return { rows: at >= 0 ? JSON.parse(out.slice(at)) : [], ms };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [mode = "local", ...only] = process.argv.slice(2);
  for (const q of QUERIES) {
    if (only.length && !only.includes(q.id)) continue;
    for (const fmt of ["layercake", "overture"]) {
      if (!q[fmt]) continue;
      try {
        const { rows, ms } = run(files(q[fmt], mode));
        const first = rows.slice(0, 3).map((r) => JSON.stringify(r, (k, v) => (k === "geometry" ? "…" : v)).slice(0, 140));
        console.log(`${q.id} ${fmt}: ${rows.length} rows, ${Math.round(ms)} ms\n  ${first.join("\n  ")}`);
      } catch (e) {
        console.log(`${q.id} ${fmt}: ERROR ${String(e.message).split("\n").slice(0, 3).join(" | ")}`);
      }
    }
  }
}
