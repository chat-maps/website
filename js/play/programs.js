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
const random = list => list[Math.floor(Math.random() * list.length)]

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
];
/** What each word is, for the list under the program. */
export const WORDS = [
  ["await sql`select …`", "asks the planet: a list of rows. ${…} puts a value in."],
  ["say(\"hello\")", "writes a line."],
  ["await ask(\"Name?\", \"Kitchener\")", "asks for an answer. A list of answers: a button for each."],
  ["await map(rows)", "draws rows that have a shape or geom, in their color, width and label. map(rows, { blank: true }) hides the map under them."],
  ["table(rows)", "writes rows as a table."],
  ["await click()", "waits for a tap on the map: { point, row }."],
  ["await here()", "where you are, if you allow it: a point."],
];
