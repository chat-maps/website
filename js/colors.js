// Colours: Tailwind CSS's palette (v3 values, MIT licence, © Tailwind Labs),
// used both for the default colours of new layers and for colour names in
// requests ("make the parks dark green", "emerald-600", "brown").

const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];

const hues = {
  slate: "f8fafc f1f5f9 e2e8f0 cbd5e1 94a3b8 64748b 475569 334155 1e293b 0f172a 020617",
  gray: "f9fafb f3f4f6 e5e7eb d1d5db 9ca3af 6b7280 4b5563 374151 1f2937 111827 030712",
  zinc: "fafafa f4f4f5 e4e4e7 d4d4d8 a1a1aa 71717a 52525b 3f3f46 27272a 18181b 09090b",
  neutral: "fafafa f5f5f5 e5e5e5 d4d4d4 a3a3a3 737373 525252 404040 262626 171717 0a0a0a",
  stone: "fafaf9 f5f5f4 e7e5e4 d6d3d1 a8a29e 78716c 57534e 44403c 292524 1c1917 0c0a09",
  red: "fef2f2 fee2e2 fecaca fca5a5 f87171 ef4444 dc2626 b91c1c 991b1b 7f1d1d 450a0a",
  orange: "fff7ed ffedd5 fed7aa fdba74 fb923c f97316 ea580c c2410c 9a3412 7c2d12 431407",
  amber: "fffbeb fef3c7 fde68a fcd34d fbbf24 f59e0b d97706 b45309 92400e 78350f 451a03",
  yellow: "fefce8 fef9c3 fef08a fde047 facc15 eab308 ca8a04 a16207 854d0e 713f12 422006",
  lime: "f7fee7 ecfccb d9f99d bef264 a3e635 84cc16 65a30d 4d7c0f 3f6212 365314 1a2e05",
  green: "f0fdf4 dcfce7 bbf7d0 86efac 4ade80 22c55e 16a34a 15803d 166534 14532d 052e16",
  emerald: "ecfdf5 d1fae5 a7f3d0 6ee7b7 34d399 10b981 059669 047857 065f46 064e3b 022c22",
  teal: "f0fdfa ccfbf1 99f6e4 5eead4 2dd4bf 14b8a6 0d9488 0f766e 115e59 134e4a 042f2e",
  cyan: "ecfeff cffafe a5f3fc 67e8f9 22d3ee 06b6d4 0891b2 0e7490 155e75 164e63 083344",
  sky: "f0f9ff e0f2fe bae6fd 7dd3fc 38bdf8 0ea5e9 0284c7 0369a1 075985 0c4a6e 082f49",
  blue: "eff6ff dbeafe bfdbfe 93c5fd 60a5fa 3b82f6 2563eb 1d4ed8 1e40af 1e3a8a 172554",
  indigo: "eef2ff e0e7ff c7d2fe a5b4fc 818cf8 6366f1 4f46e5 4338ca 3730a3 312e81 1e1b4b",
  violet: "f5f3ff ede9fe ddd6fe c4b5fd a78bfa 8b5cf6 7c3aed 6d28d9 5b21b6 4c1d95 2e1065",
  purple: "faf5ff f3e8ff e9d5ff d8b4fe c084fc a855f7 9333ea 7e22ce 6b21a8 581c87 3b0764",
  fuchsia: "fdf4ff fae8ff f5d0fe f0abfc e879f9 d946ef c026d3 a21caf 86198f 701a75 4a044e",
  pink: "fdf2f8 fce7f3 fbcfe8 f9a8d4 f472b6 ec4899 db2777 be185d 9d174d 831843 500724",
  rose: "fff1f2 ffe4e6 fecdd3 fda4af fb7185 f43f5e e11d48 be123c 9f1239 881337 4c0519",
};

/** { hue: { 50: "#...", …, 950: "#..." } } */
export const TAILWIND = Object.fromEntries(
  Object.entries(hues).map(([hue, list]) => [hue, Object.fromEntries(list.split(" ").map((h, i) => [SHADES[i], `#${h}`]))]),
);

// New layers take these in turn: eight hues spread around the colour wheel,
// all at shade 600 (dark enough for the pale basemap).
export const DEFAULT_COLORS = ["red", "blue", "green", "orange", "purple", "cyan", "pink", "yellow"].map((h) => TAILWIND[h][600]);

// Plain colour names that aren't Tailwind hues: [hue, shade].
const ALIASES = {
  brown: ["amber", 800],
  grey: ["gray", 500],
  gray: ["gray", 500],
  black: ["neutral", 900],
  navy: ["blue", 900],
  maroon: ["red", 900],
  gold: ["yellow", 500],
  magenta: ["fuchsia", 600],
  turquoise: ["teal", 500],
  olive: ["lime", 800],
  beige: ["stone", 300],
  crimson: ["red", 700],
  lavender: ["violet", 300],
  silver: ["gray", 400],
};

// Colours Tailwind has no shade of: its browns are oranges (light brown
// would be amber-600), so these are their own.
const EXTRA = { "light brown": "#a0703c", "pale brown": "#c4a07a", tan: "#d2b48c", "dark brown": "#5c2e0e" };

// "dark green" is green-800, "light green" green-400, "very dark" two steps more.
const MODIFIERS = { dark: 2, darker: 2, deep: 2, light: -2, lighter: -2, pale: -2, bright: -1 };

/**
 * A colour from a request, as a hex code: "#ff0000", "red", "dark green",
 * "light blue", "emerald-600", "sky 300", "brown". Null if not recognised.
 */
export function resolveColor(text) {
  const s = String(text ?? "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${[...s.slice(1)].map((c) => c + c).join("")}`;
  if (s === "white") return "#ffffff";
  const extra = EXTRA[s.replace(/\s+/g, " ")];
  if (extra) return extra;
  // "very dark green", "emerald-600", "sky 300" -> words, last maybe a shade.
  const words = s.replace(/[-_]/g, " ").split(/\s+/).filter(Boolean);
  const shade = /^\d{2,3}$/.test(words.at(-1)) ? Number(words.pop()) : null;
  const word = words.pop();
  const base = ALIASES[word] || (TAILWIND[word] && [word, 600]);
  if (!base) return null;
  if (shade) return words.length ? null : TAILWIND[base[0]][shade] || null;
  let i = SHADES.indexOf(base[1]);
  const very = words[0] === "very" ? words.shift() : null;
  if (words.length > 1) return null;
  if (words.length) {
    const step = MODIFIERS[words[0]];
    if (step === undefined) return null;
    i += step + (very ? Math.sign(step) : 0);
  } else if (very) return null;
  return TAILWIND[base[0]][SHADES[Math.max(0, Math.min(SHADES.length - 1, i))]];
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/**
 * A name for a colour: "red",
 * "dark green", "light blue", "brown", else the nearest Tailwind name
 * ("emerald-700").
 */
export function colorName(hex) {
  const h = String(hex).toLowerCase();
  if (h === "#ffffff") return "white";
  for (const [name, c] of Object.entries(EXTRA)) if (c === h) return name;
  for (const [alias, [hue, shade]] of Object.entries(ALIASES)) if (TAILWIND[hue][shade] === h && alias !== "gray") return alias;
  let best = null;
  let bestD = Infinity;
  const [r, g, b] = rgb(/^#[0-9a-f]{6}$/.test(h) ? h : "#000000");
  for (const [hue, shades] of Object.entries(TAILWIND)) {
    for (const [shade, c] of Object.entries(shades)) {
      const [r2, g2, b2] = rgb(c);
      const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2;
      if (d < bestD) [best, bestD] = [[hue, +shade], d];
    }
  }
  const [hue, shade] = best;
  return { 600: hue, 800: `dark ${hue}`, 400: `light ${hue}` }[shade] || `${hue}-${shade}`;
}
