// SPDX-License-Identifier: AGPL-3.0-only
// A page left open for days reads a planet build that's since been deleted (#1464): its reads
// start failing, "HTTP 404". When one does, and the site's live build is another by now, the page
// says so, with a button to reload it. With ?latest (#640), the edits' layers are deleted two hours
// after others replace them: the same is said then.
import { LIVE_GOBLIN, LIVE_NAMES } from "../shared/live.js";

/** The builds a live.js names, from its text: [the map's data, the name index]. */
export const buildsOf = (js) => ["LIVE_GOBLIN", "LIVE_NAMES"].map((k) => new RegExp(`^export const ${k} = "([a-z0-9-]+)";`, "m").exec(js)?.[1]);

/**
 * What to tell a failed read's error: gone(message). `show` is called, once, if it was a file not
 * there and the site has another live build. (A failure to find out: asked again at the next one,
 * a minute later at the soonest.) mine: the page's own builds. pinned: it was given its build by
 * its address (?goblin=), which reloading wouldn't change; not so of a layer.
 */
export function goneWatch({ show, fetch = (...a) => globalThis.fetch(...a), mine = [LIVE_GOBLIN, LIVE_NAMES], pinned = false, now = () => Date.now() }) {
  let shown = false, asked = -Infinity;
  return async (message) => {
    if (!shown && /\.layer: HTTP 404\b/.test(message || "")) { shown = true; return show(); }
    if (shown || pinned || !/\bHTTP 404\b/.test(message || "") || now() - asked < 60_000) return;
    asked = now();
    try {
      const res = await fetch("/js/shared/live.js", { cache: "no-store" });
      if (!res.ok) return;
      const live = buildsOf(await res.text());
      if (!live.every(Boolean) || live.every((n, i) => n === mine[i]) || shown) return;
      shown = true;
      show();
    } catch {}
  };
}

function bar() {
  const p = document.createElement("div");
  p.setAttribute("role", "alert");
  p.style.cssText = "position:fixed;z-index:10000;top:12px;left:50%;transform:translateX(-50%);max-width:calc(100vw - 24px);box-sizing:border-box;display:flex;gap:12px;align-items:center;padding:10px 14px;border-radius:8px;background:#1f2937;color:#fff;font:14px/1.4 system-ui,sans-serif;box-shadow:0 2px 12px rgba(0,0,0,.35)";
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = "Reload";
  b.style.cssText = "flex:none;padding:6px 12px;border:0;border-radius:6px;background:#fff;color:#1f2937;font:inherit;font-weight:600;cursor:pointer";
  b.addEventListener("click", () => location.reload());
  p.append("There's newer map data, and the data this page was using is gone.", b);
  document.body.append(p);
}

const given = typeof location !== "undefined" && ["goblin", "names", "goblinurl", "namesurl", "cut"].some((k) => new URLSearchParams(location.search).has(k));
/** The page's own: gone(message) for any failed read of a build's files. (Off a page, nothing.) */
export const gone = typeof document === "undefined" ? async () => {} : goneWatch({ show: bar, pinned: given });
