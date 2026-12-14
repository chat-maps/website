# Nodes created in OSM minutely diffs (a directory of .osc.gz) -> nodestore.c's input file.
# python3 extract.py <dir of .osc.gz> nodes.bin
import sys, gzip, glob, math, array
import xml.etree.ElementTree as ET
W = 4294967294.9999
pts = {}
for path in glob.glob(sys.argv[1] + "/*.osc.gz"):
    for ev, el in ET.iterparse(gzip.open(path)):
        if el.tag == "create":
            for o in el:
                if o.tag == "node":
                    lon, lat = float(o.get("lon")), float(o.get("lat"))
                    pts[int(o.get("id"))] = (round(W * lon / 360), round(math.log(math.tan((lat + 90) * math.pi / 360)) * (W / 2 / math.pi)))
            el.clear()
ids = sorted(pts)
a = array.array("q", ids); x = array.array("i", (pts[i][0] for i in ids)); y = array.array("i", (pts[i][1] for i in ids))
with open(sys.argv[2], "wb") as f: f.write(len(ids).to_bytes(8, "little")); a.tofile(f); x.tofile(f); y.tofile(f)
print(len(ids), ids[0], ids[-1], f"density {len(ids) / (ids[-1] - ids[0] + 1):.2f}")
