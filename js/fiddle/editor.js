// SPDX-License-Identifier: AGPL-3.0-only
// The fiddle's editor: Monaco (from unpkg, as MapLibre is), with completion and hover help
// for osm, log and show from ./osm.d.ts, and a quiet theme. If Monaco doesn't load, the
// page's textarea stays: { value, focus } either way, and Ctrl+Enter calls onRun.

const MONACO = "https://unpkg.com/monaco-editor@0.52.2/min/vs";

function loadMonaco() {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `${MONACO}/loader.js`;
    s.onerror = () => reject(new Error("monaco: loader didn't load"));
    s.onload = () => {
      // Its workers come from another origin: start each from a same-origin blob.
      self.MonacoEnvironment = {
        getWorkerUrl: () => URL.createObjectURL(new Blob([`self.MonacoEnvironment={baseUrl:"${MONACO}/../"};importScripts("${MONACO}/base/worker/workerMain.js");`], { type: "text/javascript" })),
      };
      self.require.config({ paths: { vs: MONACO } });
      self.require(["vs/editor/editor.main"], () => resolve(self.monaco), reject);
    };
    document.head.append(s);
  });
}

// Subtle: ink for code, muted comments, a little colour for strings, numbers and keywords.
const THEME = {
  base: "vs",
  inherit: true,
  rules: [
    { token: "", foreground: "1d2433" },
    { token: "comment", foreground: "8a919c", fontStyle: "italic" },
    { token: "keyword", foreground: "6a4fa3" },
    { token: "string", foreground: "2f7a4d" },
    { token: "number", foreground: "a05a1c" },
    { token: "regexp", foreground: "a05a1c" },
    { token: "delimiter", foreground: "6b7280" },
    { token: "type", foreground: "2a5db0" },
  ],
  colors: {
    "editor.background": "#ffffff",
    "editor.lineHighlightBackground": "#f6f7f9",
    "editorLineNumber.foreground": "#c3c8cf",
    "editorLineNumber.activeForeground": "#6b7280",
    "editorIndentGuide.background1": "#eef0f3",
  },
};

export async function makeEditor(textarea, { onRun }) {
  const plain = {
    get value() { return textarea.value; },
    set value(v) { textarea.value = v; },
    focus: () => textarea.focus(),
  };
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onRun(); }
    if (e.key === "Tab") { e.preventDefault(); const at = textarea.selectionStart; textarea.setRangeText("  ", at, textarea.selectionEnd, "end"); }
  });

  let monaco, types;
  try {
    [monaco, types] = await Promise.all([loadMonaco(), fetch(new URL("./osm.d.ts", import.meta.url)).then((r) => r.text())]);
  } catch (err) {
    console.warn("osmfiddle: plain editor,", err);
    return plain;
  }
  const js = monaco.languages.typescript.javascriptDefaults;
  js.setCompilerOptions({ target: monaco.languages.typescript.ScriptTarget.ESNext, allowNonTsExtensions: true, lib: ["esnext"] });
  // The code is a function's body: a return, and an await, at the top are fine.
  js.setDiagnosticsOptions({ diagnosticCodesToIgnore: [1108, 1375, 1378, 7044] });
  js.addExtraLib(types, "ts:osm.d.ts");
  monaco.editor.defineTheme("fiddle", THEME);

  const host = document.createElement("div");
  host.id = textarea.id;
  host.className = "editor";
  textarea.replaceWith(host);
  const ed = monaco.editor.create(host, {
    value: textarea.value,
    language: "javascript",
    theme: "fiddle",
    fontSize: 13,
    lineHeight: 20,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    tabSize: 2,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    automaticLayout: true,
    renderLineHighlight: "line",
    overviewRulerLanes: 0,
    padding: { top: 10 },
    lineNumbersMinChars: 3,
    fixedOverflowWidgets: true,
    wordWrap: "on",
  });
  ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, onRun);
  return {
    get value() { return ed.getValue(); },
    set value(v) { ed.setValue(v); },
    focus: () => ed.focus(),
  };
}
