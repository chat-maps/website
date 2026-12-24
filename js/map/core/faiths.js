// Faiths, as words before a thing: "catholic churches", "sunni mosques",
// "orthodox synagogues", "catholic schools", "jewish cemeteries". A faith
// narrows the thing to its religion=* and denomination=* tags. The values
// are the ones OpenStreetMap uses, with the variants mappers actually write
// (Waterloo Region's churches are mostly roman_catholic; its Catholic schools,
// catholic).

const ORTHODOX = ["orthodox", "greek_orthodox", "russian_orthodox", "serbian_orthodox", "romanian_orthodox", "ukrainian_orthodox", "macedonian_orthodox", "bulgarian_orthodox", "georgian_orthodox", "antiochian_orthodox", "coptic_orthodox", "eritrean_orthodox", "ethiopian_orthodox", "armenian_apostolic"];

// [words, religion, denominations (none: the religion alone)]
const FAITHS = [
  [["christian", "christians"], "christian"],
  [["muslim", "islamic"], "muslim"],
  [["jewish"], "jewish"],
  [["hindu"], "hindu"],
  [["sikh"], "sikh"],
  [["buddhist"], "buddhist"],
  [["catholic", "roman catholic"], "christian", ["catholic", "roman_catholic"]],
  [["anglican"], "christian", ["anglican"]],
  [["episcopal", "episcopalian"], "christian", ["episcopal", "anglican"]],
  [["lutheran"], "christian", ["lutheran"]],
  [["baptist"], "christian", ["baptist"]],
  [["mennonite"], "christian", ["mennonite"]],
  [["methodist"], "christian", ["methodist"]],
  [["presbyterian"], "christian", ["presbyterian"]],
  [["pentecostal"], "christian", ["pentecostal"]],
  [["evangelical"], "christian", ["evangelical", "evangelical_christian"]],
  [["reformed", "christian reformed"], "christian", ["reformed", "christian_reformed"]],
  [["united"], "christian", ["united"]],
  [["adventist", "seventh day adventist"], "christian", ["seventh_day_adventist", "adventist"]],
  [["mormon", "lds"], "christian", ["mormon", "the_church_of_jesus_christ_of_latter-day_saints"]],
  [["nazarene"], "christian", ["nazarene", "Nazarene"]],
  [["orthodox", "eastern orthodox"], "christian", ORTHODOX],
  ...["greek", "russian", "serbian", "romanian", "ukrainian", "macedonian", "bulgarian", "georgian", "antiochian", "coptic", "eritrean", "ethiopian"]
    .map((w) => [[`${w} orthodox`, ...(["coptic"].includes(w) ? [w] : [])], "christian", [`${w}_orthodox`]]),
  [["sunni"], "muslim", ["sunni"]],
  [["shia", "shiite", "shi ite"], "muslim", ["shia"]],
  [["ahmadiyya"], "muslim", ["ahmadiyya"]],
  [["ismaili"], "muslim", ["ismaili"]],
  [["orthodox"], "jewish", ["orthodox"]],
  [["reform"], "jewish", ["reform"]],
  [["conservative"], "jewish", ["conservative"]],
  [["reconstructionist"], "jewish", ["reconstructionist"]],
  [["hasidic", "chassidic"], "jewish", ["hasidic"]],
];

/**
 * The tags a faith ("catholic", "greek orthodox") adds to a thing with
 * `tags`: { religion } for a religion, { denomination } for a denomination
 * (alone: Catholic schools are often tagged with only that), or null when it
 * isn't a faith or doesn't fit (the thing's own religion is another: "sunni
 * churches"). "orthodox" is the Jewish denomination for synagogues, else the
 * Christian ones.
 */
export function faithTags(phrase, tags = {}) {
  const said = String(phrase).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const fits = FAITHS.filter(([words]) => words.includes(said));
  if (!fits.length) return null;
  const has = typeof tags.religion === "string" ? tags.religion : null;
  const f = has ? fits.find(([, r]) => r === has) : fits.find(([, r]) => r === "christian") || fits[0];
  if (!f) return null;
  const [, religion, denominations] = f;
  if (!denominations) return has ? {} : { religion };
  return { denomination: denominations.length === 1 ? denominations[0] : denominations };
}
