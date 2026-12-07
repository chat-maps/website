// Spec layer -> Overpass QL -> GeoJSON. The data source is isolated here so it can be
// swapped for a local GOL / PMTiles / .osm.pbf reader later.

export const DEFAULT_ENDPOINT = "https://overpass-api.de/api/interpreter";

const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function tagFilter(tags) {
  return Object.entries(tags)
    .map(([k, v]) => {
      if (v === "*") return `["${esc(k)}"]`;
      if (Array.isArray(v)) {
        if (v.length === 1) return `["${esc(k)}"="${esc(v[0])}"]`;
        return `["${esc(k)}"~"^(${v.map((x) => esc(reEsc(x))).join("|")})$"]`;
      }
      return `["${esc(k)}"="${esc(v)}"]`;
    })
    .join("");
}

// bbox: [west, south, east, north]
export function compileQuery(layer, bbox, timeout = 90) {
  const [w, s, e, n] = bbox.map((x) => +x.toFixed(6));
  const f = tagFilter(layer.tags);
  const b = `(${s},${w},${n},${e})`;
  const types = layer.types === "rel" ? ["rel"] : ["nwr"];
  const body = types.map((t) => `  ${t}${f}${b};`).join("\n");
  return `[out:json][timeout:${timeout}];\n(\n${body}\n);\nout geom;`;
}

export async function fetchOverpass(ql, { endpoint = DEFAULT_ENDPOINT, signal } = {}) {
  const res = await fetch(endpoint, {
    method: "POST",
    body: new URLSearchParams({ data: ql }),
    signal,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    const hint = res.status === 429 ? " (rate limited, wait a minute)" : res.status === 504 ? " (server busy/timeout)" : "";
    throw new Error(`Overpass HTTP ${res.status}${hint}${txt ? ": " + txt.slice(0, 200) : ""}`);
  }
  return res.json();
}

// osmtogeojson is loaded as a global (vendor/osmtogeojson.js) in the browser,
// or passed in for tests.
export function toGeoJSON(osmJson, osmtogeojson = globalThis.osmtogeojson) {
  const fc = osmtogeojson(osmJson, { flatProperties: true });
  // Keep only tagged features (drop bare member ways/nodes)
  fc.features = fc.features.filter((f) => {
    const p = f.properties || {};
    return Object.keys(p).some((k) => k !== "id" && k !== "type" && !k.startsWith("@"));
  });
  return fc;
}

export async function fetchLayer(layer, bbox, opts = {}) {
  const ql = compileQuery(layer, bbox);
  const json = await fetchOverpass(ql, opts);
  return { ql, geojson: toGeoJSON(json, opts.osmtogeojson) };
}
