#!/usr/bin/env python3
"""
Census layers: Statistics Canada's 2021 census areas, with the values in
fields.json, as one FlatGeobuf per level (db: dissemination blocks, da:
dissemination areas, ct: census tracts), for the app to read by range
requests from R2.

The originals are downloaded by hand (StatCan's site refuses scripts) and
kept as .tar.zst under census/raw/2021/ in the bucket; this reads them from
--raw, downloading any missing ones from the bucket's public URL.

  python3 tools/census/build.py --raw work/raw --out work/out --cma 935
  python3 tools/census/build.py --raw work/raw --out work/out          # Canada

--cma (a census metropolitan area's code: Victoria is 935) or --pr (a
province's: BC is 59) builds just that region, for trying things out.

Needs: pip install pyogrio shapely pyproj zstandard numpy
"""
import argparse, csv, io, json, os, sys, tarfile, time, urllib.request
from collections import defaultdict

import numpy as np
import pyogrio, pyogrio.raw
import shapely
import zstandard
from pyproj import CRS, Transformer

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = "https://chat-maps-r2.cldellow.com/census/raw/2021/"
YEAR = 2021
RAW = {
    "attr": "2021_92-151_X",
    "db": "ldb_000b21f_e",
    "da": "lda_000b21f_e",
    "ct": "lct_000b21f_e",
    "da_profile": "98-401-X2021006_eng_CSV",
    "ct_profile": "98-401-X2021007_eng_CSV",
}
# Douglas–Peucker tolerance per level, in metres (StatCan Lambert). Small
# enough that neighbours' shared edges don't visibly part.
TOLERANCE = {"db": 2.0, "da": 3.0, "ct": 5.0}


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# --- the originals -----------------------------------------------------------

class _Raw(io.RawIOBase):
    def __init__(self, f): self.f = f
    def readable(self): return True
    def readinto(self, b):
        d = self.f.read(len(b)); b[:len(d)] = d; return len(d)


def tar_members(path):
    """(name, binary file) for each file in a .tar.zst, streamed."""
    with open(path, "rb") as fh:
        r = zstandard.ZstdDecompressor(max_window_size=2**31).stream_reader(fh)
        with tarfile.open(fileobj=r, mode="r|") as t:
            for m in t:
                if m.isfile():
                    yield m.name.lstrip("./"), io.BufferedReader(_Raw(t.extractfile(m)), 1 << 20)


def fetch(raw, key, required=True):
    """The local path of an original's .tar.zst, downloaded if missing; None if not to be had."""
    path = os.path.join(raw, RAW[key] + ".tar.zst")
    if not os.path.exists(path):
        url = PUBLIC + RAW[key] + ".tar.zst"
        log(f"downloading {url}")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "chat-map-census-build"})
            with urllib.request.urlopen(req) as r, open(path + ".part", "wb") as out:
                while chunk := r.read(1 << 20): out.write(chunk)
            os.replace(path + ".part", path)
        except Exception as e:
            if required: raise
            log(f"  not available ({e}); skipping")
            return None
    return path


def unpacked(raw, key):
    """The directory an original is unpacked into (geodatabases need files on disk)."""
    d = os.path.join(raw, RAW[key])
    if not os.path.isdir(d):
        tmp = d + ".part"
        os.makedirs(tmp, exist_ok=True)
        with open(fetch(raw, key), "rb") as fh:
            r = zstandard.ZstdDecompressor(max_window_size=2**31).stream_reader(fh)
            with tarfile.open(fileobj=r, mode="r|") as t:
                t.extractall(tmp, filter="data")
        os.replace(tmp, d)
    return d


# --- which areas -------------------------------------------------------------

KEEP_ATTR = ("PRUID_PRIDU", "DADGUID_ADIDUGD", "CTDGUID_SRIDUGD", "CSDNAME_SDRNOM", "DBPOP2021_IDPOP2021",
             "DBTDWELL2021_IDTLOG2021", "DBURDWELL2021_IDRHLOG2021", "DBAREA2021_IDSUP2021")


def read_attributes(raw, want):
    """
    The Geographic Attribute File, for the region: one row per block, with
    its DA, CT and CSD. Returns blocks {dguid: row}, and the DAs and CTs
    in the region with their CSD (by population, where an area spans two).
    """
    blocks, csd_pop = {}, {"da": defaultdict(lambda: defaultdict(int)), "ct": defaultdict(lambda: defaultdict(int))}
    for name, f in tar_members(fetch(raw, "attr")):
        if not name.lower().endswith(".csv"): continue
        for row in csv.DictReader(io.TextIOWrapper(f, encoding="latin-1")):
            if not want(row): continue
            blocks[row["DBDGUID_IDIDUGD"]] = {k: row[k] for k in KEEP_ATTR}  # just what's used: half a million rows
            pop = int(row["DBPOP2021_IDPOP2021"] or 0)
            csd = row["CSDNAME_SDRNOM"]
            csd_pop["da"][row["DADGUID_ADIDUGD"]][csd] += pop
            if row["CTDGUID_SRIDUGD"]: csd_pop["ct"][row["CTDGUID_SRIDUGD"]][csd] += pop
    csd = {lvl: {g: max(c, key=c.get) for g, c in m.items()} for lvl, m in csd_pop.items()}
    return blocks, csd


# --- values ------------------------------------------------------------------

def num(s):
    if s is None or s == "": return None
    try:
        x = float(s)
    except ValueError:
        return None  # StatCan's symbols for suppressed or not applicable
    return int(x) if x.is_integer() else x


def read_profile(raw, level, dguids, fields):
    """{dguid: {name: value}} from a Census Profile CSV, for the areas and fields wanted."""
    path = fetch(raw, f"{level}_profile", required=False)
    if not path: return None
    by_id = defaultdict(list)  # characteristic -> the fields it's in (a field may sum several)
    for fd in fields:
        for i in fd.get("ids") or [fd["id"]]: by_id[i].append(fd)
    parts = defaultdict(lambda: defaultdict(dict))  # dguid -> field -> {id: value}
    out = defaultdict(dict)
    seen = set()
    t0, n = time.time(), 0
    for name, f in tar_members(path):
        if not name.lower().endswith(".csv") or "data" not in name.lower(): continue
        rd = csv.reader(io.TextIOWrapper(f, encoding="latin-1"))
        h = next(rd)
        i_dguid, i_char = h.index("DGUID"), h.index("CHARACTERISTIC_ID")
        i_count, i_rate = h.index("C1_COUNT_TOTAL"), h.index("C10_RATE_TOTAL")
        for row in rd:
            n += 1
            if n % 20_000_000 == 0: log(f"  {level}: {n:,} rows, {time.time() - t0:.0f}s")
            if row[i_dguid] not in dguids: continue  # the level's codes are its own (2021S0512… DAs, 2021S0507… CTs)
            c = int(row[i_char])
            seen.add(c)
            for fd in by_id.get(c, ()):
                parts[row[i_dguid]][fd["name"]][c] = num(row[i_count if fd["col"] == "count" else i_rate])
    missing = sorted(i for i in by_id if i not in seen)
    if missing: log(f"  WARNING {level}: characteristics never seen (renumbered?): {missing}")
    for g, by_field in parts.items():
        for name, vs in by_field.items():
            # a sum is unknown if any part is (suppressed)
            out[g][name] = None if any(v is None for v in vs.values()) else sum(vs.values()) if len(vs) > 1 else next(iter(vs.values()))
    log(f"  {level}: {n:,} rows read, {len(out):,} areas with values, {time.time() - t0:.0f}s")
    return out


# --- shapes ------------------------------------------------------------------

def read_shapes(raw, level, dguids, provinces):
    """
    (dguids, geometries in WGS84, simplified, points) for the areas wanted.
    points: StatCan's representative point of each (blocks only, else None),
    as (lon, lat) arrays: inside the block, placed where its people live.
    """
    gdb_dir = unpacked(raw, level)
    gdb = next(os.path.join(gdb_dir, x) for x in os.listdir(gdb_dir) if x.endswith(".gdb"))
    where = "PRUID IN (" + ",".join(f"'{p}'" for p in sorted(provinces)) + ")" if provinces else None
    meta, _, wkb, fd = pyogrio.raw.read(gdb, where=where)
    ids = fd[list(meta["fields"]).index("DGUID")]
    keep = np.array([g in dguids for g in ids])
    ids, geoms = ids[keep], shapely.from_wkb(wkb[keep])
    names = list(meta["fields"])
    rp = (fd[names.index("DBRPLAMX")][keep].astype(float), fd[names.index("DBRPLAMY")][keep].astype(float)) if "DBRPLAMX" in names else None
    v0 = shapely.get_num_coordinates(geoms).sum()
    geoms = shapely.simplify(geoms, TOLERANCE[level], preserve_topology=True)
    bad = ~shapely.is_valid(geoms)
    if bad.any():  # simplifying can pinch a shape; keep its polygon parts, repaired
        geoms[bad] = [shapely.union_all([p for p in getattr(g, "geoms", [g]) if p.geom_type in ("Polygon", "MultiPolygon")]) for g in shapely.make_valid(geoms[bad])]
        log(f"  {level}: repaired {int(bad.sum())} shapes")
    v1 = shapely.get_num_coordinates(geoms).sum()
    tr = Transformer.from_crs(CRS.from_wkt(meta["crs"]) if meta["crs"].startswith(("PROJCS", "PROJCRS")) else CRS.from_user_input(meta["crs"]), "EPSG:4326", always_xy=True)
    geoms = shapely.transform(geoms, lambda xy: np.round(np.column_stack(tr.transform(xy[:, 0], xy[:, 1])), 6))
    points = tuple(np.round(c, 6) for c in tr.transform(*rp)) if rp else None
    geoms = np.array([g if g.geom_type == "MultiPolygon" else shapely.MultiPolygon([g]) for g in geoms], dtype=object)
    log(f"  {level}: {len(ids):,} shapes, {v0:,} → {v1:,} vertices at {TOLERANCE[level]} m")
    return ids, geoms, points


# --- writing -----------------------------------------------------------------

# What a field's description carries, in the manifest and the files' headers.
DESCRIBE = ("name", "kind", "of", "label", "group")

POINT_FIELDS = [{"name": "lon", "kind": "point", "label": "longitude of the block's representative point"},
                {"name": "lat", "kind": "point", "label": "latitude of the block's representative point"}]


def write_points(path, ids, lon, lat, values, fields):
    """The blocks with people as points (no ids or names): (bytes, points)."""
    keep = [i for i, g in enumerate(ids) if (values[g].get("pop") or 0) > 0]
    geoms = shapely.points(lon[keep], lat[keep])
    data = [np.array([values[ids[i]].get(fd["name"]) or 0 for i in keep], dtype=np.int32) for fd in fields]
    desc = {"source": "Statistics Canada, 2021 Census of Population", "licence": "Open Government Licence – Canada", "year": YEAR,
            "level": "db", "about": "each populated block's representative point", "fields": [{k: v for k, v in fd.items() if k in DESCRIBE} for fd in fields]}
    if os.path.exists(path): os.remove(path)
    pyogrio.raw.write(path, geometry=shapely.to_wkb(geoms), field_data=data, fields=[fd["name"] for fd in fields], driver="FlatGeobuf",
                      geometry_type="Point", crs="EPSG:4326", layer_options={"SPATIAL_INDEX": "YES", "TITLE": f"census-{YEAR}-db-points", "DESCRIPTION": json.dumps(desc)})
    return os.path.getsize(path), len(keep)


def column(values, kind):
    """A numpy column and its null mask: whole numbers as int32 where they all are."""
    mask = np.array([v is None for v in values])
    present = [v for v in values if v is not None]
    if kind in ("count", "total") and all(isinstance(v, int) for v in present):
        return np.array([0 if v is None else v for v in values], dtype=np.int32), mask
    return np.array([np.nan if v is None else v for v in values], dtype=np.float64), mask


def write(path, level, ids, geoms, extra, values, fields):
    names, data, masks = ["id", "level"], [np.array(ids, dtype=object), np.array([level] * len(ids), dtype=object)], [None, None]
    for k, col in extra.items():
        names.append(k); data.append(np.array(col, dtype=object)); masks.append(None)
    for fd in fields:
        col, mask = column([values.get(g, {}).get(fd["name"]) for g in ids], fd["kind"])
        names.append(fd["name"]); data.append(col); masks.append(mask)
    desc = {"source": "Statistics Canada, 2021 Census of Population", "licence": "Open Government Licence – Canada",
            "year": YEAR, "level": level,
            "fields": [{k: v for k, v in fd.items() if k in DESCRIBE} for fd in fields]}
    if os.path.exists(path): os.remove(path)
    pyogrio.raw.write(path, geometry=shapely.to_wkb(geoms), field_data=data, fields=names,
                      field_mask=[m if m is not None and m.any() else None for m in masks],
                      driver="FlatGeobuf", geometry_type="MultiPolygon", crs="EPSG:4326",
                      layer_options={"SPATIAL_INDEX": "YES", "TITLE": f"census-{YEAR}-{level}", "DESCRIPTION": json.dumps(desc)})
    return os.path.getsize(path)


# --- main --------------------------------------------------------------------

def refresh_manifest(path, fields):
    """Re-describe the published files' fields from fields.json (labels, groups), without rebuilding them."""
    man = json.load(open(path))
    by_name = {}
    for fd in fields["profile"] + fields["blocks"] + POINT_FIELDS: by_name.setdefault(fd["name"], fd)
    for name, f in man.get("files", {}).items():
        # a file's fields stay those it was built with; their descriptions, and order, follow fields.json
        src = fields["blocks"] + POINT_FIELDS if f.get("level") == "db" else fields["profile"]
        order = {fd["name"]: i for i, fd in enumerate(src)}
        own = {fd["name"]: fd for fd in src}
        f["fields"] = sorted(({k: v for k, v in (own.get(fd["name"]) or by_name.get(fd["name"], fd)).items() if k in DESCRIBE} for fd in f["fields"]),
                             key=lambda fd: order.get(fd["name"], len(order)))
    man["groups"] = fields["groups"]
    with open(path, "w") as fh: json.dump(man, fh, indent=1, ensure_ascii=False)
    log(f"refreshed {len(man.get('files', {}))} files' fields in {path}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--raw", required=True, help="where the originals are (downloaded if missing)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--levels", default="db,da,ct")
    ap.add_argument("--manifest", help="manifest.json to add the files built to (made if missing); with --levels manifest, just refresh its fields from fields.json")
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--cma", help="only this census metropolitan area (Victoria: 935)")
    g.add_argument("--pr", help="only this province (BC: 59)")
    a = ap.parse_args()
    os.makedirs(a.raw, exist_ok=True); os.makedirs(a.out, exist_ok=True)
    fields = json.load(open(os.path.join(HERE, "fields.json")))
    region = f"-cma{a.cma}" if a.cma else f"-pr{a.pr}" if a.pr else ""
    want = (lambda r: r["CMAUID_RMRIDU"] == a.cma) if a.cma else (lambda r: r["PRUID_PRIDU"] == a.pr) if a.pr else (lambda r: True)

    if a.levels == "manifest":
        return refresh_manifest(a.manifest, fields)

    log("areas: Geographic Attribute File")
    blocks, csd = read_attributes(a.raw, want)
    provinces = {r["PRUID_PRIDU"] for r in blocks.values()} if region else None
    log(f"  {len(blocks):,} blocks, {len(csd['da']):,} DAs, {len(csd['ct']):,} CTs")

    report = []
    for level in a.levels.split(","):
        log(f"{level}:")
        if level == "db":
            fs = fields["blocks"]
            values = {g: {fd["name"]: num(r[fd["attr"]]) for fd in fs} for g, r in blocks.items()}
            extra_of = lambda g: {"da": blocks[g]["DADGUID_ADIDUGD"], "csd": blocks[g]["CSDNAME_SDRNOM"]}
            dguids = set(blocks)
        else:
            fs = fields["profile"]
            dguids = set(csd[level])
            values = read_profile(a.raw, level, dguids, fs)
            if values is None:
                log(f"  no Census Profile CSV for {level}: shapes only")
                values, fs = {}, []
            extra_of = lambda g, level=level: {"csd": csd[level].get(g, "")}
        ids, geoms, points = read_shapes(a.raw, level, dguids, provinces)
        if points is not None:
            # each block's point, for dots and heatmaps; and a file of just the
            # points of blocks with people, small enough to load a region's whole
            lon, lat = points
            for g, x, y in zip(ids, lon, lat): values[g].update(lon=float(x), lat=float(y))
            fs = fs + POINT_FIELDS
            path = os.path.join(a.out, f"census-{YEAR}-{level}-points{region}.fgb")
            pfs = [fd for fd in fs if fd["name"] in ("pop", "households", "dwellings")]
            size, n = write_points(path, ids, lon, lat, values, pfs)
            report.append((os.path.basename(path), n, n, size, level, pfs))
        extra = defaultdict(list)
        for g in ids:
            for k, v in extra_of(g).items(): extra[k].append(v)
        path = os.path.join(a.out, f"census-{YEAR}-{level}{region}.fgb")
        size = write(path, level, ids, geoms, extra, values, fs)
        verts = int(shapely.get_num_coordinates(geoms).sum())
        report.append((os.path.basename(path), len(ids), verts, size, level, fs))

    if a.manifest:
        man = json.load(open(a.manifest)) if os.path.exists(a.manifest) else {}
        man.update({"source": "Statistics Canada, 2021 Census of Population: Census Profile (98-401-X2021006, -007), Geographic Attribute File (92-151-X), cartographic boundary files",
                    "licence": "Open Government Licence – Canada", "licence_url": "https://open.canada.ca/en/open-government-licence-canada",
                    "credit": "Statistics Canada, 2021 Census", "year": YEAR, "groups": fields["groups"]})
        files = man.setdefault("files", {})
        for name, n, verts, size, level, fs in report:
            files[name] = {"level": level, "region": region.lstrip("-") or "canada", "areas": n, "bytes": size,
                           "built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "commit": os.environ.get("GITHUB_SHA", ""),
                           "fields": [{k: v for k, v in fd.items() if k in DESCRIBE} for fd in fs]}
        with open(a.manifest, "w") as f: json.dump(man, f, indent=1, ensure_ascii=False)
    print(f"{'file':32} {'areas':>8} {'vertices':>10} {'bytes':>12}")
    for r in report: print(f"{r[0]:32} {r[1]:>8,} {r[2]:>10,} {r[3]:>12,}")


if __name__ == "__main__":
    main()
