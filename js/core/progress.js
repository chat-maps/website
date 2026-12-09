// The progress card over the map: what's happening, a bar (filled when the
// fraction is known, sweeping when it isn't), details and elapsed time.

export function createProgress(root) {
  const label = root.querySelector(".p-label");
  const detail = root.querySelector(".p-detail");
  const time = root.querySelector(".p-time");
  const bar = root.querySelector(".p-bar");
  const fill = root.querySelector(".p-fill");
  let t0 = 0;
  let timer = null;

  const tick = () => {
    const s = Math.floor((performance.now() - t0) / 1000);
    time.textContent = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  };

  return {
    /** fraction: 0..1, or null when unknown. */
    show({ label: l, detail: d = "", fraction = null }) {
      if (root.hidden) {
        root.hidden = false;
        t0 = performance.now();
        timer = setInterval(tick, 1000);
      }
      tick();
      label.textContent = l;
      const known = typeof fraction === "number" && isFinite(fraction);
      const pct = known ? Math.round(Math.min(Math.max(fraction, 0), 1) * 100) : null;
      detail.textContent = [known ? `${pct}%` : "", d].filter(Boolean).join(" · ");
      bar.classList.toggle("indeterminate", !known);
      fill.style.width = known ? `${pct}%` : "";
      if (known) bar.setAttribute("aria-valuenow", pct);
      else bar.removeAttribute("aria-valuenow");
    },
    hide() {
      root.hidden = true;
      clearInterval(timer);
      timer = null;
    },
  };
}
