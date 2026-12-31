// SPDX-License-Identifier: AGPL-3.0-only
// The programs Play comes with: each to be run, read and changed.
export const PROGRAMS = [
  { name: "Guess the city from its streets", code: `// Guess the city from its streets.
// Change a number, then press Run.
const ROUNDS = 5
const METRES = 1200   // how much of each city you see
const CITIES = 40     // more of them: harder

const found = await sql\`
  select coalesce(tags->>'name:en', name) as name, geom
  from pois
  where tags->>'place' = 'city'
  order by popularity desc
  limit \${CITIES}\`

// (Some are there twice: keep one of each name.)
const cities = [...new Map(found.map(c => [c.name, c])).values()]

let score = 0
for (let round = 1; round <= ROUNDS; round++) {
  say(\`Round \${round} of \${ROUNDS}: which city is this?\`)

  // Four to choose from, and one of them is the answer.
  const choices = new Set()
  while (choices.size < 4) choices.add(random(cities))
  const city = random([...choices])

  const streets = await sql\`
    select shape,
      case when tags->>'highway' in ('motorway', 'trunk', 'primary')
        then 4 else 1.5 end as width
    from pois
    where tags->>'highway' in ('motorway', 'trunk', 'primary',
        'secondary', 'tertiary', 'unclassified', 'residential',
        'living_street', 'pedestrian')
      and within(geom, around(\${city.geom}, \${METRES}))\`

  const view = { at: city.geom, metres: METRES, color: "#111827" }
  await map(streets, { ...view, blank: true })

  const guess = await ask("", [...choices].map(c => c.name))
  if (guess === city.name) score++
  say(guess === city.name ? "Yes!" : \`Nope, that's \${city.name}.\`)

  // Now with the map under it.
  await map(streets, { ...view, color: "#2563eb" })
  await ask("", [round < ROUNDS ? "Next city" : "How did I do?"])
}
say(\`You got \${score} of \${ROUNDS}.\`)
` },
  { name: "Tap a park, find a café", code: `// Tap a park: the five cafés nearest to it.
const city = await ask("Which city?", "Kitchener")

const parks = await sql\`
  select name, shape, '#16a34a' as color
  from pois
  where tags->>'leisure' = 'park' and name is not null
    and within(geom, \${city})\`
await map(parks)

say("Tap a park.")
while (true) {
  const { row: park, point } = await click()
  if (!park) continue

  const cafes = await sql\`
    select name, round(distance) as metres, geom, name as label
    from nearest('amenity=cafe', \${point}, 5, 5000)\`
  say(\`Near \${park.name}:\`)
  table(cafes)
  await map([park, ...cafes])
  await ask("", ["Another park"])
  await map(parks)
}
` },
  { name: "Which is there more of?", code: `// Two things on the map of your town: which is there more of?
const town = await ask("Which town?", "Kitchener")
const KEY = "amenity"   // or "shop", "leisure", "natural", …

const counts = (await sql\`
  select tags->>\${KEY} as what, count(*) as n
  from pois
  where has_tag(tags, \${KEY}) and within(geom, \${town})
  group by 1\`).filter(c => c.n >= 3)

let streak = 0
while (true) {
  const a = random(counts)
  const b = random(counts.filter(c => c.n !== a.n))
  const name = c => c.what.replaceAll("_", " ")

  say(\`In \${town}, are there more…\`)
  const guess = await ask("", [name(a), name(b)])
  const more = a.n > b.n ? a : b
  say(\`\${name(a)}: \${a.n}. \${name(b)}: \${b.n}.\`)
  if (guess !== name(more)) break
  streak++
  say(\`Yes! That's \${streak} in a row.\`)
}
say(\`Nope. You got \${streak} in a row.\`)
` },
  { name: "Mappers: shops not edited in years", code: `// Shops by when they were last edited: red is longest ago.
// (Old isn't wrong. It's a reason to walk past and look.)
const town = await ask("Which town?", "Kitchener")

const shops = await sql\`
  select edited, name, tags->>'shop' as shop, osm, geom
  from pois
  where tags->>'shop' is not null and within(geom, \${town})
  order by edited\`

const thisYear = new Date().getFullYear()
for (const s of shops) {
  const years = thisYear - s.edited.slice(0, 4)
  s.color = years >= 8 ? "#dc2626" : years >= 4 ? "#f59e0b" : "#9ca3af"
}
// (Drawn last, so on top: the oldest.)
await map([...shops].reverse())

say(\`The ten of \${shops.length} not edited for longest:\`)
table(shops.slice(0, 10))
say("Tap a shop to see it.")
while (true) {
  const { row } = await click()
  if (row) table(row)
}
` },
  { name: "Mappers: street names one letter apart", code: `// Two streets near each other, their names one letter apart:
// a typo, or just a confusing town?
const town = await ask("Which town?", "Kitchener")
const METRES = 300   // how near each other

const ways = await sql\`
  select osm, name, geom, shape
  from pois
  where tags->>'highway' in ('primary', 'secondary', 'tertiary',
      'unclassified', 'residential', 'living_street')
    and name is not null and within(geom, \${town})\`
const streets = Object.entries(Object.groupBy(ways, w => w.name))

// Is b the same as a, but for one letter changed, added or left out?
function oneApart(a, b) {
  if (a.length > b.length) [a, b] = [b, a]
  if (b.length - a.length > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (/[0-9]/.test((a[i] ?? "") + b[i])) return false   // (1st, 2nd)
  return a.slice(a.length === b.length ? i + 1 : i) === b.slice(i + 1)
}
function metres({ coordinates: [x1, y1] }, { coordinates: [x2, y2] }) {
  const across = (x2 - x1) * Math.cos(y1 * Math.PI / 180)
  return Math.hypot(across, y2 - y1) * 111320
}

const pairs = []
streets.forEach(([a, as], i) => {
  for (const [b, bs] of streets.slice(i + 1)) {
    if (!oneApart(a, b)) continue
    if (as.some(p => bs.some(q => metres(p.geom, q.geom) < METRES)))
      pairs.push([as, bs])
  }
})

if (!pairs.length) say(\`None in \${town}. Nicely mapped!\`)
for (const [i, [as, bs]] of pairs.entries()) {
  say(\`\${i + 1} of \${pairs.length}: \${as[0].name}, or \${bs[0].name}?\`)
  table([as[0], bs[0]])
  await map([
    ...as.map(w => ({ ...w, color: "#2563eb", width: 5 })),
    ...bs.map(w => ({ ...w, color: "#dc2626", width: 5 })),
  ])
  if (i < pairs.length - 1) await ask("", ["Next pair"])
}
` },
  { name: "Mappers: what's missing near you?", code: `// Things near you that lack a tag. Go and look, then add it.
const METRES = 700

const quests = {
  "Places to eat: opening hours": at => sql\`
    select osm, name, geom from pois
    where tags->>'amenity' in ('cafe', 'restaurant', 'fast_food', 'pub', 'bar')
      and tags->>'opening_hours' is null
      and within(geom, around(\${at}, \${METRES}))
    order by distance(geom, \${at})\`,
  "Streets: a name": at => sql\`
    select osm, shape, 5 as width from pois
    where tags->>'highway' = 'residential'
      and name is null and tags->>'noname' is null
      and within(geom, around(\${at}, \${METRES}))
    order by distance(geom, \${at})\`,
  "Benches: a back, or not": at => sql\`
    select osm, geom from pois
    where tags->>'amenity' = 'bench' and tags->>'backrest' is null
      and within(geom, around(\${at}, \${METRES}))
    order by distance(geom, \${at})\`,
  "Shops: wheelchair access": at => sql\`
    select osm, name, tags->>'shop' as shop, geom from pois
    where tags->>'shop' is not null and tags->>'wheelchair' is null
      and within(geom, around(\${at}, \${METRES}))
    order by distance(geom, \${at})\`,
}

let at
if (await ask("Where?", ["Near me", "I'll tap the map"]) === "Near me") {
  at = await here()
} else {
  await map([])
  say("Tap the middle of where you're going.")
  at = (await click()).point
}

while (true) {
  const quest = await ask("What will you look for?", Object.keys(quests))
  const found = await quests[quest](at)
  await map([...found, { geom: at, color: "#111827", label: "start" }], { color: "#db2777" })
  table(found.slice(0, 8))
  say(\`\${quest}. \${found.length} without, within \${METRES} m: the nearest are above.\`)
}
` },
];
/** What each word is, for the list under the program. */
export const WORDS = [
  ["await sql`select …`", "asks the planet: a list of rows. ${…} puts a value in."],
  ["say(\"hello\")", "writes a line."],
  ["await ask(\"Name?\", \"Kitchener\")", "asks for an answer. A list of answers: a button for each."],
  ["await map(rows)", "draws rows that have a shape or geom, in their color, width and label. map(rows, { blank: true }) hides the map under them."],
  ["table(rows)", "writes rows as a table. An OSM id is a link."],
  ["await click()", "waits for a tap on the map: { point, row }."],
  ["await here()", "where you are, if you allow it: a point."],
  ["random(list)", "one of a list."],
];
