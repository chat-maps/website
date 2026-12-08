// Turns a session log (the app's "Copy session log") into bench case
// skeletons, to paste into tools/bench-cases.mjs once their expect is filled
// in. Each message becomes a case that replays the messages before it, so it
// starts from the map the user had. Every third message is marked for the
// held-out set.
//
//   node tools/log-cases.mjs session-log.txt [--start city|view]
//
// The app's reply to each message is printed under it, as a reminder of what
// happened (not necessarily what should have).

import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const i = args.indexOf("--start");
const start = i >= 0 ? args.splice(i, 2)[1] : null;
const text = readFileSync(args[0] || 0, "utf8");

// "[01:00:46.260] user: show high frequency bus routes", then indented lines.
const events = [];
for (const line of text.split("\n")) {
  const m = /^\[[\d:.]+\] (\w+): (.*)$/.exec(line);
  if (m) events.push({ who: m[1], text: m[2] });
  else if (events.length && /^\s/.test(line)) events.at(-1).text += "\n" + line.trim();
}

// The area at the start: places set before the first message, else the view.
const firstUser = events.findIndex((e) => e.who === "user");
const area = events.slice(0, firstUser).filter((e) => e.who === "app" && e.text.startsWith("area → ")).at(-1)?.text.slice(7);
const startKey = start || (area && area !== "the map view" ? "city" : "view");

const said = [];
let n = 0;
for (const [k, e] of events.entries()) {
  if (e.who !== "user") continue;
  const msg = e.text.split("\n")[0];
  // Undo isn't the parser's job: drop the undone message from the replay.
  if (/^\s*(undo|go back)\b/i.test(msg)) {
    said.pop();
    continue;
  }
  said.push(msg);
  n++;
  const reply = events.slice(k + 1).find((x) => x.who === "app" || x.who === "user");
  const set = n % 3 === 0 ? "HOLDOUT" : "CASES";
  console.log(`// ${set}${area ? ` (area at the start: ${area})` : ""}; the app replied: ${reply && reply.who === "app" ? reply.text.replace(/\n/g, " ").slice(0, 160) : "nothing"}`);
  console.log(`c("real", "${startKey}", ${JSON.stringify(said.length === 1 ? said[0] : [...said])}, { /* expect */ }),`);
}
