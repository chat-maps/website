// Two by-kind copies (tools/goblin/kinds.mjs or goblin-rs kinds) hold the same things,
// however each was gzipped: each block's box, summary, huge shapes and records, decoded,
// in the same order. (goblin-rs gzips with libdeflate, so its offsets differ, and so may
// its choice of whole tag sets or key sets for a block: both decode the same.)
//   node tools/goblin/samekinds.mjs DIR_A DIR_B [kinds|areas]
import { readFileSync, openSync, readSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { decodeTile, PACK_CODEC } from "../../js/goblin/codec.js";
import { partsOf } from "../../js/goblin/parts.js";

const [a, b, stem = "kinds"] = process.argv.slice(2);
// A copy's blocks, in its tree's order: { box, summary, big (without offsets), records }.
function* blocks(dir) {
  const codec = PACK_CODEC[JSON.parse(readFileSync(`${dir}/index.json`, "utf8")).format];
  const k = JSON.parse(readFileSync(`${dir}/${stem}.json`, "utf8"));
  const parts = partsOf(k.parts, stem).map((p) => ({ ...p, fd: openSync(`${dir}/${p.file}`, "r") }));
  const read = (at, n) => {
    let part = parts[0];
    for (const p of parts) if (p.start <= at) part = p;
    const buf = Buffer.alloc(n);
    readSync(part.fd, buf, 0, n, at - part.start);
    return gunzipSync(buf);
  };
  const walk = function* (refs, base = 0, dirBase = 0) {
    for (const [box, at, length, summary, level, big, b = base, d = dirBase] of refs) {
      if (level) yield* walk(JSON.parse(read(d + at, length)), b, d);
      else yield { box, summary, big: big.map(([type, id, kind, , , ...rest]) => [type, id, kind, ...rest]), records: decodeTile(read(b + at, length), codec) };
    }
  };
  yield* walk(k.refs);
}
const A = blocks(a), B = blocks(b);
for (let n = 0; ; n++) {
  const x = A.next(), y = B.next();
  if (x.done && y.done) { console.log(`${stem}: ${n} blocks, the same`); break; }
  if (x.done !== y.done) { console.error(`differ: ${stem}: ${x.done ? a : b} ends at block ${n}`); process.exit(1); }
  if (!isDeepStrictEqual(x.value, y.value)) { console.error(`differ: ${stem}: block ${n}`); process.exit(1); }
}
