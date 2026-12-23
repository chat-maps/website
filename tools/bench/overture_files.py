# Every file of each Overture type in a release, from its STAC catalogue (stac.overturemaps.org),
# as https URLs: the release's bucket refuses a listing (s3:// with a glob: HTTP 403), so
# tools/bench/duckdb.mjs's remote queries name the files. To BENCH_DIR/overture-files.json,
# {"theme/type": [{"href": url, "bbox": [w, s, e, n]}, ...]}: the bboxes for a boxed
# query to skip the files it needn't open.
#   BENCH_DIR=… python3 tools/bench/overture_files.py [RELEASE]
import json, os, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urljoin

release = sys.argv[1] if len(sys.argv) > 1 else "2026-12-16.0"
get = lambda u: json.load(urllib.request.urlopen(u))
root = f"https://stac.overturemaps.org/{release}/catalog.json"
out = {}
for t in [l for l in get(root)["links"] if l["rel"] == "child"]:
    tu = urljoin(root, t["href"]); theme = get(tu)
    for c in [l for l in theme["links"] if l["rel"] == "child"]:
        cu = urljoin(tu, c["href"]); col = get(cu)
        with ThreadPoolExecutor(16) as ex:
            items = list(ex.map(get, [urljoin(cu, l["href"]) for l in col["links"] if l["rel"] == "item"]))
        out[f"{theme['id']}/{col['id']}"] = sorted(({"href": i["assets"]["aws"]["href"], "bbox": i["bbox"]} for i in items), key=lambda f: f["href"])
path = os.path.join(os.environ["BENCH_DIR"], "overture-files.json")
json.dump(out, open(path, "w"), indent=1)
for k, v in out.items(): print(k, len(v), "files")
