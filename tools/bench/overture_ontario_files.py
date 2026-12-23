# Each Overture type's files whose STAC bbox meets Ontario's box, and its rows per row group,
# to BENCH_DIR/ov-files.json: for tools/bench/overture_cut.py.
#   BENCH_DIR=… python3 tools/bench/overture_ontario_files.py
import json, os, urllib.request
from urllib.parse import urljoin
from concurrent.futures import ThreadPoolExecutor
W, S, E, N = -95.2, 41.6, -74.3, 57.0
get = lambda u: json.load(urllib.request.urlopen(u))
rel = "https://stac.overturemaps.org/2026-12-16.0/catalog.json"
out = {}
for t in [l for l in get(rel)["links"] if l["rel"] == "child"]:
    tu = urljoin(rel, t["href"]); tc = get(tu)
    for c in [l for l in tc["links"] if l["rel"] == "child"]:
        cu = urljoin(tu, c["href"]); col = get(cu)
        hrefs = [urljoin(cu, l["href"]) for l in col["links"] if l["rel"] == "item"]
        with ThreadPoolExecutor(16) as ex: items = list(ex.map(get, hrefs))
        rows = sum(i["properties"]["num_rows"] for i in items); rgs = sum(i["properties"]["num_row_groups"] for i in items)
        hit = [i["assets"]["aws"]["href"] for i in items if i["bbox"][0] <= E and i["bbox"][2] >= W and i["bbox"][1] <= N and i["bbox"][3] >= S]
        out[f"{tc['id']}/{col['id']}"] = {"files": hit, "rows_per_rg": rows // max(1, rgs)}
json.dump(out, open(os.path.join(os.environ["BENCH_DIR"], "ov-files.json"), "w"), indent=1)
for k, v in out.items(): print(k, len(v["files"]), "files,", v["rows_per_rg"], "rows/rg")
