// The SQL page's result cells (sql.js): what a value links to.
const OSM = { n: "node", w: "way", r: "relation" };
// An OSM id's page on openstreetmap.org, for a value shaped like one, n, w or r and a
// number (w45), in any column (a join's other_osm). Else null.
export function osmUrl(v) {
  const m = typeof v === "string" && /^([nwr])(\d+)$/.exec(v);
  return m ? `https://www.openstreetmap.org/${OSM[m[1]]}/${m[2]}` : null;
}

// A value that's a web address, the whole of it, http or https (a website tag): where it goes,
// and what it says, shorter (no https://, www. or the last /; long ones cut). Or one written as
// [text](https://…), as Markdown has it: that text (a query's own: "map", "photo"). Else null (#1345).
export function webLink(v) {
  if (typeof v !== "string") return null;
  const md = /^\[([^\]\n]{1,200})\]\((https?:\/\/\S+)\)$/i.exec(v);
  const url = md ? md[2] : v;
  if (!/^https?:\/\/\S+$/i.test(url)) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (md) return { href: u.href, text: md[1], title: u.href };
  const short = url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
  return { href: u.href, text: short.length > 60 ? `${short.slice(0, 59)}…` : short, title: url };
}
