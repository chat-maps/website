// IDS files, the basemap's IDs (goblin-rs predict-ids'): IDS.json, or IDS.bin
// (tools/goblin-rs/src/idsbin.rs), read as the same object either way:
// { zoom, build, node, way, relation, waterFrom: { node, way, relation: [[id, zoom], …] } }.
import { readFile } from "node:fs/promises";

const MAGIC = "goblids1";
const TYPES = ["node", "way", "relation"];

export async function readIds(path) {
  const b = await readFile(path);
  return b.length >= 8 && b.toString("latin1", 0, 8) === MAGIC ? decodeIds(b) : JSON.parse(b.toString("utf8"));
}

// (IDs past 2^53 aren't exact, as with JSON.parse.)
export function decodeIds(b) {
  let at = 8;
  const byte = () => {
    if (at >= b.length) throw new Error("IDS.bin: cut short");
    return b[at++];
  };
  const num = () => {
    let x = 0, m = 1, c;
    do { c = byte(); x += (c & 127) * m; m *= 128; } while (c & 128);
    return x;
  };
  const list = (each) => {
    const n = num(), out = new Array(n);
    for (let i = 0, last = 0; i < n; i++) {
      const gap = num();
      if (i > 0 && gap === 0) throw new Error("IDS.bin: an ID repeated");
      last += gap;
      out[i] = each(last);
    }
    return out;
  };
  if (b.length < 8 || Buffer.from(b.buffer, b.byteOffset, 8).toString("latin1") !== MAGIC) throw new Error("not IDS.bin");
  const zoom = num(), n = num();
  if (at + n > b.length) throw new Error("IDS.bin: cut short");
  const build = Buffer.from(b.buffer, b.byteOffset + at, n).toString("utf8");
  at += n;
  const ids = { zoom, build };
  for (const t of TYPES) ids[t] = list((id) => id);
  ids.waterFrom = {};
  for (const t of TYPES) ids.waterFrom[t] = list((id) => [id, byte()]);
  if (at !== b.length) throw new Error("IDS.bin: more after its lists");
  return ids;
}

// IDS.bin of that object (its IDs sorted, without repeats).
export function encodeIds(ids) {
  const out = [];
  const num = (x) => {
    if (!Number.isSafeInteger(x) || x < 0) throw new Error(`IDS.bin: ${x} isn't an ID`);
    while (x >= 128) { out.push((x % 128) | 128); x = Math.floor(x / 128); }
    out.push(x);
  };
  // (A lake: its ID, then its zoom.)
  const list = (a) => {
    num(a.length);
    let last = 0;
    a.forEach((e, i) => {
      const id = Array.isArray(e) ? e[0] : e;
      if (i > 0 && id <= last) throw new Error(`IDS.bin: IDs out of order (${id} after ${last})`);
      num(id - last);
      last = id;
      if (Array.isArray(e)) out.push(e[1]);
    });
  };
  const build = Buffer.from(ids.build || "", "utf8");
  out.push(...Buffer.from(MAGIC, "latin1"));
  num(ids.zoom);
  num(build.length);
  out.push(...build);
  for (const t of TYPES) list(ids[t] || []);
  for (const t of TYPES) list(ids.waterFrom?.[t] || []);
  return Buffer.from(out);
}
