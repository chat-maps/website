// SPDX-License-Identifier: AGPL-3.0-only
// A by-kind directory piece's list in binary (goblin-rs kinds.rs ref_bin, #1414; goblin-16), as
// the JSON one before it parses (but each box rounded out to OSM's grid): [bbox, at, length, summary, level, big, base, dirBase, names,
// most(, pop(, coarse twin(, long(, small))))], its summary [types, themes, { key: entries },
// [[keys, entries], …]]. A list in JSON, parsed as it is. No DOM.

/** A list's refs, from its bytes (unpacked). */
export function decodeList(bytes) {
  if (bytes[0] !== 1) return JSON.parse(new TextDecoder().decode(bytes));
  const text = new TextDecoder();
  let i = 1;
  const u = () => {
    let n = 0, mul = 1, b;
    do { b = bytes[i++]; n += (b & 127) * mul; mul *= 128; } while (b >= 128);
    return n;
  };
  const str = () => { const n = u(), s = text.decode(bytes.subarray(i, i + n)); i += n; return s; };
  const entries = () => {
    const out = [];
    for (let n = u(); n > 0; n--) {
      const kind = bytes[i++], v = (kind & 3) === 2 ? str() : (kind & 3) === 1 ? true : null;
      const e = [v, u(), u()];
      if (kind & 4) e.push(u(), u());
      out.push(e);
    }
    return out;
  };
  const summary = () => {
    const s = [u(), u()], own = {}, groups = [];
    for (let n = u(); n > 0; n--) { const k = str(); own[k] = entries(); }
    for (let n = u(); n > 0; n--) { const keys = []; for (let m = u(); m > 0; m--) keys.push(str()); groups.push([keys, entries()]); }
    s.push(own, groups);
    return s;
  };
  const z = () => { const n = u(); return n % 2 ? -(n + 1) / 2 : n / 2; };
  const refs = [];
  let w = 0, s = 0, end = 0;
  for (let n = u(); n > 0; n--) {
    // (Its box on OSM's grid: west and south from the ref before's, east and north from them;
    // at from where the ref before ends.)
    w += z(); s += z();
    const bbox = [w / 1e7, s / 1e7, (w + z()) / 1e7, (s + z()) / 1e7];
    const at = end + z(), length = u(), level = u(), bits = u();
    end = at + length;
    const [base, dirBase] = bits & 1 ? [u(), u()] : [null, null];
    const names = bits & 2 ? [u(), u()] : null;
    const r = [bbox, at, length, null, level, null, base, dirBase, names, u()];
    // (In their places, as the JSON's: a popularity, a coarse twin, then long, and small.)
    const pop = bits & 4 ? u() : null, coarse = bits & 8 ? [u(), u()] : null;
    if (bits & 4) r.push(pop); else if (coarse) r.push(null);
    if (coarse) r.push(coarse);
    if (bits & 16) {
      if (!coarse) r.push(...(bits & 4 ? [null] : [null, null]));
      r.push(u());
      if (bits & 32) r.push(1);
    }
    const past = u() + i;
    r[3] = summary();
    i = past;
    const big = str();
    r[5] = big ? JSON.parse(big) : [];
    refs.push(r);
  }
  return refs;
}
