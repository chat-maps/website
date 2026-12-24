import test from "node:test";
import assert from "node:assert/strict";
import { askOf, MAX_ASK } from "../js/map/core/ask.js";

test("/map?q=… carries a request to run", () => {
  assert.equal(askOf("?q=parks+and+schools+in+Guelph%2C+ON"), "parks and schools in Guelph, ON");
  assert.equal(askOf("?q=%20%20bus%20%0A routes  "), "bus routes");
  assert.equal(askOf("?q="), null);
  assert.equal(askOf("?other=1"), null);
  assert.equal(askOf(""), null);
  assert.equal(askOf("?q=" + "a".repeat(MAX_ASK + 50)).length, MAX_ASK);
});
