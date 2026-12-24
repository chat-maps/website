// SPDX-License-Identifier: AGPL-3.0-only
// A query with more than one statement giving rows is refused (js/sql/db.js): the page
// shows one result, and the others were lost without a word.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resultCount } from "../js/sql/sqltokens.js";

test("sql results: the statements that give rows, counted", () => {
  assert.equal(resultCount("select 1"), 1);
  assert.equal(resultCount("select 1;"), 1);
  assert.equal(resultCount("with x as (select 1) select * from x"), 1);
  assert.equal(resultCount("create temp table x as select 1; select * from x"), 1);
  assert.equal(resultCount("create temp table x as select 1; select * from x; select count(*) from x"), 2);
  assert.equal(resultCount("select 1; values (2)"), 2);
  // (Not a ; in a string, a quoted name or a comment.)
  assert.equal(resultCount("select 'a; select b' as x"), 1);
  assert.equal(resultCount(`select 1 as "x; select"`), 1);
  assert.equal(resultCount("select 1 -- ; select 2\n"), 1);
  assert.equal(resultCount("select 1 /* ; select 2 */"), 1);
});
