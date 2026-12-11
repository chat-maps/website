// A fetch for the place index without the site, for tests and the bench:
// the pointer (PLACES, in the bucket), and the index file it names from
// out/places/, downloaded there
// from the bucket the first time. Answers Range requests as the bucket does.
// Other requests go to `other`, if given.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { PLACES, resolve } from "../js/core/places.js";

const root = new URL("../", import.meta.url);

/**
 * The current pointer, from the bucket; kept in out/places/latest.json, which
 * is used when the bucket can't be reached (offline).
 */
export function currentPointer(dir = new URL("out/places/", root)) {
  const kept = new URL("latest.json", dir).pathname;
  try {
    const json = execFileSync("curl", ["-sSf", "-H", "Cache-Control: no-cache", PLACES], { encoding: "utf8" });
    const pointer = JSON.parse(json);
    mkdirSync(dir, { recursive: true });
    writeFileSync(kept, json);
    return pointer;
  } catch (e) {
    if (!existsSync(kept)) throw e;
    console.error(`place index: ${PLACES} unreachable; using the copy in ${kept}`);
    return JSON.parse(readFileSync(kept, "utf8"));
  }
}

// (`pointer` and `dir`: another index and where to keep it, for tests of this.)
export function localPlacesFetch(other, { dir = new URL("out/places/", root), pointer = currentPointer(dir) } = {}) {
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
  // (The pointer names the index relative to itself; absolute in older pointers.)
  const indexUrl = resolve(pointer.url, PLACES);
  return async (url, init) => {
    if (url === PLACES) return new Response(JSON.stringify(pointer));
    if (url !== indexUrl) return other ? other(url, init) : new Response("", { status: 404 });
    const bytes = indexFile(url);
    const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range ?? "");
    if (!m) return new Response(bytes);
    const a = Number(m[1]);
    const b = Math.min(Number(m[2]), bytes.length - 1);
    return new Response(bytes.subarray(a, b + 1), { status: 206, headers: { "content-range": `bytes ${a}-${b}/${bytes.length}` } });
  };
}
