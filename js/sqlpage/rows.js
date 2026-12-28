// SPDX-License-Identifier: AGPL-3.0-only
// The SQL page's results table (sql.js show, #1014): every row, however many. Up to PLAIN
// rows, all of them drawn, as before. More, only those in view and a few either side
// (OVER), between two spacers as tall as the rows not drawn, so the page scrolls through
// all of them as one table. Its columns as wide as its first rows made them (WIDTH_ROWS),
// then fixed: a value wider than its column cut short with an ellipsis, not the table
// changing shape as it scrolls. Its rows all one height, as they are: one line each.
// Its header kept at the top of the view as it scrolls, any size (stick): not CSS's sticky,
// which keeps it within #out, which scrolls only across.

export const PLAIN = 1000;
export const OVER = 15;
export const WIDTH_ROWS = 200;

/** The rows to draw, [first, end): those in view, `top` to `bottom` (pixels from the first
 *  row's top) of `count` rows `height` tall, and `over` either side. */
export function rowsInView(top, bottom, height, count, over = OVER) {
  if (!(height > 0) || !count) return [0, Math.min(count, over)];
  const first = Math.max(0, Math.min(count, Math.floor(top / height)) - over);
  const end = Math.min(count, Math.max(first, Math.ceil(bottom / height) + over));
  return [first, end];
}

/** A table of `rows` (each an array, as `columns`), each cell made by cell(column, value, k, row);
 *  in `box`, which it's put in by the caller and scrolls by `scroller` (an element, or the
 *  page itself: null). -> { table, pick(i), row(i) }: pick(i) shows row i picked (scrolled
 *  to in its scroller, if it's not in view; not the page, which would leave the map, above
 *  the table on a phone; -1, none); row(i) its <tr> where it's drawn. A row's <tr> says its
 *  index: dataset.i. hover(i): row i marked as under the pointer on the map, and scrolled to
 *  as pick's is (-1, none). */
export function rowsTable(columns, rows, { cell, scroller = () => null }) {
  const table = document.createElement("table");
  const head = document.createElement("tr");
  for (const c of columns) head.append(Object.assign(document.createElement("th"), { textContent: c }));
  const thead = document.createElement("thead"), body = document.createElement("tbody");
  thead.append(head);
  table.append(thead, body);
  let picked = -1, hovered = -1;
  const make = (i) => {
    const tr = document.createElement("tr");
    tr.dataset.i = i;
    if (i === picked) tr.classList.add("picked");
    if (i === hovered) tr.classList.add("hovered");
    rows[i].forEach((v, k) => tr.append(cell(columns[k], v, k, i)));
    return tr;
  };
  const drawn = new Map(); // index -> its <tr>, those drawn
  const row = (i) => drawn.get(i) || null;
  // (Where the view is: the scroller's box, within the window's.)
  const view = () => {
    const s = scroller();
    const r = s ? s.getBoundingClientRect() : { top: 0, bottom: innerHeight };
    return [Math.max(0, r.top), Math.min(innerHeight, r.bottom)];
  };
  // The header at the view's top while the table's under it, its cells moved down as far
  // as its last row.
  let moved = 0;
  const stick = () => {
    const [t] = view();
    const r = table.getBoundingClientRect(), hh = head.getBoundingClientRect().height;
    const by = Math.round(Math.max(0, Math.min(t - r.top, r.height - 2 * hh)));
    if (by === moved) return;
    moved = by;
    for (const th of head.children) th.style.transform = by ? `translateY(${by}px)` : "";
  };
  let update = () => {};
  let queued = false;
  // (Any scroll on the page, whichever box: one capturing them all; gone with the table.)
  let sized = null;
  const later = () => {
    if (!table.isConnected) { removeEventListener("scroll", later, true); removeEventListener("resize", later); sized?.disconnect(); return; }
    if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; update(); stick(); }); }
  };
  const listen = () => {
    stick();
    addEventListener("scroll", later, { passive: true, capture: true });
    addEventListener("resize", later);
    // (And when it's another size with no scroll: its pane narrowed beside the map's drawer, say.)
    if (typeof ResizeObserver === "function") (sized = new ResizeObserver(later)).observe(table);
  };
  if (rows.length <= PLAIN) {
    rows.forEach((_, i) => { const tr = make(i); drawn.set(i, tr); body.append(tr); });
    const mark = (cls) => (i) => {
      for (const tr of body.querySelectorAll(`tr.${cls}`)) tr.classList.remove(cls);
      if (cls === "picked") picked = i; else hovered = i;
      const tr = row(i);
      // (Clear of the header: sql.css's scroll-margin.)
      if (tr) { tr.classList.add(cls); tr.style.scrollMarginTop = `${head.getBoundingClientRect().height}px`; if (scroller()) tr.scrollIntoView({ block: "nearest" }); }
    };
    return { table, pick: mark("picked"), hover: mark("hovered"), row, start: listen };
  }
  // Many: the spacers, and what's drawn between them.
  const spacer = () => { const tr = document.createElement("tr"); tr.className = "spacer"; tr.append(Object.assign(document.createElement("td"), { colSpan: columns.length })); return tr; };
  const above = spacer(), below = spacer();
  let height = 0, first = 0, end = 0;
  const place = (a, b) => {
    if (a === first && b === end) return;
    for (const [i, tr] of drawn) if (i < a || i >= b) { tr.remove(); drawn.delete(i); }
    // (New rows before those still drawn after the top spacer, the rest before the bottom one.)
    const kept = drawn.size > 0;
    const lead = document.createDocumentFragment(), tail = document.createDocumentFragment();
    for (let i = a; i < b; i++) {
      if (drawn.has(i)) continue;
      const tr = make(i);
      drawn.set(i, tr);
      (kept && i < first ? lead : tail).append(tr);
    }
    above.after(lead);
    below.before(tail);
    [first, end] = [a, b];
    above.firstChild.style.height = `${first * height}px`;
    below.firstChild.style.height = `${(rows.length - end) * height}px`;
  };
  update = () => {
    if (!table.isConnected || !height) return;
    const top0 = above.getBoundingClientRect().top;
    const [t, b] = view();
    place(...rowsInView(t - top0, b - top0, height, rows.length));
  };
  body.append(above, below);
  /** Once in the page: its widths and its rows' height measured, then only what's in view. */
  const start = () => {
    place(0, Math.min(rows.length, WIDTH_ROWS));
    const one = row(0);
    height = one ? one.getBoundingClientRect().height : 0;
    if (!height) return; // (Not shown: its first rows, as drawn.)
    const widths = [...head.children].map((th) => th.getBoundingClientRect().width);
    const cols = document.createElement("colgroup");
    for (const w of widths) cols.append(Object.assign(document.createElement("col"), { style: `width: ${Math.ceil(w)}px` }));
    table.prepend(cols);
    table.classList.add("fixed");
    table.style.width = `${Math.ceil(widths.reduce((a, b) => a + b, 0))}px`;
    // (Measured again: fixed, a row may be a little shorter or taller.)
    height = row(0).getBoundingClientRect().height || height;
    update();
    listen();
  };
  const mark = (cls) => (i) => {
    for (const tr of body.querySelectorAll(`tr.${cls}`)) tr.classList.remove(cls);
    if (cls === "picked") picked = i; else hovered = i;
    if (i < 0 || !height) return;
    // (Out of the scroller's view: scrolled to, it in the middle.)
    const s = scroller();
    const { top: t0, bottom: b } = s ? s.getBoundingClientRect() : { top: -Infinity, bottom: Infinity };
    const t = t0 + head.getBoundingClientRect().height; // (clear of the header)
    const at = above.getBoundingClientRect().top + i * height;
    if (at < t || at + height > b) {
      s.scrollTop += at - (t + b) / 2 + height / 2;
      update();
    }
    row(i)?.classList.add(cls);
  };
  return { table, pick: mark("picked"), hover: mark("hovered"), row, start };
}
