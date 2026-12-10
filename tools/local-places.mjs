// A fetch for the place index without the site, for tests and the bench:
// data/places.json from the repo, and the index file it names from
// out/places/ (where tools/build-places-osm.mjs writes it), downloaded there
// from the bucket the first time. Answers Range requests as the bucket does.
// Other requests go to `other`, if given.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const root = new URL("../", import.meta.url);

// (`pointer` and `dir`: another index and where to keep it, for tests of this.)
export function localPlacesFetch(other, { pointer = JSON.parse(readFileSync(new URL("data/places.json", root), "utf8")), dir = new URL("out/places/", root) } = {}) {
  let file = null;
  // Test files run in parallel processes, and may all download it at once:
  // each into a file of its own, renamed into place whole. The name holds
  // the start of the file's sha256 (places-<hash>.bin): a copy that doesn't
  // match, cut short or mixed up by an earlier run, is downloaded again.
  const indexFile = (url) => {
    if (file) return file;
    const name = url.split("/").pop();
    const path = new URL(name, dir).pathname;
    const want = /^places-([0-9a-f]+)\.bin$/.exec(name)?.[1];
    const good = (bytes) => !want || createHash("sha256").update(bytes).digest("hex").startsWith(want);
    if (existsSync(path)) {
      const bytes = readFileSync(path);
      if (good(bytes)) return (file = bytes);
    }
    mkdirSync(dir, { recursive: true });
    const part = `${path}.${process.pid}.part`;
    execFileSync("curl", ["-sSf", "-o", part, url]);
    const bytes = readFileSync(part);
    if (!good(bytes)) {
      rmSync(part, { force: true });
      throw new Error(`place index: ${url} doesn't match its hash`);
    }
    renameSync(part, path);
    return (file = bytes);
  };
  return async (url, init) => {
    if (url === "data/places.json") return new Response(JSON.stringify(pointer));
    if (url !== pointer.url) return other ? other(url, init) : new Response("", { status: 404 });
    const bytes = indexFile(url);
    const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range ?? "");
    if (!m) return new Response(bytes);
    const a = Number(m[1]);
    const b = Math.min(Number(m[2]), bytes.length - 1);
    return new Response(bytes.subarray(a, b + 1), { status: 206, headers: { "content-range": `bytes ${a}-${b}/${bytes.length}` } });
  };
}
