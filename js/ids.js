// Map ids: UUIDv7 (RFC 9562), written in lowercase Crockford base32 so
// they're 26 characters in an address instead of 36. The first 48 bits are
// the creation time in ms, so ids sort by when the map was made; 74 bits
// are random, so ids made in different browsers won't collide and a local
// map can keep its id if it's ever uploaded.

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"; // Crockford: no i, l, o, u

/** A new id. `now` (ms) and `random` (fills a Uint8Array) are for tests. */
export function newId(now = Date.now(), random = (b) => crypto.getRandomValues(b)) {
  const b = random(new Uint8Array(16));
  let t = BigInt(Math.floor(now));
  for (let i = 5; i >= 0; i--) { b[i] = Number(t & 0xffn); t >>= 8n; }
  b[6] = (b[6] & 0x0f) | 0x70; // version 7
  b[8] = (b[8] & 0x3f) | 0x80; // variant 10
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  let s = "";
  for (let i = 0; i < 26; i++) { s = ALPHABET[Number(n & 31n)] + s; n >>= 5n; }
  return s;
}

/** Is this an id newId could have made? */
export const isId = (s) => typeof s === "string" && /^[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(s) && toUuid(s)[14] === "7";

/** The id as a standard UUID string (8-4-4-4-12). */
export function toUuid(id) {
  let n = 0n;
  for (const c of id) n = (n << 5n) | BigInt(ALPHABET.indexOf(c));
  const h = n.toString(16).padStart(32, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** When the map with this id was made (ms). */
export const idTime = (id) => parseInt(toUuid(id).replace(/-/g, "").slice(0, 12), 16);
