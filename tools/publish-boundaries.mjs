// Publishes the boundary file (issue #67) to the chat-maps R2 bucket:
//
//   node tools/publish-boundaries.mjs [DIR]     (default out/boundaries/)
//
// DIR holds a build (tools/boundaries.mjs): boundaries.fgb, boundaries.idx
// and boundaries.json, the pointer, which names them as published:
// boundaries-<hash>.fgb and .idx. The .fgb (2.9 GB) is too big for the upload
// proxy (tools/media.mjs: one request per file), so this uploads the files in
// 50 MB parts to site/boundaries/parts/, with their SHA-256 sums, and starts
// the "Boundary file" workflow (.github/workflows/boundaries.yml). That joins
// the parts, checks the sums, publishes the build's files and then the
// pointer (a reader never sees a pointer to files not yet there), and
// deletes builds older than the one before.
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { upload } from "./media.mjs";

const PART = 50 * 1024 * 1024;
const dir = process.argv[2] || new URL("../out/boundaries/", import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), "boundaries-"));
const pointer = JSON.parse(readFileSync(join(dir, "boundaries.json"), "utf8"));
const sums = [];
try {
  // Published name <- local file.
  for (const [name, local] of [[pointer.fgb, "boundaries.fgb"], [pointer.idx, "boundaries.idx"], ["boundaries.json", "boundaries.json"]]) {
    const file = join(dir, local);
    const size = statSync(file).size;
    const whole = createHash("sha256");
    const fd = openSync(file, "r");
    const n = Math.ceil(size / PART);
    for (let k = 0; k < n; k++) {
      const buf = Buffer.alloc(Math.min(PART, size - k * PART));
      readSync(fd, buf, 0, buf.length, k * PART);
      whole.update(buf);
      const part = `${name}.${String(k).padStart(3, "0")}`;
      writeFileSync(join(tmp, part), buf);
      upload(join(tmp, part), `site/boundaries/parts/${part}`, "application/octet-stream");
      rmSync(join(tmp, part));
      console.log(`${part} (${k + 1} of ${n})`);
    }
    closeSync(fd);
    sums.push(`${whole.digest("hex")}  ${name}`);
  }
  writeFileSync(join(tmp, "sha256sums"), sums.join("\n") + "\n");
  upload(join(tmp, "sha256sums"), "site/boundaries/parts/sha256sums", "text/plain");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`parts of build ${pointer.version} uploaded; starting the Boundary file workflow`);
try {
  execFileSync("gh", ["workflow", "run", "boundaries.yml", "--ref", "main"], { stdio: "inherit" });
} catch {
  console.log("couldn't start it: run the Boundary file workflow by hand (GitHub Actions)");
}
