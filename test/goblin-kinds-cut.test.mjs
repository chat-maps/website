// The by-kind copy's list for cuts (#1060, goblin-rs kinds write_cut): every block once, as
// each kind's tree has it, in pieces whose boxes hold their blocks', the widest first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { unpack } from "../js/goblin/unpack.js";
import { decodeList } from "../js/goblin/kindlist.js";
import { partsOf, partAt } from "../js/goblin/parts.js";
import { goblin } from "./goblin.helper.mjs";

const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const records = [];
for (let i = 0; i < 600; i++) {
  const x = -81 + (i % 30) * 0.15, y = 43 + Math.floor(i / 30) * 0.15;
  records.push({ t: "w", id: i + 1, tags: { leisure: "park", name: `Park ${i}` }, g: square(x, y, [0.001, 0.02, 0.4][i % 3]) });
  records.push({ t: "n", id: i + 1, tags: { amenity: i % 5 ? "cafe" : "library", name: `Cafe ${i}` }, p: [x + 0.0005, y + 0.0005] });
}

const cutClass = (b) => Math.max(0, Math.min(14, Math.floor(Math.log2(360 / Math.max(b[2] - b[0], (b[3] - b[1]) * 2, 1e-9)))));
const holds = (o, b) => o[0] <= b[0] && o[1] <= b[1] && o[2] >= b[2] && o[3] >= b[3];

test("goblin kinds: the cuts' list, every block once, as its kind's tree has it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kindscut-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.zst"), zstdCompressSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -76, 47], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, BLOCK_KB: "1", DIR_KB: "0.3", ROOT: "2", TOP: "2", CUT_KB: "0.5", PART_MAX: "2000" }, stdio: "ignore" });
    const index = JSON.parse(readFileSync(join(out, "index.json")));
    const cut = index.kinds.cut;
    assert.equal(cut.version, 2);
    const kj = JSON.parse(readFileSync(join(out, "kinds.json")));
    const files = partsOf(kj.parts, "kinds");
    const at = (start, length) => { const f = partAt(files, start); return readFileSync(join(out, f.file)).subarray(start - f.start, start - f.start + length); };
    // Each kind's tree's blocks: [box, at (from 0), length, summary, 0, big, names, most(, pop)].
    const tree = [];
    // (A list's box in binary, #1414: on OSM's grid, rounded out, as goblin-rs kinds.rs grid.)
    const side = (v, up) => {
      let n = up ? Math.ceil(v * 1e7) : Math.floor(v * 1e7);
      while (up && n / 1e7 < v) n++;
      while (!up && n / 1e7 > v) n--;
      return n / 1e7;
    };
    const grid = (b) => [side(b[0], false), side(b[1], false), side(b[2], true), side(b[3], true)];
    const walk = async (list, [b0, d0], kind) => {
      for (const r of list) {
        const b = r[6] ?? b0, d = r[7] ?? d0, k = r[8] ? r[8][0] : kind;
        if (!r[4]) tree.push(JSON.stringify([r[0], b + r[1], r[2], r[3], 0, r[5], [k, k], ...r.slice(9)]));
        else await walk(decodeList(await unpack(at(d + r[1], r[2]))), [b, d], k);
      }
    };
    await walk(kj.refs, [0, 0], null);
    // The list.
    // (In parts of at most PART_MAX, but one that's a piece alone: each where index.json says.)
    const parts = cut.parts.map((_, i) => readFileSync(join(out, `kinds.cut.${i}.bin`)));
    assert.ok(parts.length > 1 && !existsSync(join(out, `kinds.cut.${parts.length}.bin`)) && !existsSync(join(out, "kinds.cut.bin")));
    assert.deepEqual(cut.parts, parts.map((_, i) => parts.slice(0, i).reduce((k, b) => k + b.length, 0)));
    const bytes = Buffer.concat(parts);
    assert.equal(bytes.subarray(0, 4).toString(), "GKC1");
    const n = bytes.readUInt32LE(4);
    assert.equal(n, cut.pieces);
    assert.ok(n > 2, "in pieces");
    let p = 8 + 20 * n;
    assert.ok(parts[0].length >= p, "its directory in the first part");
    const listed = [];
    let last = -1;
    for (let i = 0; i < n; i++) {
      const box = [0, 1, 2, 3].map((j) => bytes.readFloatLE(8 + 20 * i + 4 * j)), len = bytes.readUInt32LE(8 + 20 * i + 16);
      const entries = JSON.parse(new TextDecoder().decode(await unpack(bytes.subarray(p, p + len))));
      const f = partAt(cut.parts.map((start, k) => ({ start, end: start + parts[k].length })), p);
      assert.ok(p + len <= f.end, "a piece in one part");
      p += len;
      for (const r of entries) {
        assert.ok(holds(box, r[0]), "its piece's box holds it");
        assert.ok(cutClass(r[0]) >= last, "the widest first");
        last = cutClass(r[0]);
        assert.deepEqual([r[4], r[6], r[7]], [0, 0, 0], "a block, whole");
        listed.push(JSON.stringify([grid(r[0]), r[1], r[2], r[3], 0, r[5], r[8], ...r.slice(9)]));
      }
    }
    assert.equal(p, bytes.length);
    assert.equal(cut.bytes, bytes.length);
    assert.ok(tree.length > 20, `blocks: ${tree.length}`);
    assert.deepEqual([...listed].sort(), [...tree].sort());
    assert.ok(cutClass(JSON.parse(listed[0])[0]) < cutClass(JSON.parse(listed.at(-1))[0]), "of more than one size");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
