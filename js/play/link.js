// SPDX-License-Identifier: AGPL-3.0-only
// A program in a link, after its # (so it never reaches the server): #code=1.<it, compressed>.
// ("1.": how it's packed, as js/map/core/sharelink.js.)
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
const MOST = 200_000; // (characters: a link's can't be a bomb)

export async function packed(code) {
  const bytes = await pipe(new TextEncoder().encode(code), new CompressionStream("deflate-raw"));
  return `1.${btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}
export async function unpacked(text) {
  if (!text.startsWith("1.")) throw new Error("this link was made by a newer version of the page: reload it");
  if (text.length > MOST) throw new Error("the program in this link is too long");
  try {
    const bytes = Uint8Array.from(atob(text.slice(2).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader(), decoder = new TextDecoder();
    let out = "";
    for (let r; !(r = await reader.read()).done;) if ((out += decoder.decode(r.value, { stream: true })).length > MOST) { reader.cancel(); throw new Error("too long"); }
    return out + decoder.decode();
  } catch { throw new Error("the link is damaged or cut off (was all of it copied?)"); }
}
