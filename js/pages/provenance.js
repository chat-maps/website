// SPDX-License-Identifier: AGPL-3.0-only
// The page's requests for data say which page and version of the site they're from: see
// js/shared/provenance.js. Imported first. ("dev": the sources, unbundled.)
import { saying } from "../shared/provenance.js";

const page = typeof document !== "undefined" && typeof location !== "undefined" && typeof process === "undefined";
/** The page and version, as a path; its workers' name. (undefined in Node: the tests.) */
export const FROM = page ? `${location.pathname}?site=${document.querySelector("script[data-version]")?.dataset.version ?? "dev"}` : undefined;
if (page) globalThis.fetch = saying(globalThis.fetch.bind(globalThis), FROM);
