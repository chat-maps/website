// A place's main box (issue chat-maps/website#263): where a place's outline
// runs far past its land (Tokyo's to the Ogasawara islands, 1,000 km south),
// the box of its main land, for framing the map, the size checks and the
// area's box. The outline still decides what's in the place.

import { unionBox } from "../../shared/area.js";
import MAIN from "./mainboxes.js";

/** The box to frame and size a place by: its main land's, else its own. */
export const mainBox = (place) => (place?.osm && MAIN[place.osm]) || place?.bbox;

/** The area's box for these places. */
export const areaBox = (places) => unionBox(places.map(mainBox));
