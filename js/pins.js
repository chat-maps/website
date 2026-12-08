// Pins: places you're weighing up (houses to see, hotels), dropped on the
// map by address ("35 Dekay St") or from the right-click popup, each with a
// label and a note. Saved with the map (spec.pins: [{lng, lat, label, note}]).
// Addresses are found in the OSM data itself (addr:housenumber and
// addr:street), so they never leave the browser.

export const PIN_COLOR = "#111827"; // Tailwind gray-900: unlike any layer colour

// "pin 35 Dekay St", "add 1234 Fort Street, Victoria", "35 dekay".
// With a pin verb it is an address for sure; otherwise only if nothing else
// reads the message (see js/interpret.js).
const PIN_VERB = String.raw`pin|mark|(?:drop|put|add|place)\s+an?\s+pin\s+(?:at|on|for)`;
const ADDRESS = new RegExp(String.raw`^(?:(${PIN_VERB})|add|show|find|where\s+is)?\s*(\d+[a-z]?)\s+([^\d,][^,]*?)\s*(?:,\s*(.+?))?\s*[.?!]?$`, "i");

/**
 * The address a message asks for, or null.
 * @returns {{number: string, street: string, place: string|null, explicit: boolean}|null}
 */
export function parseAddress(text) {
  const m = ADDRESS.exec(String(text).trim());
  if (!m || !/\p{L}{2}/u.test(m[3])) return null;
  return { number: m[2].toLowerCase(), street: m[3].replace(/\s+/g, " "), place: m[4] || null, explicit: !!m[1] };
}

// Street names, compared without case, accents, dots or their usual
// abbreviations ("Fort St." = "fort street").
const SHORT = {
  street: "st", avenue: "ave", av: "ave", road: "rd", drive: "dr", boulevard: "blvd", crescent: "cres", court: "ct",
  place: "pl", lane: "ln", terrace: "terr", highway: "hwy", parkway: "pkwy", circle: "cir", square: "sq", trail: "trl",
  saint: "st", north: "n", south: "s", east: "e", west: "w",
};
export const streetKey = (s) => ` ${String(s).normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/['’`]/g, "")
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => SHORT[w] || w).join(" ")} `;

const middle = (g) => {
  if (g.type === "Point") return g.coordinates;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk));
  walk(g.coordinates);
  return [(w + e) / 2, (s + n) / 2];
};
const round6 = (x) => Math.round(x * 1e6) / 1e6;

/**
 * The places among `features` (those with that house number) on a street
 * called `street`, one per street (and town): [{label, lng, lat}]. An address
 * mapped as both a point and a building counts once, at the point.
 */
export function addressMatches(features, { number, street }) {
  const want = streetKey(street);
  const byStreet = new Map(); // street -> its features
  for (const f of features) {
    const p = f.properties || {};
    if (String(p["addr:housenumber"] || "").toLowerCase().replace(/\s+/g, "") !== number || !p["addr:street"] || !f.geometry) continue;
    if (streetKey(p["addr:street"]).includes(want)) byStreet.set(p["addr:street"], [...(byStreet.get(p["addr:street"]) || []), f]);
  }
  // On one street, a town tells places apart; one without a town is the
  // same place as the one with (often a building beside its address point).
  const places = [];
  for (const fs of byStreet.values()) {
    const towns = [...new Set(fs.map((f) => f.properties["addr:city"]).filter(Boolean))];
    for (const town of towns.length > 1 ? towns : [null]) {
      const mine = town ? fs.filter((f) => f.properties["addr:city"] === town) : fs;
      places.push({ f: mine.find((f) => f.geometry.type === "Point") || mine[0], town });
    }
  }
  const showTown = places.some((x) => x.town);
  return places.map(({ f, town }) => {
    const p = f.properties;
    const [lng, lat] = middle(f.geometry);
    return { label: `${p["addr:housenumber"]} ${p["addr:street"]}${showTown && town ? `, ${town}` : ""}`, lng: round6(lng), lat: round6(lat) };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

/** A label for a pin dropped on a feature: its address, else its name, else "". */
export function pinLabelFor(props = {}) {
  if (props["addr:housenumber"] && props["addr:street"]) return `${props["addr:housenumber"]} ${props["addr:street"]}`;
  return props.name || "";
}

/** The pin at a point: the point of a point feature, else where was clicked. */
export function pinAt(feature, lngLat) {
  const [lng, lat] = feature?.geometry?.type === "Point" ? feature.geometry.coordinates : lngLat;
  return { lng: round6(lng), lat: round6(lat), label: pinLabelFor(feature?.properties), note: "" };
}

/** What a pin is called in lists: its label, or "Pin 2". */
export const pinName = (pin, i) => pin.label || `Pin ${i + 1}`;

/** The pins as GeoJSON points, numbered from 1 (n), for the map and exports. */
export function pinsGeoJSON(pins = []) {
  return {
    type: "FeatureCollection",
    features: pins.map((p, i) => ({ type: "Feature", properties: { n: i + 1, label: p.label || "", note: p.note || "" }, geometry: { type: "Point", coordinates: [p.lng, p.lat] } })),
  };
}

const escXml = (s) => String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);

/** SVG markup for the pins (numbered circles, labelled), given a lngLat → px projector. */
export function pinsSVG(pins = [], P) {
  if (!pins.length) return [];
  const out = [`<g id="pins" font-family="sans-serif">`];
  pins.forEach((p, i) => {
    const [x, y] = P([p.lng, p.lat]);
    out.push(`<circle cx="${x}" cy="${y}" r="10" fill="${PIN_COLOR}" stroke="#fff" stroke-width="2"/>`,
      `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-size="11" font-weight="700" fill="#fff">${i + 1}</text>`);
    if (p.label) out.push(`<text x="${x + 14}" y="${y}" dominant-baseline="central" font-size="13" font-weight="600" fill="${PIN_COLOR}" stroke="#fff" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${escXml(p.label)}</text>`);
  });
  out.push(`</g>`);
  return out;
}
