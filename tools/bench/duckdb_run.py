# Runs the benchmark's Layercake and Overture queries (tools/bench/queries.mjs) in DuckDB and
# records, for each: rows, wall time, requests and bytes (#807). One JSON line each, to stdout.
#   python3 tools/bench/duckdb_run.py remote|local [QUERY_ID...]
# remote: the published files (Layercake's planet layers, Overture's release: its files named,
#   BENCH_DIR/overture-files.json, tools/bench/overture_files.py), each query
#   on a connection of its own, nothing cached: requests and bytes from DuckDB's HTTP log.
# local: the Ontario copies in BENCH_DIR, each query twice on one connection ("first", then
#   "again", from DuckDB's cache of what it read): bytes as this process read them (/proc rchar).
# A query still running after LIMIT_S seconds (default 900) is stopped: recorded as such.
# Needs the duckdb Python package (the same version as the CLI: 2.0.1) and node, for the queries.
import json, os, subprocess, sys, threading, time

HERE = os.path.dirname(os.path.abspath(__file__))
mode, only = (sys.argv[1] if len(sys.argv) > 1 else "local"), set(sys.argv[2:])
if mode == "remote" and not os.environ.get("BENCH_DIR"): sys.exit("remote needs BENCH_DIR (its overture-files.json)")
# (The queries, with their files filled in, from duckdb.mjs's files().)
js = f"""import {{ QUERIES }} from "{HERE}/queries.mjs"; import {{ files }} from "{HERE}/duckdb.mjs";
console.log(JSON.stringify(QUERIES.map((q) => ({{ id: q.id, layercake: q.layercake && files(q.layercake, "{mode}"), overture: q.overture && files(q.overture, "{mode}") }}))));"""
queries = json.loads(subprocess.run(["node", "--input-type=module", "-e", js], capture_output=True, text=True, check=True).stdout)

import duckdb

def connect():
    con = duckdb.connect()
    con.execute("LOAD spatial; LOAD httpfs; SET geometry_always_xy = true")
    return con

def rchar():
    with open("/proc/self/io") as f:
        return int(next(l for l in f if l.startswith("rchar:")).split()[1])

def once(con, sql):
    if mode == "remote":
        con.execute("CALL truncate_duckdb_logs(); CALL enable_logging('HTTP')")
    r0, t0 = rchar(), time.perf_counter()
    timer = threading.Timer(float(os.environ.get("LIMIT_S", 900)), con.interrupt)
    timer.start()
    try:
        out = {"rows": len(con.execute(sql).fetchall())}
    except duckdb.InterruptException:
        out = {"error": f"stopped after {os.environ.get('LIMIT_S', 900)} s"}
    finally:
        timer.cancel()
    ms, read = (time.perf_counter() - t0) * 1000, rchar() - r0
    out["ms"] = round(ms)
    if mode == "remote":
        con.execute("CALL disable_logging()")
        reqs, got = con.execute("""select count(*), coalesce(sum(try_cast(response.headers['Content-Length'] as bigint)) filter (where request.type = 'GET'), 0)
            from duckdb_logs_parsed('HTTP')""").fetchone()
        out.update(requests=reqs, bytes=got)
    else:
        out.update(bytes=read)
    return out

for q in queries:
    if only and q["id"] not in only:
        continue
    for fmt in ("layercake", "overture"):
        if not q[fmt]:
            continue
        con = connect()
        try:
            runs = ["first"] if mode == "remote" else ["first", "again"]
            for run in runs:
                print(json.dumps({"query": q["id"], "format": fmt, "mode": mode, "run": run, **once(con, q[fmt])}), flush=True)
        except Exception as e:
            print(json.dumps({"query": q["id"], "format": fmt, "mode": mode, "error": str(e).splitlines()[0][:300]}), flush=True)
        finally:
            con.close()
