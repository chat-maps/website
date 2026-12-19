// For tests: goblin-rs, the build (#491), run as execFileSync runs a program. Built first,
// once a test file (cargo's own lock keeps test files building it at once in step; a no-op
// when it's built), or GOBLIN_RS: a goblin-rs built already.
import { execFileSync } from "node:child_process";

const root = new URL("..", import.meta.url).pathname;
let bin = process.env.GOBLIN_RS;
export function goblinRs() {
  if (!bin) {
    execFileSync("cargo", ["build", "--release", "--locked", "--quiet", "--manifest-path", `${root}tools/goblin-rs/Cargo.toml`], { stdio: ["ignore", "ignore", "inherit"] });
    bin = `${root}tools/goblin-rs/target/release/goblin-rs`;
  }
  return bin;
}
/** goblin-rs with these arguments ("themed", "kinds", "names", "columns", ...). (A name
 *  index without QRank, unless said: the tests have none.) */
export function goblin(args, opts = {}) {
  const env = { ...(opts.env || process.env) };
  if (args[0] === "names" && !env.QRANK) env.QRANK = "none";
  return execFileSync(goblinRs(), args, { ...opts, env });
}
