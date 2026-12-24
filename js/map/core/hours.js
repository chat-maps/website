// Opening hours (OpenStreetMap's opening_hours tag): whether a place is
// open at a time, and until when, or when it opens. Issue #6.
//
// Not the whole syntax (https://wiki.openstreetmap.org/wiki/Key:opening_hours),
// the forms almost every place uses:
//   24/7
//   Mo-Fr 08:00-17:00; Sa 10:00-14:00; Su off
//   Mo-Fr 11:00-14:00,17:00-22:00, Sa 17:00-23:00     (", " adds a rule)
//   Mo-Th 18:00-02:00                                  (past midnight)
//   11:00-22:00                                        (every day)
//   Mo-Fr,PH 08:00-17:00; PH off                       (public holidays: unknown, taken as ordinary days)
//   Sa 10:00+                                          (open-ended)
//   Oct-Apr Mo-Fr 08:00-16:00; May-Sep Mo-Fr 07:00-18:00
// Anything else (dates, week numbers, sunrise, "by appointment") isn't
// understood: parseHours returns null.

const DAYS = ["mo", "tu", "we", "th", "fr", "sa", "su"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_NAMES = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

// Every index from a to b, wrapping (Fr-Mo: Fr, Sa, Su, Mo).
const range = (a, b, n) => { const out = []; for (let i = a; ; i = (i + 1) % n) { out.push(i); if (i === b) return out; } };

/**
 * The rules of an opening_hours value: [{ months (1–12) or null, days
 * (0 = Monday) , spans: [[from, to] in minutes, to past 1440 for past
 * midnight], add (", ": adds to earlier rules, not instead) }]; null if
 * it isn't understood.
 */
export function parseHours(text) {
  let s = String(text ?? "").trim();
  if (!s) return null;
  if (/^24\/7$/.test(s)) return [{ months: null, days: ALL_DAYS, spans: [[0, 1440]], add: false }];
  s = s.replace(/\s+/g, " ").toLowerCase();
  let i = 0;
  const ws = () => { while (s[i] === " ") i++; };
  const peek = (re) => { re.lastIndex = i; const m = re.exec(s); return m && m.index === i ? m : null; };
  const take = (re) => { const m = peek(re); if (m) i += m[0].length; return m; };
  const word = (list) => { const m = peek(/[a-z]+/y); const k = m ? list.indexOf(m[0]) : -1; if (k < 0 || m[0].length !== list[k].length) return -1; i += m[0].length; return k; };

  function months() {
    if (!peek(new RegExp(`(?:${MONTHS.join("|")})\\b`, "y"))) return null;
    const out = new Set();
    do {
      ws();
      const a = word(MONTHS);
      if (a < 0) throw 0;
      // A date ("Dec 24"), not a month: not understood.
      if (peek(/ ?\d/y)) throw 0;
      const b = take(/ ?- ?/y) ? word(MONTHS) : a;
      if (b < 0) throw 0;
      for (const m of range(a, b, 12)) out.add(m + 1);
    } while (take(/ ?, ?(?=[a-z])/y) && peek(new RegExp(`(?:${MONTHS.join("|")})\\b`, "y")));
    take(/:(?= )/y); // "May-Sep: 10:00-19:00"
    return [...out];
  }
  function days() {
    if (!peek(/(?:mo|tu|we|th|fr|sa|su|ph|sh)\b/y)) return null;
    const out = new Set();
    let ordinary = false;
    do {
      ws();
      if (take(/ph\b/y)) continue; // public holidays: we don't know which days those are
      if (take(/sh\b/y)) continue; // school holidays: nor those
      const a = word(DAYS);
      if (a < 0) throw 0;
      if (peek(/\[/y)) throw 0; // "Mo[1]": the first Monday; not understood
      const b = take(/ ?- ?/y) ? word(DAYS) : a;
      if (b < 0) throw 0;
      for (const d of range(a, b, 7)) out.add(d);
      ordinary = true;
    } while (take(/ ?, ?(?=(?:mo|tu|we|th|fr|sa|su|ph|sh)\b)/y));
    take(/:(?= )/y); // "Mo-Fr: 08:00-17:00", a common slip
    return ordinary ? [...out].sort() : [];
  }
  const time = () => { const m = take(/(\d{1,2}):(\d\d)/y); if (!m || +m[2] > 59 || +m[1] > 48) throw 0; return +m[1] * 60 + +m[2]; };
  function spans() {
    const out = [];
    do {
      ws();
      const a = time();
      if (take(/\+/y)) { out.push([a, 1440]); continue; }
      if (!take(/ ?- ?/y)) throw 0;
      let b = time();
      if (b <= a) b += 1440; // past midnight
      take(/\+/y); // "21:00-24:00+": maybe later; taken as closing then
      out.push([a, b]);
    } while (take(/ ?, ?(?=\d{1,2}:\d\d)/y));
    return out;
  }

  const rules = [];
  try {
    let add = false;
    for (;;) {
      ws();
      const ms = months();
      ws();
      const ds = days();
      ws();
      let sp;
      if (take(/(?:off|closed)\b/y)) sp = [];
      else if (take(/open\b/y) || !peek(/\d/y)) sp = ds || ms ? [[0, 1440]] : null; // "Mo-Fr": all day
      else sp = spans();
      if (sp === null) throw 0;
      ws();
      if (take(/"[^"]*"/y)) ws(); // a comment after the rule: ignored
      // Only holidays ("PH off"): not a rule for any ordinary day.
      if (!(ds && ds.length === 0)) rules.push({ months: ms, days: ds || ALL_DAYS, spans: sp, add });
      ws();
      if (i >= s.length) break;
      if (take(/;/y)) add = false;
      else if (take(/,/y)) add = true;
      else throw 0;
    }
  } catch {
    return null;
  }
  return rules.length ? rules : null;
}

// Each weekday's spans in a month (1–12), from the rules in order.
function week(rules, month) {
  const w = ALL_DAYS.map(() => []);
  for (const r of rules) {
    if (r.months && !r.months.includes(month)) continue;
    for (const d of r.days) w[d] = r.add && r.spans.length ? [...w[d], ...r.spans] : [...r.spans];
  }
  return w;
}

/**
 * Whether it's open at a local time ({ day: 0 = Monday, minute: of the
 * day, month: 1–12 }): { open, until (minute of the day it closes; null
 * if it doesn't, in the coming week), opens ({ inDays, minute }; null if it
 * doesn't, in the coming week) }.
 */
export function openAt(rules, { day, minute, month }) {
  const w = week(rules, month);
  // Open spans on a line of minutes from this day's midnight: yesterday's past midnight, the week ahead.
  const line = [];
  for (let k = -1; k <= 7; k++) for (const [a, b] of w[(day + k + 7) % 7]) line.push([a + k * 1440, b + k * 1440]);
  line.sort((x, y) => x[0] - y[0]);
  // Joined where they touch (23:00-24:00 then 00:00-02:00; 24/7).
  const joined = [];
  for (const [a, b] of line) { const last = joined.at(-1); if (last && a <= last[1]) last[1] = Math.max(last[1], b); else joined.push([a, b]); }
  const now = joined.find(([a, b]) => a <= minute && minute < b);
  if (now) return { open: true, until: now[1] >= 7 * 1440 ? null : now[1] % 1440, closesInDays: Math.floor(now[1] / 1440), opens: null };
  const next = joined.find(([a]) => a > minute);
  return { open: false, until: null, opens: next && next[0] < 8 * 1440 ? { inDays: Math.floor(next[0] / 1440), minute: next[0] % 1440 } : null };
}

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** "open until 22:00", "open until midnight", "open 24 hours", "closed · opens 11:00", "closed · opens tomorrow 11:00", "closed · opens Mo 11:00". */
export function describeOpen(state, day) {
  if (state.open) return state.until === null ? "open 24 hours" : state.until === 0 ? "open until midnight" : `open until ${hhmm(state.until)}`;
  if (!state.opens) return "closed";
  const { inDays, minute } = state.opens;
  return `closed · opens ${inDays === 0 ? "" : inDays === 1 ? "tomorrow " : `${DAY_NAMES[(day + inDays) % 7]} `}${hhmm(minute)}`;
}

/** The local time in a time zone (IANA; undefined: this computer's): { day: 0 = Monday, minute, month }. */
export function localTime(date, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", month: "numeric", hourCycle: "h23" }).formatToParts(date).map((p) => [p.type, p.value]));
  return { day: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday), minute: (+parts.hour % 24) * 60 + +parts.minute, month: +parts.month };
}
