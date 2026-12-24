// Opening hours (js/map/core/hours.js) and open now (js/map/plugins/open). Issue #6.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHours, openAt, describeOpen, localTime } from "../js/map/core/hours.js";
import { enrichLayer, fitFields } from "../js/map/plugins/index.js";
import { layerSummary } from "../js/map/core/layerbar.js";
import { filterTest } from "../js/map/core/where.js";
import { stateOf, timeZoneAt } from "../js/map/plugins/open/index.js";

const MO = 0, TU = 1, FR = 4, SA = 5, SU = 6;
const at = (day, hm, month = 6) => { const [h, m] = hm.split(":").map(Number); return { day, minute: h * 60 + m, month }; };
const say = (text, t) => { const r = parseHours(text); assert.ok(r, `understood: ${text}`); return describeOpen(openAt(r, t), t.day); };

test("the common forms", () => {
  assert.equal(say("24/7", at(MO, "03:00")), "open 24 hours");
  assert.equal(say("Mo-Fr 08:00-17:00; Sa 10:00-14:00; Su off", at(MO, "09:00")), "open until 17:00");
  assert.equal(say("Mo-Fr 08:00-17:00; Sa 10:00-14:00; Su off", at(MO, "07:00")), "closed · opens 08:00");
  assert.equal(say("Mo-Fr 08:00-17:00; Sa 10:00-14:00; Su off", at(FR, "18:00")), "closed · opens tomorrow 10:00");
  assert.equal(say("Mo-Fr 08:00-17:00; Sa 10:00-14:00; Su off", at(SA, "15:00")), "closed · opens Mo 08:00");
  assert.equal(say("11:00-22:00", at(SU, "12:00")), "open until 22:00", "no days: every day");
  assert.equal(say("Mo-Fr 11:00-14:00,17:00-22:00", at(TU, "15:00")), "closed · opens 17:00");
  assert.equal(say("Mo-Fr: 08:00-17:00", at(TU, "12:00")), "open until 17:00", "a colon after the days");
  assert.equal(say("mo-fr 8:00 - 17:00", at(TU, "12:00")), "open until 17:00", "lower case, one-digit hour, spaced dash");
});

test("past midnight", () => {
  assert.equal(say("Fr-Sa 18:00-02:00", at(SA, "01:00")), "open until 02:00", "Friday's night, on Saturday");
  assert.equal(say("Fr-Sa 18:00-02:00", at(SU, "01:00")), "open until 02:00", "Saturday's night, on Sunday");
  assert.equal(say("Fr-Sa 18:00-02:00", at(MO, "01:00")), "closed · opens Fr 18:00");
  assert.equal(say("Mo-Su 00:00-24:00", at(TU, "23:59")), "open 24 hours", "every day all day joins up");
  assert.equal(say("Mo-Fr 08:00-24:00; Sa 00:00-03:00", at(FR, "23:00")), "open until 03:00", "joined across midnight");
});

test("later rules replace earlier ones for their days; ', ' adds", () => {
  assert.equal(say("Mo-Su 10:00-20:00; Su 12:00-16:00", at(SU, "11:00")), "closed · opens 12:00");
  assert.equal(say("Mo-Sa 10:00-20:00; Su off", at(SU, "11:00")), "closed · opens tomorrow 10:00");
  assert.equal(say("Mo-Fr 08:00-12:00, Sa 09:00-13:00", at(SA, "10:00")), "open until 13:00");
  assert.equal(say("Mo-Fr 08:00-12:00, Mo-Fr 13:00-17:00", at(MO, "14:00")), "open until 17:00", "added, not replaced");
});

test("holidays, months, open-ended", () => {
  assert.equal(say("Mo-Fr,PH 08:00-17:00; PH off", at(MO, "09:00")), "open until 17:00", "holidays: unknown, so ordinary days");
  assert.equal(say("Oct-Apr Mo-Fr 08:00-16:00; May-Sep Mo-Fr 07:00-18:00", at(MO, "17:00", 7)), "open until 18:00");
  assert.equal(say("Oct-Apr Mo-Fr 08:00-16:00; May-Sep Mo-Fr 07:00-18:00", at(MO, "17:00", 1)), "closed · opens tomorrow 08:00");
  assert.equal(say("Nov-Feb 10:00-16:00", at(MO, "12:00", 12)), "open until 16:00", "a range over the new year");
  assert.equal(say("Sa 10:00+", at(SA, "20:00")), "open until midnight", "open-ended: taken as till midnight");
  assert.equal(say("Mo-Fr 08:00-24:00", at(MO, "20:00")), "open until midnight");
  assert.equal(say('Mo-Fr 10:00-18:00 "ring the bell"', at(MO, "12:00")), "open until 18:00", "a comment after: ignored");
});

test("what it doesn't understand", () => {
  for (const v of ['"by appointment"', "sunrise-sunset", "Mo-Sa 10:00-17:00; Dec 25 off", "Su[1] 10:00-12:00", "until 22:00", "", "Mo-Fr 25:00-26:00x"]) assert.equal(parseHours(v), null, v);
});

test("local time in a time zone", () => {
  const d = new Date("2026-12-10T15:30:00Z"); // a Thursday
  assert.deepEqual(localTime(d, "America/Toronto"), { day: 3, minute: 10 * 60 + 30, month: 12 });
  assert.deepEqual(localTime(d, "Asia/Tokyo"), { day: 4, minute: 30, month: 12 }, "already Friday there");
});

let id = 0;
const place = (tags) => ({ type: "Feature", geometry: { type: "Point", coordinates: [-80.5, 43.45] }, properties: { "@type": "node", "@id": ++id, ...tags } });

test("open now: a breakdown to pick from, a fact", async () => {
  const thuNoon = new Date(2026, 11, 10, 12, 0); // local time: this computer's
  assert.equal(stateOf({ opening_hours: "Mo-Fr 09:00-17:00" }, thuNoon).now, "open");
  assert.equal(stateOf({ opening_hours: "Sa-Su 09:00-17:00" }, thuNoon).now, "closed");
  assert.equal(stateOf({ opening_hours: '"by appointment"' }, thuNoon).now, "unknown");
  assert.equal(stateOf({}, thuNoon), null);

  const layer = { tags: { amenity: "cafe" } };
  const fs = [
    place({ name: "Always", amenity: "cafe", opening_hours: "24/7" }),
    place({ name: "Never", amenity: "cafe", opening_hours: "Mo-Su off" }),
    place({ name: "Odd", amenity: "cafe", opening_hours: "by appointment" }),
    place({ name: "Silent", amenity: "cafe" }),
  ];
  const r = await enrichLayer(fs, layer, { bbox: [-81, 43, -80, 44] });
  const fields = fitFields(r.fields, r.features);
  const s = layerSummary({ type: "FeatureCollection", features: r.features }, {}, { fields });
  const b = s.breakdowns.find((x) => x.key === "open.now");
  assert.deepEqual(b.counts.map((c) => `${c.n} ${c.label}`), ["1 open now", "1 closed now", "1 hours not understood", "1 no hours given"]);
  // Its chips in the layer's panel are its filter (js/map/core/where.js).
  const only = (value) => r.features.filter((f) => filterTest([{ field: "open.now", op: "in", value: [value] }], fields)(f.properties)).map((f) => f.properties.name);
  assert.deepEqual(only("open"), ["Always"]);
  assert.deepEqual(only("none"), ["Silent"]);
  assert.equal(s.items.find((i) => i.name === "Always").facts[0], "open 24 hours");
  assert.equal(s.items.find((i) => i.name === "Never").facts[0], "closed");
});

test("no hours anywhere: no breakdown", async () => {
  const r = await enrichLayer([place({ name: "A", shop: "bakery" }), place({ name: "B", shop: "bakery" })], { tags: { shop: "bakery" } }, { bbox: [-81, 43, -80, 44] });
  const s = layerSummary({ type: "FeatureCollection", features: r.features }, {}, { fields: fitFields(r.fields, r.features) });
  assert.equal(s.breakdowns.find((x) => x.key === "open.now"), undefined);
});

test("read in the place's own time zone", () => {
  const pt = (lng, lat) => ({ geometry: { type: "Point", coordinates: [lng, lat] } });
  assert.equal(timeZoneAt(pt(-80.5, 43.45)), "America/Toronto");
  assert.equal(timeZoneAt(pt(2.35, 48.85)), "Europe/Paris");
  assert.equal(timeZoneAt({ geometry: { type: "Polygon", coordinates: [[[139.7, 35.68], [139.71, 35.68], [139.71, 35.69], [139.7, 35.68]]] } }), "Asia/Tokyo");
  // 15:30 UTC on a Thursday: 10:30 in Toronto, 16:30 in Paris, 00:30 Friday in Tokyo.
  const d = new Date("2026-12-10T15:30:00Z");
  const hours = { opening_hours: "Mo-Fr 09:00-17:00" };
  assert.equal(stateOf(hours, d, "America/Toronto").text, "open until 17:00");
  assert.equal(stateOf(hours, d, "Europe/Paris").text, "open until 17:00");
  assert.equal(stateOf(hours, d, "Asia/Tokyo").text, "closed · opens 09:00");
});
