// QRank as goblin-rs names reads it (QRANK: Wikimedia's "Entity,QRank" CSV, here
// uncompressed), from the SQLite copy hikeratlas/qrank publishes on GitHub (a table
// qrank(id, qrank): Q<id>'s QRank), which downloads much faster than
// qrank.toolforge.org's qrank.csv.gz:
//
//   curl -sSfL -o qrank.db https://github.com/hikeratlas/qrank/releases/download/latest/qrank.db
//   node tools/goblin/qrankcsv.mjs qrank.db qrank.csv

import { DatabaseSync } from "node:sqlite";
import { openSync, writeSync, closeSync, renameSync } from "node:fs";

const [db, out] = process.argv.slice(2);
if (!db || !out) {
  console.error("usage: node tools/goblin/qrankcsv.mjs QRANK_DB OUT_CSV");
  process.exit(2);
}
const rows = new DatabaseSync(db, { readOnly: true }).prepare("SELECT id, qrank FROM qrank");
const fd = openSync(out + ".part", "w");
let buf = "Entity,QRank\n", n = 0;
for (const r of rows.iterate()) {
  buf += `Q${r.id},${r.qrank}\n`;
  if (buf.length > 1 << 20) { writeSync(fd, buf); buf = ""; }
  n++;
}
writeSync(fd, buf);
closeSync(fd);
renameSync(out + ".part", out);
console.log(`${n} items`);
