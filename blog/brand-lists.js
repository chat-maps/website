// The brand lists, country by country, for the blog post on groceries and
// pharmacies: put <div id="brand-lists"></div> and this script in a post.
// Reads data/brand-lists-details.json (written by tools/build-catalog.mjs
// with data/brand-lists.json, which the app uses), so it shows what the app does.

const root = document.getElementById("brand-lists");
const LISTS = [
  ["@grocery-brands", "Grocery stores"],
  ["@pharmacy-brands", "Pharmacies"],
];
const countryName = (() => {
  try {
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    return (code) => names.of(code) || code;
  } catch {
    return (code) => code;
  }
})();
// A flag from the two letters (regional indicator symbols).
const flag = (code) => String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0)));
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k === "text" ? (e.textContent = v) : e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
const tagLink = (tag) => el("a", { href: `https://wiki.openstreetmap.org/wiki/Tag:${tag.replace("=", "%3D")}`, text: tag });

async function main() {
  const res = await fetch("/data/brand-lists-details.json");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  let list = LISTS[0][0];
  let filter = "";

  const tabs = el("div", { class: "bl-tabs", role: "tablist" });
  const tabFor = new Map();
  for (const [name, title] of LISTS) {
    const b = el("button", { type: "button", role: "tab", text: title });
    b.addEventListener("click", () => {
      list = name;
      render();
    });
    tabFor.set(name, b);
    tabs.append(b);
  }
  const search = el("input", { type: "search", placeholder: "Filter by country or brand", "aria-label": "Filter by country or brand" });
  search.addEventListener("input", () => {
    filter = search.value.trim().toLowerCase();
    render();
  });
  const kinds = el("p", { class: "bl-kinds" });
  const summary = el("p", { class: "bl-summary" });
  const body = el("tbody");
  const table = el(
    "table",
    { class: "bl-table" },
    el("thead", {}, el("tr", {}, el("th", { text: "Country" }), el("th", { class: "num", text: "Shops" }), el("th", { text: "Brands" }))),
    body,
  );
  root.replaceChildren(el("div", { class: "bl-bar" }, tabs, search), kinds, table, summary);

  function render() {
    for (const [name, b] of tabFor) b.setAttribute("aria-selected", String(name === list));
    const { target, candidate, countries } = data[list];
    kinds.replaceChildren(tagLink(candidate), " → ", tagLink(target));
    const rows = Object.entries(countries)
      .map(([code, brands]) => ({ code, name: countryName(code), brands: [...brands].sort((a, b) => b.candidate - a.candidate), shops: brands.reduce((n, b) => n + b.candidate, 0) }))
      .filter((r) => !filter || r.name.toLowerCase().includes(filter) || r.code.toLowerCase() === filter || r.brands.some((b) => b.label.toLowerCase().includes(filter)))
      .sort((a, b) => b.shops - a.shops || a.name.localeCompare(b.name));
    body.replaceChildren(
      ...rows.map((r) =>
        el(
          "tr",
          {},
          el("td", { class: "bl-country" }, el("span", { class: "bl-flag", "aria-hidden": "true", text: flag(r.code) }), r.name),
          el("td", { class: "num", text: r.shops.toLocaleString("en") }),
          el(
            "td",
            {},
            ...r.brands.map((b) => {
              const why = b.rule === "A" ? `${b.target.toLocaleString("en")} of ${(b.target + b.candidate).toLocaleString("en")} tagged ${target}` : `a smaller format of ${b.chain}`;
              return el(
                "a",
                { class: "bl-brand", href: `https://www.wikidata.org/wiki/${b.qid}`, title: `${b.candidate.toLocaleString("en")} tagged ${candidate}; ${why}` },
                b.label || b.qid,
                el("span", { class: "bl-n", text: ` ${b.candidate.toLocaleString("en")}` }),
              );
            }),
          ),
        ),
      ),
    );
    const brands = new Set(rows.flatMap((r) => r.brands.map((b) => b.qid))).size;
    const shops = rows.reduce((n, r) => n + r.shops, 0);
    const count = (n, one, many) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
    summary.textContent = [count(rows.length, "country", "countries"), count(brands, "brand", "brands"), count(shops, "shop", "shops")].join(" · ");
  }
  render();
}

main().catch((err) => {
  root.textContent = `The brand lists didn't load (${err.message}).`;
});
