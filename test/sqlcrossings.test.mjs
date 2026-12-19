// The SQL page's crossings table's plan (js/sql/tables.js): what it reads, and which of the
// rows it reads it keeps, with an index built both ways round (#575) and with one before.
import test from "node:test";
import assert from "node:assert/strict";
import { TABLES } from "../js/sql/tables.js";

const like = (v) => [{ op: "like", v }];
// A batch of rows as the reader gives them (a and b as read), and which of a plan's j
// (2i: as read, 2i + 1: the other way round) it keeps, as "a & b".
const kept = (plan, rows) => {
  const b = { cols: { a: rows.map((r) => r[0]), b: rows.map((r) => r[1]) } };
  const out = [];
  for (let j = 0; j < rows.length * 2; j++) if (plan.test(b, j)) out.push(j & 1 ? `${rows[j >> 1][1]} & ${rows[j >> 1][0]}` : `${rows[j >> 1][0]} & ${rows[j >> 1][1]}`);
  return out;
};
// (The reader's answer, as said; what was asked, in asked.)
let reply = null;
const plan = (c, asked) => TABLES.crossings.plan(c, null, ({ crossUnder }) => { asked.push(crossUnder); return reply; });

test("crossings, both ways round: one street is enough, read under its name", () => {
  const said = []; reply = { both: true, pick: 0 };
  const p = plan({ a: like("king%") }, said);
  assert.deepEqual(said, [["king"]]);
  assert.equal(p.prefix, "king");
  // (Under "king": the rows with King first. Each kept as read, once.)
  assert.deepEqual(kept(p, [["King Street East", "Weber Street East"], ["King Street East", "Albert Street"], ["Kingsway Drive", "King Street East"]]), ["King Street East & Weber Street East", "King Street East & Albert Street", "Kingsway Drive & King Street East"]);
});

test("crossings, both ways round: with both streets, read under the one the reader picks", () => {
  const said = []; reply = { both: true, pick: 1 };
  const p = plan({ a: like("king%"), b: like("weber%") }, said);
  assert.deepEqual(said, [["king", "weber"]]);
  assert.equal(p.prefix, "weber");
  // (Under "weber": rows with Weber first, kept the other way round, as a and b were said.)
  assert.deepEqual(kept(p, [["Weber Street East", "King Street East"], ["Weber Street North", "Bridgeport Road"]]), ["King Street East & Weber Street East"]);
  reply = { both: true, pick: 0 };
  assert.equal(plan({ a: like("king%"), b: like("weber%") }, said).prefix, "king");
  // (b alone: under b's, a anything.)
  reply = { both: true, pick: 0 };
  const q = plan({ b: like("weber%") }, said);
  assert.equal(q.prefix, "weber");
  assert.deepEqual(kept(q, [["Weber Street East", "King Street East"]]), ["King Street East & Weber Street East"]);
});

test("crossings, an index built before #575: both streets, under the first word of the first in order", () => {
  const said = []; reply = { both: false, pick: 0 };
  assert.match(plan({ a: like("king%") }, said).error, /needs both streets/);
  const p = plan({ a: like("weber%"), b: like("king%") }, said);
  assert.equal(p.prefix, "king");
  assert.deepEqual(kept(p, [["King Street East", "Weber Street East"]]), ["Weber Street East & King Street East"]);
});
