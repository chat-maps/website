# Cuts Overture 2026-12-16.0 to Ontario (its own CA-ON region, simplified ~500 m), type by type,
# keeping each type's rows per row group and its own row order.
import json, os, subprocess, sys
B = os.environ["BENCH_DIR"]  # its ov-files.json (overture_ontario_files.py); bin/duckdb, the CLI
#   BENCH_DIR=… python3 tools/bench/overture_cut.py
files = json.load(open(f"{B}/ov-files.json"))
lst = lambda k: "[" + ",".join(f"'{u}'" for u in files[k]["files"]) + "]"
head = "INSTALL spatial; LOAD spatial; INSTALL httpfs; LOAD httpfs; SET preserve_insertion_order = true; SET memory_limit = '10GB';\n"
ont = f"""CREATE TABLE ont AS SELECT ST_SimplifyPreserveTopology(geometry, 0.005) AS g FROM read_parquet({lst('divisions/division_area')})
  WHERE region = 'CA-ON' AND subtype = 'region' AND bbox.xmin < -74 AND bbox.ymax > 42;
COPY ont TO '{B}/overture/_ontario.parquet' (FORMAT parquet);
SELECT count(*) AS outlines, round(ST_Area(any_value(g)), 1) AS deg2, ST_Extent(any_value(g)) FROM ont;
"""
def run(sql):
    r = subprocess.run([f"{B}/bin/duckdb", "-no-agent", "-c", sql], capture_output=True, text=True)
    print(r.stdout[-1500:], r.stderr[-1500:], flush=True)
    if r.returncode: sys.exit(r.returncode)
run(head + ont)
for k, v in files.items():
    name = k.replace("/", "-")
    sql = head + f"""CREATE TABLE ont AS SELECT g FROM read_parquet('{B}/overture/_ontario.parquet');
COPY (SELECT t.* FROM read_parquet({lst(k)}) t, (SELECT g, ST_XMin(g) w, ST_YMin(g) s, ST_XMax(g) e, ST_YMax(g) n FROM ont) o
  WHERE t.bbox.xmin <= o.e AND t.bbox.xmax >= o.w AND t.bbox.ymin <= o.n AND t.bbox.ymax >= o.s AND ST_Intersects(t.geometry, o.g))
TO '{B}/overture/{name}.parquet' (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE {v['rows_per_rg']});
SELECT '{name}' AS type, count(*) AS rows FROM read_parquet('{B}/overture/{name}.parquet');
"""
    print("==", k, flush=True); run(sql)
print("done")
