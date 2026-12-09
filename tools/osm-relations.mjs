// Helpers for tools/build-places-osm.mjs: reading relations from osmium's OPL
// output, and closing the gaps in a boundary whose rings don't close.

/** Decodes OPL's %hex% escapes ("a%20%b" is "a b"). */
export function oplUnescape(s) {
  return s.replace(/%([0-9a-fA-F]+)%/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

/**
 * One line of `osmium cat -f opl` for a relation:
 * { id, tags: {k: v}, members: [{type: "n"|"w"|"r", ref, role}] }, or null for
 * anything else.
 */
export function parseOplRelation(line) {
  if (!line.startsWith("r")) return null;
  const id = Number(line.slice(1, line.indexOf(" ")));
  let tags = {};
  let members = [];
  for (const field of line.split(" ")) {
    if (field[0] === "T" && field.length > 1) {
      tags = Object.fromEntries(
        field.slice(1).split(",").map((kv) => {
          const i = kv.indexOf("=");
          return [oplUnescape(kv.slice(0, i)), oplUnescape(kv.slice(i + 1))];
        }),
      );
    } else if (field[0] === "M" && field.length > 1) {
      members = field.slice(1).split(",").map((m) => {
        const at = m.indexOf("@");
        return { type: m[0], ref: Number(m.slice(1, at)), role: oplUnescape(m.slice(at + 1)) };
      });
    }
  }
  return { id, tags, members };
}

// Distance in metres between two [lon, lat] points (good enough to rank gaps).
function metres([x1, y1], [x2, y2]) {
  const k = Math.cos(((y1 + y2) / 2) * (Math.PI / 180));
  return Math.hypot((x2 - x1) * k, y2 - y1) * 111320;
}

/**
 * The segments that close a boundary's gaps: given the dangling ends of its
 * lines (points that only one line reaches), joins the nearest pairs first,
 * each end at most once, ignoring gaps longer than maxMetres. Returns
 * [[a, b], …] as [lon, lat] pairs.
 *
 * A boundary that someone is halfway through editing (China's in November 2026,
 * along the disputed Arunachal Pradesh border) has a few such gaps, metres to
 * tens of kilometres long; closing them gives a shape that is wrong only around
 * the gaps, which is fine for finding a place's region and country.
 */
export function closeGaps(ends, maxMetres = 100000) {
  const pairs = [];
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      const d = metres(ends[i], ends[j]);
      if (d <= maxMetres) pairs.push([d, i, j]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const used = new Set();
  const out = [];
  for (const [, i, j] of pairs) {
    if (used.has(i) || used.has(j)) continue;
    used.add(i);
    used.add(j);
    out.push([ends[i], ends[j]]);
  }
  return out;
}
