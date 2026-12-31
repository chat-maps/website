// SPDX-License-Identifier: AGPL-3.0-only
// A program runs in a worker, inside a frame that's no part of the site (sandboxed: an origin of
// its own) and has no network (its CSP). All it can do is ask the page for the words, over one
// port: a stranger's program, from a link, can't read or fetch anything else. The frame thrown
// away stops it, a loop with no end too.

// The words, inside the worker. (Its text is what's used: nothing of this module's in it.)
/* c8 ignore start */
function inside() {
  let port, n = 0;
  const waiting = new Map(), open = new Set();
  const later = (v) => typeof v?.then === "function";
  const line = (things) => things.map((t) => (t && typeof t === "object" ? JSON.stringify(t) : String(t))).join(" ");
  // A line of the program's an error came from: its own file is the last blob loaded.
  const lineOf = (e) => { const m = /blob:[^\s)]*?:(\d+):\d+/.exec(e?.stack || ""); return m ? +m[1] : null; };
  const call = (word, ...args) => {
    const ask = (args) => new Promise((resolve, reject) => {
      waiting.set(++n, { resolve, reject });
      port.postMessage({ id: n, word, args });
    });
    // (An argument that's another word's answer, not waited for: waited for here. With none, asked
    // at once: in the order written, and before whatever goes wrong next.)
    const p = args.some(later) ? Promise.all(args).then(ask) : ask(args);
    open.add(p);
    const done = () => open.delete(p);
    p.then(done, done);
    return p;
  };
  // Where it was called from, for an error that comes back from the page.
  const from = (word, args) => {
    const at = new Error();
    return call(word, ...args).catch((e) => { e.line = lineOf({ stack: at.stack.split("\n").filter((l) => !l.includes(self.wordsUrl)).join("\n") }); throw e; });
  };
  const words = {
    sql(text, ...values) {
      if (!Array.isArray(text)) return from("sql", [String(text), []]);
      return Promise.all(values).then((values) => from("sql", [text.reduce((all, t, i) => `${all}:v${i - 1}${t}`), values.map((v) => (v && typeof v === "object" ? JSON.stringify(v) : v))]));
    },
    say: (...things) => from("say", [things.some(later) ? Promise.all(things).then(line) : line(things)]),
    ask: (question, answer = "") => from("ask", [question, answer]),
    map: (rows, how = {}) => from("map", [rows, how]),
    table: (rows) => from("table", [rows]),
    click: () => from("click", []),
    here: () => from("here", []),
    random: (list) => list[Math.floor(Math.random() * list.length)],
  };
  Object.assign(self, words);
  const failed = (e) => port.postMessage({ failed: String(e?.message ?? e), line: e?.line ?? lineOf(e) });
  self.addEventListener("unhandledrejection", (e) => { e.preventDefault(); failed(e.reason); });
  self.onmessage = async ({ data, ports }) => {
    self.onmessage = null;
    port = ports[0];
    port.onmessage = ({ data: m }) => {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error != null) w?.reject(new Error(m.error)); else w?.resolve(m.value);
    };
    try {
      await self.program();
      while (open.size) await Promise.allSettled([...open]);
      port.postMessage({ done: true });
    } catch (e) { failed(e); }
  };
}
/* c8 ignore stop */

// The frame's own page: it makes the worker of the words and the program, each a file of its own.
// (The program's first line is on the file's first, so an error's line is the program's.)
const FRAME = `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:"><script>
onmessage = ({ data, ports }) => {
  onmessage = null;
  const file = (text) => URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
  const words = file(data.words), program = file("self.program = async () => { 'use strict'; " + data.code + "\\n};");
  const w = new Worker(file("self.wordsUrl = " + JSON.stringify(words) + "; importScripts(self.wordsUrl, " + JSON.stringify(program) + ");"));
  w.onerror = (e) => { e.preventDefault(); parent.postMessage({ broken: e.message || "it couldn't start", line: e.lineno || null }, "*"); };
  w.postMessage(null, ports);
};
</script>`;

/**
 * Runs a program: `words` are what its words do ({ sql: async (…args) => value, … }).
 * Calls done() at its end, or failed(message, line). Returns { stop }.
 */
export function start(code, { words, done, failed }) {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.hidden = true;
  frame.srcdoc = FRAME;
  const { port1, port2 } = new MessageChannel();
  let live = true;
  const stop = () => { live = false; port1.close(); frame.remove(); removeEventListener("message", heard); };
  const end = (then) => { if (live) { stop(); then(); } };
  const heard = (e) => { if (e.source === frame.contentWindow && e.data?.broken) end(() => failed(String(e.data.broken).replace(/^Uncaught /, "").replace(/Failed to execute 'importScripts' on 'WorkerGlobalScope': /, ""), e.data.line)); };
  addEventListener("message", heard);
  port1.onmessage = async ({ data: m }) => {
    if (m.done) return end(done);
    if (m.failed != null) return end(() => failed(String(m.failed), m.line));
    let out;
    try {
      if (!Object.hasOwn(words, m.word)) throw new Error(`no word ${m.word}`);
      out = { id: m.id, value: await words[m.word](...m.args) };
    } catch (e) { out = { id: m.id, error: String(e?.message ?? e) }; }
    if (live) port1.postMessage(out);
  };
  frame.addEventListener("load", () => frame.contentWindow?.postMessage({ code, words: `(${inside})();` }, "*", [port2]), { once: true });
  document.body.append(frame);
  return { stop };
}
