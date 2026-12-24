// "Use equal steps", "quintiles", "7 ranges": how a layer coloured by a
// number (a census figure, a sheet's prices) cuts its values into ranges
// (style.bins, js/map/plugins/index.js binsOf).

const WORDS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const NUM = `(\\d+|${Object.keys(WORDS).join("|")})`;
const RANGES = "(?:bins?|classes|ranges?|colou?rs|steps?|breaks|buckets?|groups|categories|shades|bands?|intervals?)";
const EQUAL = new RegExp(`\\b(?:equal(?:ly)?|even(?:ly)?|same[- ]size[d]?|same[- ]width|fixed|regular)[- ]*(?:sized?\\s+|spaced?\\s+|width\\s+)?${RANGES}\\b|\\bequal[- ]intervals?\\b|\\bevenly[- ]spaced\\b`, "i");
const QUANTILE = /\b(quantiles?|quintiles?|quartiles?|terciles?|tertiles?|deciles?)\b|\b(?:same|equal|even)\s+(?:number|count|amount)\s+(?:of\s+\w+\s+)?(?:in\s+)?(?:each|every)\b|\b(?:equal|same)[- ]counts?\b/i;
const COUNT = new RegExp(`\\b${NUM}\\s+(?:equal(?:ly)?\\s+|even(?:ly)?\\s+|same[- ]size[d]?\\s+)?${RANGES}\\b`, "i");
const NAMED_COUNT = { quartile: 4, quintile: 5, tercile: 3, tertile: 3, decile: 10 };

/**
 * The binning a message asks for, on the layer it's about: { layer, method?,
 * count? }, else null. Only for a layer coloured by a number field; the
 * layers named in `recent` (the last message's) first, else the newest.
 * @param {string} text
 * @param {{ layer: object, fields: object[] }[]} layers
 * @param {string[]} [recent]  layer ids the last message changed
 */
export function binsRequest(text, layers, recent = []) {
  const equal = EQUAL.test(text);
  const q = text.match(QUANTILE);
  const c = text.match(COUNT);
  if (!equal && !q && !c) return null;
  const numbered = layers.filter(({ layer, fields }) => layer.style?.colorBy && fields.some((f) => f.key === layer.style.colorBy && f.type === "number"));
  if (!numbered.length) return null;
  const target = numbered.findLast(({ layer }) => recent.includes(layer.id)) || numbered.at(-1);
  const named = q && Object.entries(NAMED_COUNT).find(([w]) => q[1]?.toLowerCase().startsWith(w))?.[1];
  const said = c ? WORDS[c[1].toLowerCase()] || Number(c[1]) : null;
  const count = said || named || null;
  if (count !== null && (count < 2 || count > 10)) return null;
  const method = equal ? "equal" : q ? "quantile" : null;
  return { layer: target.layer.id, ...(method ? { method } : {}), ...(count ? { count } : {}) };
}
