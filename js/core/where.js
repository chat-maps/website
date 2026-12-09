// Filters on a layer's fields: "show only" the features whose values pass,
// such as a sheet's rows with no Date sold, 3+ beds, or a price at most
// $1.1M. A layer keeps them as `where`: [{ field, op, value? }], the field
// a plugin field's key ("sheet.c5", "census.income_median"):
//   blank, set      the field has no value / has one
//   >=, <=          a number at least / at most `value` (a number)
//   in              one of `value`'s classes (a category's values)
// A filter whose field the layer doesn't have (yet: before its data is
// read) passes everything, so nothing vanishes for want of a field.

export const OPS = ["blank", "set", ">=", "<=", "in"];

const valueOf = (field, props) => (field.value ? field.value(props) : props?.[field.prop]);
const isBlank = (v) => v === undefined || v === null || v === "" || (typeof v === "number" && !Number.isFinite(v));

/** Whether a filter is well formed: a field key, a known op, and the value it needs. */
export function isFilter(w) {
  if (!w || typeof w !== "object" || typeof w.field !== "string" || !w.field.includes(".") || !OPS.includes(w.op)) return false;
  if (w.op === ">=" || w.op === "<=") return Number.isFinite(w.value);
  if (w.op === "in") return Array.isArray(w.value) && w.value.length > 0 && w.value.every((v) => typeof v === "string" || typeof v === "number");
  return true;
}

/** Whether the feature's properties pass one filter on `field` (a resolved field). */
export function passes(w, field, props) {
  const v = valueOf(field, props);
  switch (w.op) {
    case "blank": return isBlank(v);
    case "set": return !isBlank(v);
    case ">=": return Number.isFinite(v) && v >= w.value;
    case "<=": return Number.isFinite(v) && v <= w.value;
    case "in": return w.value.includes(v);
    default: return true;
  }
}

/**
 * A test of features' properties for a layer's filters, given its resolved
 * fields ([{ key, prop, value? … }]); null when no filter applies.
 */
export function filterTest(where = [], fields = []) {
  const tests = (where || []).filter(isFilter).map((w) => [w, fields.find((f) => f.key === w.field)]).filter(([, f]) => f);
  if (!tests.length) return null;
  return (props) => tests.every(([w, f]) => passes(w, f, props));
}

/** The conditions a field can be filtered by: numbers by size, categories by value, anything by being blank. */
export function opsFor(field) {
  if (field?.type === "number") return [">=", "<=", "blank", "set"];
  if (field?.classes?.length) return ["in", "blank", "set"];
  return ["blank", "set"];
}

/** An op as words, for the panel's choices. */
export const OP_WORDS = { blank: "is blank", set: "has a value", ">=": "at least", "<=": "at most", in: "is" };

/** A filter as a short phrase: "Date sold: blank", "Beds ≥ 3", "Price ≤ $1.1M", "scenario: us or either". */
export function describeFilter(w, field) {
  const label = field?.label || w.field;
  const num = (v) => (field?.format ? field.format(v) : String(v));
  switch (w.op) {
    case "blank": return `${label}: blank`;
    case "set": return `${label}: has a value`;
    case ">=": return `${label} ≥ ${num(w.value)}`;
    case "<=": return `${label} ≤ ${num(w.value)}`;
    case "in": {
      const names = w.value.map((v) => field?.classes?.find((c) => c.value === v)?.label ?? String(v));
      return `${label}: ${names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0]}`;
    }
    default: return label;
  }
}

/** The layer's filters with `w` added: one per field and op (a new one replaces its like; blank and set replace each other). */
export function addFilter(where = [], w) {
  const like = (x) => x.field === w.field && (x.op === w.op || (["blank", "set"].includes(x.op) && ["blank", "set"].includes(w.op)) || (x.op === "in" && w.op === "in"));
  return [...(where || []).filter((x) => !like(x)), w];
}
