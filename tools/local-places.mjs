// A fetch for the place index without the site, for tests and the bench:
// data/places.json from the repo, and the index file it names from
// out/places/ (where tools/build-places-osm.mjs writes it), downloaded there
// from the bucket the first time. Answers Range requests as the bucket does.
// Other requests go to `other`, if given.

import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { execFileSync } from "node:child_process";

const root = new URL("../", import.meta.url);

export function localPlacesFetch(other) {
  const pointer = JSON.parse(readFileSync(new URL("data/places.json", root), "utf8"));
  let file = null;
  const indexFile = (url) => {
    if (file) return file;
    const path = new URL(`out/places/${url.split("/").pop()}`, root).pathname;
    if (!existsSync(path)) {
      mkdirSync(new URL("out/places/", root), { recursive: true });
      execFileSync("curl", ["-sSf", "-o", `${path}.part`, url]);
      renameSync(`${path}.part`, path);
    }
    return (file = readFileSync(path));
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
