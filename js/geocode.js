// Place names -> bounding box via Nominatim (1 request/second per its usage policy).
// Swap for an index built from your own extract to go fully offline.

const ENDPOINT = "https://nominatim.openstreetmap.org/search";
const cache = new Map();
let last = 0;

async function throttle() {
  const wait = last + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
}

async function lookup(q) {
  if (cache.has(q)) return cache.get(q);
  await throttle();
  const url = `${ENDPOINT}?${new URLSearchParams({ q, format: "jsonv2", limit: "1" })}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const [hit] = await res.json();
  const out = hit
    ? {
        query: q,
        name: hit.display_name,
        // Nominatim boundingbox: [south, north, west, east]
        bbox: [+hit.boundingbox[2], +hit.boundingbox[0], +hit.boundingbox[3], +hit.boundingbox[1]],
        osm: `${hit.osm_type}/${hit.osm_id}`,
      }
    : null;
  cache.set(q, out);
  return out;
}

// "Kitchener-Waterloo, Ontario" -> ["Kitchener, Ontario", "Waterloo, Ontario"]
export function splitCombined(place) {
  const [head, ...rest] = place.split(",");
  const tail = rest.length ? "," + rest.join(",") : "";
  const parts = head.split(/\s*[-–\/&]\s*|\s+and\s+/i).filter(Boolean);
  return parts.length > 1 ? parts.map((p) => p.trim() + tail) : [];
}

export async function geocodePlaces(places) {
  const found = [];
  const missing = [];
  for (const p of places) {
    let hit = await lookup(p);
    if (!hit) {
      let any = false;
      for (const sub of splitCombined(p)) {
        const h = await lookup(sub);
        if (h) { found.push(h); any = true; }
      }
      if (!any) missing.push(p);
      continue;
    }
    found.push(hit);
  }
  return { found, missing, bbox: unionBbox(found.map((f) => f.bbox)) };
}

export function unionBbox(boxes, pad = 0.02) {
  if (!boxes.length) return null;
  let [w, s, e, n] = boxes[0];
  for (const b of boxes.slice(1)) {
    w = Math.min(w, b[0]); s = Math.min(s, b[1]); e = Math.max(e, b[2]); n = Math.max(n, b[3]);
  }
  const dx = (e - w) * pad, dy = (n - s) * pad;
  return [w - dx, s - dy, e + dx, n + dy];
}
