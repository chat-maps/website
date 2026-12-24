// Test cases for tools/bench.mjs: a starting map, what the user says, and
// what the map should look like afterwards. Checks are on the map, not on
// how the message was read, so they hold however the parser changes.
//
// start: a key of STARTS.
// say: a message, or a list of messages sent one after another.
// expect (everything not mentioned must stay as it was):
//   add: new layers, in any order. Each is a tag pattern, or
//        { tags: pattern, labels: true }; labels must be off otherwise. A
//        pattern is "k=v k2=v2"; " / " separates acceptable alternatives. A
//        layer matches when it has each k=v (a layer value "a|b" or a list
//        counts for each of its values). One layer may match two entries.
//   remove: ids of layers that should be gone.
//   replace: { id: pattern } layers kept under the same id, showing something else.
//   style: { id: { color: "red" | "#rrggbb", width: "+" | "-" | n, labels, visible, dash, labelSize: "+" | "-" } }
//   newStyle: the same, for every new layer
//        A pattern "@census.hh_renter level=ct" is a source plugin's layer
//        coloured by that field, with those source options.
//   area: names of the places the area should be ([] for the map view).
//   suggests: concept names the "did you mean" buttons should offer (for a
//        message that isn't understood).

// Layers are given as [label, OSM tags]; they get ids L1, L2… and the app's
// default colours in order: L1 red, L2 blue, L3 green (js/map/core/colors.js).
export const STARTS = {
  city: { places: ["Kitchener"], layers: [] },
  view: { places: [], layers: [] },
  parks: { places: ["Kitchener"], layers: [["parks", "leisure=park"]] },
  three: { places: ["Kitchener"], layers: [["parks", "leisure=park"], ["schools", "amenity=school"], ["bus routes", "type=route route=bus"]] },
  kw: { places: ["Kitchener", "Waterloo"], layers: [["municipal boundaries", "boundary=administrative admin_level=8"]] },
  census: { places: ["Kitchener"], layers: [["renters by census tract", "@census.hh_renter level=ct year=2021"], ["parks", "leisure=park"]] },
  ski: { places: ["Kitchener"], layers: [["ski lifts", "aerialway=chair_lift|gondola|cable_car|mixed_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet"], ["ski runs", "piste:type=downhill"]] },
};

const c = (cat, start, say, expect) => ({ cat, start, say, expect });

export const CASES = [
  // ---- one new layer, from a selected city ----
  c("add", "city", "show the grocery stores", { add: ["shop=supermarket / shop=greengrocer"] }),
  c("add", "city", "coffee shops", { add: ["amenity=cafe"] }),
  c("add", "city", "where are the parks?", { add: ["leisure=park"] }),
  c("add", "city", "map all the schools", { add: ["amenity=school"] }),
  c("add", "city", "libraries", { add: ["amenity=library"] }),
  c("add", "city", "hospitals", { add: ["amenity=hospital"] }),
  c("add", "city", "show bus stops", { add: ["highway=bus_stop"] }),
  c("add", "city", "draw the transit routes", { add: ["type=route route=bus / type=route route=light_rail / type=route route=tram"] }),
  c("add", "city", "bike lanes", { add: ["highway=cycleway / cycleway=lane"] }),
  c("add", "city", "hiking trails", { add: ["highway=path / highway=footway / route=hiking"] }),
  c("add", "city", "rivers and creeks", { add: ["waterway=river", "waterway=stream"] }),
  c("add", "city", "restaurants", { add: ["amenity=restaurant"] }),
  c("add", "city", "pubs and bars", { add: ["amenity=pub", "amenity=bar"] }),
  c("add", "city", "churches", { add: ["amenity=place_of_worship"] }),
  // A faith narrows the thing after it (js/map/core/faiths.js), not a layer of its own (#10).
  c("add", "city", "catholic churches", { add: ["amenity=place_of_worship religion=christian denomination=roman_catholic"] }),
  c("add", "city", "anglican churches", { add: ["amenity=place_of_worship denomination=anglican"] }),
  c("add", "city", "mosques and catholic churches", { add: ["amenity=place_of_worship religion=muslim", "amenity=place_of_worship denomination=catholic"] }),
  c("add", "city", "catholic schools", { add: ["amenity=school denomination=catholic"] }),
  c("add", "city", "playgrounds", { add: ["leisure=playground"] }),
  c("add", "city", "gas stations", { add: ["amenity=fuel"] }),
  c("add", "city", "pharmacies", { add: ["amenity=pharmacy"] }),
  c("add", "city", "fire stations", { add: ["amenity=fire_station"] }),
  c("add", "city", "post offices", { add: ["amenity=post_office"] }),
  c("add", "city", "hotels", { add: ["tourism=hotel"] }),
  c("add", "city", "golf courses", { add: ["leisure=golf_course"] }),
  c("add", "city", "cemeteries", { add: ["landuse=cemetery / amenity=grave_yard"] }),
  c("add", "city", "community centres", { add: ["amenity=community_centre"] }),
  c("add", "city", "dog parks", { add: ["leisure=dog_park"] }),
  c("add", "city", "EV chargers", { add: ["amenity=charging_station"] }),
  c("add", "city", "the ward boundaries", { add: ["boundary=administrative admin_level=9"] }),
  c("real", "city", "buses by frequency", { add: ["type=route route=bus"] }),
  c("add", "city", "show buses", { add: ["type=route route=bus"] }),
  c("add", "city", "trains", { add: ["type=route route=train"] }),
  c("add", "city", "streetcars", { add: ["type=route route=tram"] }),
  c("add", "city", "ferries", { add: ["type=route route=ferry"] }),
  c("add", "city", "neighbourhood boundaries", { add: ["boundary=administrative admin_level=10"] }),
  c("add", "city", "show the neighborhoods", { add: ["boundary=administrative admin_level=10"] }),
  c("add", "city", "city wards", { add: ["boundary=administrative admin_level=9"] }),
  c("add", "city", "federal ridings", { add: ["boundary=political"] }),
  c("add", "city", "farmers markets", { add: ["amenity=marketplace"] }),
  c("add", "city", "breweries", { add: ["craft=brewery / industrial=brewery / microbrewery=yes"] }),
  c("add", "city", "vets", { add: ["amenity=veterinary"] }),
  c("add", "city", "movie theatres", { add: ["amenity=cinema"] }),
  c("add", "city", "public washrooms", { add: ["amenity=toilets"] }),
  c("add", "city", "splash pads", { add: ["playground=splash_pad / leisure=splash_pad"] }),
  c("add", "city", "the railway", { add: ["railway=rail"] }),

  // ---- casual phrasing and typos ----
  c("phrasing", "city", "can u show me the grocry stores pls", { add: ["shop=supermarket / shop=greengrocer"] }),
  c("phrasing", "city", "i want to see where the libraries are", { add: ["amenity=library"] }),
  c("phrasing", "city", "Plot every playground.", { add: ["leisure=playground"] }),
  c("phrasing", "city", "parsk", { add: ["leisure=park"] }),
  c("phrasing", "city", "where can i get coffee", { add: ["amenity=cafe"] }),
  c("phrasing", "city", "highlight the hospitals in red", { add: ["amenity=hospital"] }),
  c("phrasing", "city", "put the schools on the map", { add: ["amenity=school"] }),
  c("phrasing", "city", "add some dots for the fire stations", { add: ["amenity=fire_station"] }),

  // ---- several layers at once ----
  c("multi", "city", "parks, schools and libraries", { add: ["leisure=park", "amenity=school", "amenity=library"] }),
  c("multi", "city", "show me grocery stores and pharmacies", { add: ["shop=supermarket / shop=greengrocer", "amenity=pharmacy"] }),
  c("multi", "city", "bus routes and bus stops", { add: ["type=route route=bus", "highway=bus_stop"] }),
  c("multi", "city", "rivers, lakes and parks", { add: ["waterway=river / waterway=stream", "natural=water", "leisure=park"] }),
  c("multi", "city", "a map of cafes and bakeries", { add: ["amenity=cafe", "shop=bakery"] }),
  c("multi", "city", "trails and bike lanes", { add: ["highway=path / highway=footway / route=hiking", "highway=cycleway / cycleway=lane"] }),

  // ---- the area ----
  c("area", "view", "parks in Guelph", { add: ["leisure=park"], area: ["Guelph"] }),
  c("area", "view", "schools in Kitchener and Waterloo", { add: ["amenity=school"], area: ["Kitchener", "Waterloo"] }),
  c("area", "view", "kitchener-waterloo libraries", { add: ["amenity=library"], area: ["Kitchener", "Waterloo"] }),
  // A ski area, a park or a campus is a place too (#32, #9, #31).
  c("area", "view", "ski lifts and runs at Whistler Blackcomb", { add: ["aerialway=chair_lift", "piste:type=downhill"], area: ["Whistler Blackcomb"] }),
  c("area", "view", "trails in High Park", { add: ["highway=path"], area: ["High Park"] }),
  c("area", "view", "show the parks", { add: ["leisure=park"] }),
  c("area", "parks", "show it for waterloo instead", { area: ["Waterloo"] }),
  c("area", "parks", "now do Cambridge", { area: ["Cambridge"] }),
  c("area", "parks", "switch to Guelph", { area: ["Guelph"] }),
  c("area", "parks", "show it for kitchener and waterloo", { area: ["Kitchener", "Waterloo"] }),
  c("area", "parks", "also include waterloo", { area: ["Kitchener", "Waterloo"] }),
  c("area", "kw", "just kitchener", { area: ["Kitchener"] }),
  c("area", "city", "parks in kitchener", { add: ["leisure=park"] }),
  c("area", "city", "schools in Toronto", { add: ["amenity=school"], area: ["Toronto"] }),

  // ---- labels ----
  c("labels", "parks", "label the parks", { style: { L1: { labels: true } } }),
  c("labels", "parks", "show the park names", { style: { L1: { labels: true } } }),
  c("labels", "three", "label the schools", { style: { L2: { labels: true } } }),
  c("labels", "three", "put names on the bus routes", { style: { L3: { labels: true } } }),
  c("labels", "city", "schools with their names", { add: [{ tags: "amenity=school", labels: true }] }),
  c("labels", "parks", ["label the parks", "make the park labels bigger"], { style: { L1: { labels: true, labelSize: "+" } } }),
  c("labels", "parks", "bigger labels", { style: { L1: { labels: true, labelSize: "+" } } }),
  c("labels", "three", "make the school names smaller", { style: { L2: { labels: true, labelSize: "-" } } }),
  c("labels", "three", "larger text on the bus routes", { style: { L3: { labels: true, labelSize: "+" } } }),
  c("real", "city", ["ward boundaries, labelled", "make ward labels bigger"], { add: [{ tags: "boundary=administrative admin_level=9", labels: true }], newStyle: { labelSize: "+" } }),
  c("style", "parks", "make the parks bigger", { style: { L1: { width: "+" } } }),
  c("real", "parks", ["label the parks", "make the park labels bigger", "bigger", "bigger"], { style: { L1: { labels: true, labelSize: "+" } } }),
  c("style", "parks", ["make the parks thicker", "bigger"], { style: { L1: { width: "+" } } }),
  c("labels", "city", "federal ridings, labelled", { add: [{ tags: "boundary=political", labels: true }] }),

  // ---- style ----
  c("style", "parks", "make the parks green", { style: { L1: { color: "green" } } }),
  c("style", "parks", "make them thicker", { style: { L1: { width: "+" } } }),
  c("style", "three", "make the bus routes thicker and orange", { style: { L3: { color: "orange", width: "+" } } }),
  c("style", "three", "thinner schools", { style: { L2: { width: "-" } } }),
  c("style", "three", "make the red layer purple", { style: { L1: { color: "purple" } } }),
  c("style", "three", "the blue one should be black", { style: { L2: { color: "black" } } }),
  c("style", "three", "make the first layer yellow", { style: { L1: { color: "yellow" } } }),
  c("style", "three", "bold bus routes", { style: { L3: { width: "+" } } }),
  c("style", "three", "make everything thinner", { style: { L1: { width: "-" }, L2: { width: "-" }, L3: { width: "-" } } }),
  c("style", "kw", "make the boundaries red", { style: { L1: { color: "red" } } }),

  // ---- replace ----
  c("replace", "parks", "replace the parks with playgrounds", { replace: { L1: "leisure=playground" } }),
  c("replace", "parks", "actually show dog parks instead", { replace: { L1: "leisure=dog_park" } }),
  c("replace", "three", "swap the schools for libraries", { replace: { L2: "amenity=library" } }),
  c("replace", "three", "change the bus routes to bus stops", { replace: { L3: "highway=bus_stop" } }),
  c("replace", "kw", "use ward boundaries instead", { replace: { L1: "boundary=administrative admin_level=9" } }),
  c("replace", "kw", "replace the municipal boundaries with electoral boundaries pls", { replace: { L1: "boundary=political" } }),

  // ---- remove ----
  c("remove", "three", "remove the schools", { remove: ["L2"] }),
  c("remove", "three", "get rid of the bus routes", { remove: ["L3"] }),
  c("remove", "three", "delete the parks and schools", { remove: ["L1", "L2"] }),
  c("remove", "three", "i don't need the parks anymore", { remove: ["L1"] }),
  c("remove", "three", "remove the green layer", { remove: ["L3"] }),

  // ---- add to a map that already has layers ----
  c("add-more", "parks", "add the schools too", { add: ["amenity=school"] }),
  c("add-more", "three", "also show libraries", { add: ["amenity=library"] }),
  c("add-more", "kw", "add federal riding boundaries", { add: ["boundary=political"] }),
  c("add-more", "parks", "plot the grocery stores", { add: ["shop=supermarket / shop=greengrocer"] }),

  // ---- nothing to do ----
  c("nothing", "parks", "thanks!", {}),
  c("nothing", "three", "looks great", {}),
  c("nothing", "city", "hello", {}),
  c("nothing", "three", "what is this map?", {}),


  // ---- a change to a layer on the map, not a new thing ----
  // A preset's search word ("pop": drink vending machines, "arrows": hunting
  // shops) or a word of a longer name ("visible") next to a layer on the map
  // is about that layer: not understood, offering its settings.
  c("layer words", "ski", "make the ski lifts more visible", { suggests: ["ski lifts"] }),
  c("layer words", "ski", "make the ski lifts pop", { suggests: ["ski lifts"] }),
  c("layer words", "ski", "ski lifts with arrows", { suggests: ["ski lifts"] }),
  c("layer words", "ski", "make ski lifts darker", { suggests: ["ski lifts"] }),
  c("layer words", "ski", "make ski lifts dashed", { style: { L1: { dash: true } } }),
  c("layer words", "ski", "remove ski runs", { remove: ["L2"] }),
  // ... while words that are what OSM calls a thing still add it.
  c("layer words", "parks", "add hospitals too", { add: ["amenity=hospital"] }),
  c("layer words", "parks", "pizza places too", { add: ["cuisine=pizza"] }),
  c("layer words", "parks", "show creeks as well", { add: ["waterway=stream"] }),
  c("layer words", "parks", "benches too", { add: ["amenity=bench"] }),
  c("layer words", "city", "pop machines", { add: ["amenity=vending_machine vending=drinks"] }),
  c("layer words", "city", "add ski lifts and runs", { add: ["aerialway=chair_lift", "piste:type=downhill"] }),

  // ---- conversations ----
  c("session", "city", ["show grocery stores", "make them red"], { add: ["shop=supermarket / shop=greengrocer"], newStyle: { color: "red" } }),
  c("session", "city", ["add parks", "label them"], { add: [{ tags: "leisure=park", labels: true }] }),
  c("session", "city", ["schools and libraries", "remove the schools"], { add: ["amenity=library"] }),
  c("session", "city", ["parks", "actually just the dog parks"], { add: ["leisure=dog_park"] }),
  c("session", "view", ["draw the electoral boundaries for Kitchener and Waterloo", "label them"], { add: [{ tags: "boundary=political", labels: true }], area: ["Kitchener", "Waterloo"] }),
  c("session", "city", ["bus routes", "now for waterloo too"], { add: ["type=route route=bus"], area: ["Kitchener", "Waterloo"] }),
  c("session", "three", ["make the schools pink", "actually purple"], { style: { L2: { color: "purple" } } }),

  // ---- formerly held out: written before the parser, then used up ----
  c("add", "city", "show me the swimming pools", { add: ["leisure=swimming_pool / leisure=sports_centre sport=swimming"] }),
  c("add", "city", "where are the dentists", { add: ["amenity=dentist / healthcare=dentist"] }),
  c("add", "city", "tennis courts", { add: ["sport=tennis"] }),
  c("add", "city", "map the train stations", { add: ["railway=station / public_transport=station"] }),
  c("add", "city", "I'd like to see the universities", { add: ["amenity=university"] }),
  c("add", "city", "parking lots please", { add: ["amenity=parking"] }),
  c("add", "city", "bike racks", { add: ["amenity=bicycle_parking"] }),
  c("add", "city", "draw the creeks", { add: ["waterway=stream"] }),
  c("add", "city", "can you plot the police stations", { add: ["amenity=police"] }),
  c("add", "city", "fast food places", { add: ["amenity=fast_food"] }),
  c("add", "city", "show kindergartens", { add: ["amenity=kindergarten / amenity=childcare"] }),
  c("add", "city", "banks and ATMs", { add: ["amenity=bank", "amenity=atm"] }),
  c("add", "city", "show the forests and wetlands", { add: ["landuse=forest / natural=wood", "natural=wetland"] }),
  c("add", "city", "baseball diamonds", { add: ["sport=baseball / leisure=pitch sport=baseball"] }),
  c("add", "city", "where can i buy books", { add: ["shop=books"] }),
  c("add", "city", "museums and art galleries", { add: ["tourism=museum", "tourism=gallery"] }),
  c("add", "city", "show me all the highways", { add: ["highway=motorway / highway=trunk / highway=primary"] }),
  c("add", "city", "senior homes", { add: ["amenity=nursing_home / social_facility=nursing_home / social_facility=group_home"] }),
  c("phrasing", "city", "libary", { add: ["amenity=library"] }),
  c("phrasing", "city", "PLAYGROUNDS AND SCHOOLS", { add: ["leisure=playground", "amenity=school"] }),
  c("phrasing", "city", "um what about hospitals", { add: ["amenity=hospital"] }),
  c("area", "view", "libraries in Cambridge", { add: ["amenity=library"], area: ["Cambridge"] }),
  c("area", "parks", "can i see this for guelph", { area: ["Guelph"] }),
  c("area", "parks", "add cambridge to the map too", { area: ["Kitchener", "Cambridge"] }),
  c("area", "city", "parks in Waterloo", { add: ["leisure=park"], area: ["Waterloo"] }),
  c("labels", "three", "show the names of the schools", { style: { L2: { labels: true } } }),
  c("labels", "parks", "hide the park labels", { style: { L1: { labels: false } } }),
  c("remove", "three", "hide the schools", { remove: ["L2"] }),
  c("real", "kw", "label the wards", { add: [{ tags: "boundary=administrative admin_level=9", labels: true }] }),
  c("real", "kw", "label the neighborhoods", { add: [{ tags: "boundary=administrative admin_level=10", labels: true }] }),
  c("style", "three", "make the parks blue and the schools red", { style: { L1: { color: "blue" }, L2: { color: "red" } } }),
  c("style", "parks", "darker green please", { style: { L1: { color: "green" } } }),
  c("style", "three", "bus routes should be thinner", { style: { L3: { width: "-" } } }),
  c("style", "three", "make the schools brown", { style: { L2: { color: "#92400e" } } }),
  c("replace", "three", "instead of schools show libraries", { replace: { L2: "amenity=library" } }),
  c("replace", "parks", "change parks to golf courses", { replace: { L1: "leisure=golf_course" } }),
  c("remove", "three", "take off the bus routes", { remove: ["L3"] }),
  c("remove", "three", "clear the schools layer", { remove: ["L2"] }),
  c("add-more", "three", "and the libraries too", { add: ["amenity=library"] }),
  c("add-more", "parks", "add trails", { add: ["highway=path / highway=footway / route=hiking"] }),
  c("nothing", "three", "cool", {}),
  c("nothing", "parks", "how do i export this?", {}),
  c("session", "city", ["show the libraries", "and the schools", "label the schools"], { add: ["amenity=library", { tags: "amenity=school", labels: true }] }),
  c("session", "city", ["parks", "make them thinner"], { add: ["leisure=park"], newStyle: { width: "-" } }),

  // ---- added since: route numbers, frequency, matching colours, merged kinds ----
  c("ref", "city", "show bus route 7", { add: ["type=route route=bus ref=7"] }),
  c("ref", "three", "route 201 in purple", { add: ["type=route route=bus ref=201"], newStyle: { color: "purple" } }),
  c("add", "city", "show high frequency bus routes", { add: ["type=route route=bus interval=<=15"] }),
  c("add", "city", "frequent transit", { add: ["type=route interval=<=15"] }),
  c("style", "three", "make the schools the same colour as the parks", { style: { L2: { color: "#dc2626" } } }),
  c("add", "city", "show sushi places", { add: ["amenity=restaurant cuisine=sushi"] }),
  c("add", "city", "pizza", { add: ["amenity=restaurant cuisine=pizza"] }),
  c("add", "city", "where can i swim", { add: ["leisure=swimming_pool / leisure=sports_centre sport=swimming"] }),
  c("add", "city", "animal hospitals", { add: ["amenity=veterinary"] }),
  // ---- census figures (js/map/plugins/census) ----
  c("census", "city", "renters by neighbourhood", { add: ["@census.hh_renter level=da"] }),
  c("census", "city", "median income", { add: ["@census.hh_income_median level=da"] }),
  c("census", "city", "population density", { add: ["@census.density level=points"] }),
  c("census", "city", "population density by census tract", { add: ["@census.density level=ct"] }),
  c("census", "census", "now by block", { replace: { L1: "@census.hh_renter level=points" } }),
  c("census", "city", "show median income by census tract", { add: ["@census.hh_income_median level=ct"] }),
  c("census", "city", "where do seniors live", { add: ["@census.age_65plus"] }),
  c("census", "city", "transit commuters", { add: ["@census.commute_transit"] }),
  c("census", "city", "housing affordability by census tract", { add: ["@census.tenant_shelter30_pct level=ct"] }),
  c("census", "city", "walking and cycling commuters", { add: ["@census.commute_active"] }),
  c("census", "parks", "add renters", { add: ["@census.hh_renter"] }),
  c("census", "census", "colour it by median rent instead", { replace: { L1: "@census.rent_median level=ct" } }),
  c("census", "census", "now show immigrants", { replace: { L1: "@census.immigrants" } }),
  c("census", "census", "remove the census tracts", { remove: ["L1"] }),
  // ---- census figures as dots (js/map/plugins/census/dots.js) ----
  c("census", "city", "renters and owners as dots", { add: ["@census.dot level=dots set=tenure"] }),
  c("census", "city", "dot density map of how people get to work", { add: ["@census.dot level=dots set=commute"] }),
  c("census", "city", "show age groups as dots", { add: ["@census.dot level=dots set=age"] }),
  c("census", "city", "housing types dot map", { add: ["@census.dot level=dots set=dwelling"] }),
  c("census", "city", "immigrants as dots", { add: ["@census.dot level=dots set=origins"] }),
  c("nothing", "city", "show me gyms please and stuff", { suggests: ["Gym / Fitness Center"] }),
];

// Held-out cases (bench --holdout): real messages from session logs, set
// aside as they come (every third one; see tools/log-cases.mjs) and never
// used to tune the parser: look only at the score, not at what failed, so
// it keeps measuring how the parser does on wording nobody fitted it to.
// Once a failure has been looked at, move the case to CASES.
export const HOLDOUT = [
];
