// Minimal MVT reader: layers -> features { id, type, tags, geomLen }
import { PbfReader as Pbf } from 'pbf';
export function readTile(buf) {
  const pbf = new Pbf(buf), layers = {};
  pbf.readFields((tag, layers, pbf) => {
    if (tag !== 3) return;
    const L = { features: [], keys: [], values: [], extent: 4096 };
    pbf.readMessage((t, L, pbf) => {
      if (t === 1) L.name = pbf.readString();
      else if (t === 2) L.features.push(pbf.readMessage((t, f, pbf) => {
        if (t === 1) f.id = pbf.readVarint();
        else if (t === 2) { const end = pbf.readVarint() + pbf.pos; while (pbf.pos < end) f.tagIdx.push(pbf.readVarint()); }
        else if (t === 3) f.type = pbf.readVarint();
        else if (t === 4) { const end = pbf.readVarint() + pbf.pos; f.geomLen = 0; while (pbf.pos < end) { pbf.readVarint(); f.geomLen++; } }
      }, { tagIdx: [] }));
      else if (t === 3) L.keys.push(pbf.readString());
      else if (t === 4) L.values.push(pbf.readMessage((t, v, pbf) => { v.v = t === 1 ? pbf.readString() : t === 2 ? pbf.readFloat() : t === 3 ? pbf.readDouble() : t === 7 ? pbf.readBoolean() : pbf.readVarint(); }, {}).v);
      else if (t === 5) L.extent = pbf.readVarint();
    }, L);
    for (const f of L.features) { f.tags = {}; for (let i = 0; i < f.tagIdx.length; i += 2) f.tags[L.keys[f.tagIdx[i]]] = L.values[f.tagIdx[i + 1]]; delete f.tagIdx; }
    layers[L.name] = L;
  }, layers);
  return layers;
}
