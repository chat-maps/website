// Unit tests for js/map/core/xlsx.js. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readXlsx, formatKind, excelDate } from "../js/map/core/xlsx.js";
import { makeXlsx } from "./xlsx.helper.mjs";

test("xlsx: sheets, shared strings, numbers, dates, money, percentages and links", async () => {
  const bytes = await makeXlsx([
    { name: "Listings", rows: [
      ["Address", "Link", "Listed", "Price", "Beds", "Over asking", "Notes"],
      ["12 Elm St", { s: "link", link: "https://example.com/listing?a=1&b=2" }, { n: 46057, style: "date" }, { n: 950000, style: "money" }, 3, { n: 0.0194, style: "percent" }, "Tom & Jerry's <fave>"],
      ["", null, null, null, null, null, null],
      ["7 Oak Ave", null, null, { n: 1200000, style: "money" }, 4],
    ] },
    { name: "Criteria", rows: [["- big kitchen"]] },
  ]);
  const { sheets } = await readXlsx(bytes);
  assert.deepEqual(sheets.map((s) => s.name), ["Listings", "Criteria"]);
  const [head, a, blank, b] = sheets[0].rows;
  assert.deepEqual(head.map((c) => c.v), ["Address", "Link", "Listed", "Price", "Beds", "Over asking", "Notes"]);
  assert.deepEqual(a[1], { v: "link", kind: "text", link: "https://example.com/listing?a=1&b=2" });
  assert.deepEqual(a[2], { v: "2026-02-04", kind: "date" });
  assert.deepEqual(a[3], { v: 950000, kind: "money" });
  assert.deepEqual(a[4], { v: 3, kind: "number" });
  assert.deepEqual(a[5], { v: 0.0194, kind: "percent" });
  assert.equal(a[6].v, "Tom & Jerry's <fave>");
  assert.ok(blank.every((c) => c === null), "an empty string is no value");
  assert.equal(b[0].v, "7 Oak Ave");
  assert.equal(b[3].v, 1200000);
  assert.equal(sheets[1].rows[0][0].v, "- big kitchen");
});

test("xlsx: not a zip says so", async () => {
  await assert.rejects(readXlsx(new TextEncoder().encode("<html>Sign in</html>")), /not a zip/);
});

test("xlsx: number formats", () => {
  assert.equal(formatKind("[$$]#,##0"), "money"); // as Google Sheets writes it
  assert.equal(formatKind('"$"#,##0.00'), "money");
  assert.equal(formatKind("#,##0 [$€-407]"), "money");
  assert.equal(formatKind("[$-409]yyyy-mm-dd"), "date");
  assert.equal(formatKind("0.00%"), "percent");
  assert.equal(formatKind("yyyy mmmm"), "date");
  assert.equal(formatKind("m-d"), "date");
  assert.equal(formatKind("#,##0.00"), "number");
  assert.equal(formatKind("General"), "number");
  assert.equal(formatKind('0 "days"'), "number");
  assert.equal(formatKind("[Red]0.0"), "number");
});

test("xlsx: Excel day numbers as dates", () => {
  assert.equal(excelDate(46057), "2026-02-04");
  assert.equal(excelDate(46057.5), "2026-02-04T12:00");
});
