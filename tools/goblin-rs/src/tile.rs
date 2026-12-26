// SPDX-License-Identifier: AGPL-3.0-only
// Decoder for one GOB tile (js/gob/tile.js). One pass reads every feature's
// id and tags and node positions; way coordinates and relation members are
// decoded when asked for.

use crate::bytes::{is_wide, unzigzag, ByteReader};
use crate::mercator::Box;
use std::sync::Arc;

pub const NODE: u8 = 0;
pub const WAY: u8 = 1;
pub const RELATION: u8 = 2;

const TAGS_CHANGED: u8 = 1;
const SHARED_TAGS: u8 = 2;
const RELATIONS_CHANGED: u8 = 4;
const GEOMETRY_CHANGED: u8 = 8;
const MEMBERS_CHANGED: u8 = 16;
const NODE_IDS_CHANGED: u8 = 32; // ways
const BBOX_CHANGED: u8 = 32; // relations
const IS_AREA: u8 = 64;

const START_TIP: i64 = 0x4000;
const MEMBERS_START_TEX: i64 = 0x400;
const RELATIONS_START_TEX: i64 = 0x800;
const MEMBERS_TEX_BITS: u32 = 11;
const RELATIONS_TEX_BITS: u32 = 12;
const WAYNODES_TEX_BITS: u32 = 12;
const TIP_DELTA_BITS: u32 = 15;
const MIN_NUMBER: i64 = -256;

/// A tag's key or value: one of the GOB's own strings (Str::global: made 'static once, so
/// copying one counts nothing: the threads don't contend for the counts of "name" and
/// "highway"), or a tile's, or a number's (counted).
#[derive(Clone)]
pub enum Str {
    G(&'static str),
    A(Arc<str>),
}
impl Str {
    /// One of the GOB's strings, kept till the process ends.
    pub fn global(s: &str) -> Str {
        Str::G(String::from(s).leak())
    }
}
impl std::ops::Deref for Str {
    type Target = str;
    fn deref(&self) -> &str {
        match self {
            Str::G(s) => s,
            Str::A(s) => s,
        }
    }
}
impl AsRef<str> for Str {
    fn as_ref(&self) -> &str {
        self
    }
}
impl std::borrow::Borrow<str> for Str {
    fn borrow(&self) -> &str {
        self
    }
}
impl From<&str> for Str {
    fn from(s: &str) -> Str {
        Str::A(Arc::from(s))
    }
}
impl From<String> for Str {
    fn from(s: String) -> Str {
        Str::A(Arc::from(s))
    }
}
impl PartialEq for Str {
    fn eq(&self, o: &Str) -> bool {
        **self == **o
    }
}
impl Eq for Str {}
impl PartialOrd for Str {
    fn partial_cmp(&self, o: &Str) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Str {
    fn cmp(&self, o: &Str) -> std::cmp::Ordering {
        (**self).cmp(&**o)
    }
}
impl std::hash::Hash for Str {
    fn hash<H: std::hash::Hasher>(&self, h: &mut H) {
        (**self).hash(h)
    }
}
impl std::fmt::Debug for Str {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        (**self).fmt(f)
    }
}
impl std::fmt::Display for Str {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        (**self).fmt(f)
    }
}
/// Tags in a JS object's insertion order (a repeated key keeps its first place).
pub type Tags = Arc<Vec<(Str, Str)>>;

#[derive(Clone, Debug)]
pub enum MemberRef {
    Local(u32),
    Foreign { tip: i64, tex: i64 },
}

#[derive(Clone, Debug)]
pub struct Member {
    pub r: MemberRef,
    pub role: Str,
}

pub struct Relation {
    pub bounds: Option<Box>,
    pub area: bool,
    members: Option<(usize, usize)>, // (offset, GOL size) of the member table
}

impl Relation {
    /// Has it a member table (js: rel.members defined)?
    pub fn has_members(&self) -> bool {
        self.members.is_some()
    }
}

pub struct Tile {
    bytes: Vec<u8>,
    pub ids: Vec<u64>,
    /// Each feature's tag table, where it is in `bytes` (NO_TAGS: none), read by `tags`.
    tags: Vec<u32>,
    xs: Vec<i32>,
    ys: Vec<i32>,
    geom: Vec<u32>,
    has_pos: Vec<bool>,
    area: Vec<bool>,
    relations: std::collections::HashMap<u32, Relation>,
    parents: Vec<(u32, u32)>, // (offset, GOL size) of each feature's parent-relation table
    /// A way's node IDs, where they are in `bytes` (0: none; the planet's GOB has them, a
    /// region's not): as many zigzag varints as its points, each from the one before (#646).
    nids: Vec<u32>,
    pub node_count: u32,
    pub way_count: u32,
    pub exports: Vec<i32>,
    local: Vec<Str>,
    /// What it holds on the heap, in bytes (about): see heap_bytes.
    heap: usize,
}

/// Per allocation, past what was asked for: malloc's header and rounding (about).
const MALLOC: usize = 16;

/// An Arc<str>'s allocation: its counts, its bytes.
fn str_heap(s: &str) -> usize {
    16 + s.len().next_multiple_of(8) + MALLOC
}

fn wide_number(v: u64) -> String {
    let mantissa = (v / 4) as i64 + MIN_NUMBER;
    let scale = (v & 3) as usize;
    if scale == 0 {
        return mantissa.to_string();
    }
    let neg = mantissa < 0;
    let mut digits = mantissa.unsigned_abs().to_string();
    while digits.len() < scale + 1 {
        digits.insert(0, '0');
    }
    let (a, b) = digits.split_at(digits.len() - scale);
    format!("{}{}.{}", if neg { "-" } else { "" }, a, b)
}

fn tag_value(ty: u64, v: u64, g: &[Str], local: &[Str]) -> Str {
    match ty {
        0 => Str::from((v as i64 + MIN_NUMBER).to_string()),
        1 => g[v as usize].clone(),
        2 => Str::from(wide_number(v)),
        _ => local[v as usize].clone(),
    }
}

fn set_tag(tags: &mut Vec<(Str, Str)>, k: Str, v: Str) {
    if let Some(e) = tags.iter_mut().find(|e| e.0 == k) {
        e.1 = v;
    } else {
        tags.push((k, v));
    }
}

/// A feature without tags (in Tile::tags).
const NO_TAGS: u32 = u32::MAX;

/// Past a tag table, reading nothing from it.
fn skip_tag_table(r: &mut ByteReader) {
    let tagged = r.varint();
    let size = tagged - (tagged & 1);
    let mut used = 0;
    if tagged & 1 != 0 {
        let local_size = r.varint() * 2;
        while used < local_size {
            let ty = r.varint() & 3;
            r.varint();
            used += 6 + (ty & 2);
        }
    }
    while used < size {
        let ty = r.varint() & 3;
        r.varint();
        used += 4 + (ty & 2);
    }
}

/// A tag table.
fn read_tag_table(r: &mut ByteReader, g: &[Str], local: &[Str]) -> Tags {
    let tagged = r.varint();
    let size = tagged - (tagged & 1);
    let mut tags = Vec::new();
    let mut used = 0;
    if tagged & 1 != 0 {
        let local_size = r.varint() * 2;
        while used < local_size {
            let key_bits = r.varint();
            let ty = key_bits & 3;
            let v = r.varint();
            set_tag(&mut tags, local[(key_bits >> 2) as usize].clone(), tag_value(ty, v, g, local));
            used += 6 + (ty & 2);
        }
    }
    let mut prev_key = 0u64;
    while used < size {
        let key_bits = r.varint() + prev_key;
        prev_key = key_bits & 0xfffc;
        let ty = key_bits & 3;
        let v = r.varint();
        set_tag(&mut tags, g[((key_bits & 0xffff_ffff) >> 2) as usize].clone(), tag_value(ty, v, g, local));
        used += 4 + (ty & 2);
    }
    Arc::new(tags)
}

fn skip_relation_table(r: &mut ByteReader, size: u64) {
    let mut used = 0;
    let mut foreign = false;
    while used < size {
        let rel = r.varint();
        let different = rel & 1 != 0;
        foreign = foreign || different;
        if foreign {
            used += if is_wide(unzigzag(rel >> 1), RELATIONS_TEX_BITS) { 4 } else { 2 };
            if different {
                used += if is_wide(r.svarint(), TIP_DELTA_BITS) { 4 } else { 2 };
            }
        } else {
            used += 4;
        }
    }
}

fn skip_way_node_table(r: &mut ByteReader, size: u64) {
    let mut used = 0;
    while used < size {
        let node = r.varint();
        if node & 1 != 0 {
            used += if is_wide(unzigzag(node >> 2), WAYNODES_TEX_BITS) { 4 } else { 2 };
            if node & 2 != 0 {
                used += if is_wide(r.svarint(), TIP_DELTA_BITS) { 4 } else { 2 };
            }
        } else {
            used += 4;
        }
    }
}

fn skip_member_table(r: &mut ByteReader, size: u64) {
    let mut used = 0;
    while used < size {
        let m = r.varint();
        if m & 1 != 0 {
            used += if is_wide(unzigzag(m >> 3), MEMBERS_TEX_BITS) { 4 } else { 2 };
            if m & 4 != 0 {
                used += if is_wide(r.svarint(), TIP_DELTA_BITS) { 4 } else { 2 };
            }
        } else {
            used += 4;
        }
        if m & 2 != 0 {
            used += if r.varint() & 1 != 0 { 2 } else { 4 };
        }
    }
}

pub fn decode_tile(bytes: Vec<u8>, bounds: &Box) -> Result<Tile, String> {
    let mut r = ByteReader::new(&bytes, 0);
    // 1. Feature index
    let count = r.varint() as usize;
    let mut ids = vec![0u64; count];
    let mut changed = vec![false; count];
    let mut type_start = [0usize, count, count];
    {
        let (mut ty, mut prev, mut i) = (0usize, 0u64, 0usize);
        while i < count {
            let rf = r.varint();
            if rf == 0 {
                ty += 1;
                type_start[ty] = i;
                prev = 0;
                continue;
            }
            let id = (rf >> 1) + prev;
            changed[i] = rf & 1 != 0;
            ids[i] = id;
            prev = id;
            i += 1;
        }
        if ty < 2 {
            type_start[2] = count;
        }
        if ty < 1 {
            type_start[1] = count;
        }
    }
    let node_count = type_start[1];
    let way_end = type_start[2];
    // 2. Local strings
    let n = r.varint() as usize;
    let local: Vec<Str> = (0..n).map(|_| Str::from(r.short_string())).collect();
    let mut heap: usize = local.iter().map(|s| str_heap(s)).sum();
    // 3. Shared tag tables
    let n = r.varint() as usize;
    // (Where each is: its tags are read when asked for, by Tile::tags.)
    let tables: Vec<u32> = (0..n)
        .map(|_| {
            let at = r.p as u32;
            skip_tag_table(&mut r);
            at
        })
        .collect();
    // 4. Shared relation tables (where they are)
    let n = r.varint();
    let mut rel_tables = Vec::with_capacity(n as usize);
    for _ in 0..n {
        let size = r.varint();
        rel_tables.push((r.p as u32, size as u32));
        skip_relation_table(&mut r, size);
    }
    // 5. Feature records
    let mut tags = vec![NO_TAGS; count];
    let mut xs = vec![0i32; count];
    let mut ys = vec![0i32; count];
    let mut geom = vec![0u32; count];
    let mut has_pos = vec![false; count];
    let mut area = vec![false; count];
    let mut relations = std::collections::HashMap::new();
    let mut parents = vec![(0u32, 0u32); count];
    let mut nids = vec![0u32; count];
    let mut prev_x = bounds.min_x;
    let mut prev_y = bounds.min_y;
    for i in 0..count {
        if !changed[i] {
            continue;
        }
        let flags = r.u8();
        if flags & TAGS_CHANGED != 0 {
            tags[i] = if flags & SHARED_TAGS != 0 {
                tables[r.varint() as usize]
            } else {
                let at = r.p as u32;
                skip_tag_table(&mut r);
                at
            };
        }
        if flags & RELATIONS_CHANGED != 0 {
            let v = r.varint();
            if v & 1 != 0 {
                parents[i] = rel_tables[(v >> 1) as usize];
            } else if v != 0 {
                parents[i] = (r.p as u32, v as u32);
                skip_relation_table(&mut r, v);
            }
        }
        if i < node_count {
            if flags & GEOMETRY_CHANGED != 0 {
                prev_x += r.svarint();
                prev_y += r.svarint();
                xs[i] = prev_x as i32;
                ys[i] = prev_y as i32;
                has_pos[i] = true;
            }
        } else if i < way_end {
            area[i] = flags & IS_AREA != 0;
            if flags & GEOMETRY_CHANGED != 0 {
                geom[i] = r.p as u32;
                xs[i] = prev_x as i32;
                ys[i] = prev_y as i32;
                let n = r.varint();
                if n > 0 {
                    prev_x += r.svarint();
                    prev_y += r.svarint();
                    r.skip_varints(2 * n - 2);
                }
                if flags & NODE_IDS_CHANGED != 0 {
                    nids[i] = r.p as u32;
                    r.skip_varints(n);
                }
            }
            if flags & MEMBERS_CHANGED != 0 {
                let size = r.varint();
                skip_way_node_table(&mut r, size);
            }
        } else {
            let mut rel = Relation { bounds: None, area: flags & IS_AREA != 0, members: None };
            if flags & BBOX_CHANGED != 0 {
                let min_x = prev_x + r.svarint();
                let min_y = prev_y + r.svarint();
                let w = r.varint() as i64;
                let h = r.varint() as i64;
                rel.bounds = Some(Box { min_x, min_y, max_x: min_x + w, max_y: min_y + h });
                prev_x = min_x;
                prev_y = min_y;
            }
            if flags & MEMBERS_CHANGED != 0 {
                let size = r.varint();
                rel.members = Some((r.p, size as usize));
                skip_member_table(&mut r, size);
            }
            relations.insert(i as u32, rel);
        }
    }
    // 6. Removed features
    {
        let mut n = r.varint();
        while n > 0 {
            if r.varint() != 0 {
                n -= 1;
            }
        }
    }
    // 7. Export table
    let tagged = r.varint();
    let v2 = tagged & 1 != 0;
    let replace = !v2 || tagged & 2 != 0;
    let n = if v2 { tagged / 4 } else { tagged / 2 } as usize;
    let mut exports = vec![-1i32; n];
    if n > 0 {
        if !replace {
            return Err("GOB: partial export-table patch in a snapshot tile".into());
        }
        let bias = if v2 { 0 } else { 1 };
        for e in exports.iter_mut() {
            *e = (r.varint() as i64 + bias - 1) as i32;
        }
    }
    if r.remaining() != 0 {
        return Err(format!("GOB: {} trailing bytes after tile", r.remaining()));
    }
    // The Vecs (each one allocation) and the relations' table (hashbrown: a byte of control per slot).
    heap += bytes.capacity()
        + 8 * ids.capacity()
        + 4 * tags.capacity()
        + 4 * (xs.capacity() + ys.capacity() + geom.capacity() + exports.capacity())
        + has_pos.capacity()
        + area.capacity()
        + 8 * parents.capacity()
        + 4 * nids.capacity()
        + std::mem::size_of::<Str>() * local.capacity()
        + relations.capacity() * (std::mem::size_of::<(u32, Relation)>() + 1)
        + 10 * MALLOC;
    Ok(Tile { bytes, ids, tags, xs, ys, geom, has_pos, area, relations, parents, nids, node_count: node_count as u32, way_count: (way_end - node_count) as u32, exports, local, heap })
}

impl Tile {
    /// What it holds on the heap, in bytes, about: its Vecs' capacities, its relations'
    /// table and its local strings (not the GOB's shared strings; tags are read
    /// when asked for, and not kept).
    pub fn heap_bytes(&self) -> usize {
        self.heap
    }
    pub fn count(&self) -> usize {
        self.ids.len()
    }
    /// Feature i's tags (`g`: the GOB's shared strings), read from the tile's bytes.
    pub fn tags(&self, i: usize, g: &[Str]) -> Option<Tags> {
        let at = self.tags[i];
        (at != NO_TAGS).then(|| read_tag_table(&mut ByteReader::new(&self.bytes, at as usize), g, &self.local))
    }
    /// Whether any of feature i's keys is one `f` wants: its keys alone read, nothing made.
    pub fn any_key(&self, i: usize, g: &[Str], f: impl Fn(&str) -> bool) -> bool {
        let at = self.tags[i];
        if at == NO_TAGS {
            return false;
        }
        let mut r = ByteReader::new(&self.bytes, at as usize);
        let tagged = r.varint();
        let size = tagged - (tagged & 1);
        let mut used = 0;
        if tagged & 1 != 0 {
            let local_size = r.varint() * 2;
            while used < local_size {
                let key_bits = r.varint();
                r.varint();
                if f(&self.local[(key_bits >> 2) as usize]) {
                    return true;
                }
                used += 6 + (key_bits & 2);
            }
        }
        let mut prev_key = 0u64;
        while used < size {
            let key_bits = r.varint() + prev_key;
            prev_key = key_bits & 0xfffc;
            r.varint();
            if f(&g[((key_bits & 0xffff_ffff) >> 2) as usize]) {
                return true;
            }
            used += 4 + (key_bits & 2);
        }
        false
    }
    /// Feature i's values of some keys, each a global string (its place in `g`), as
    /// `tags` would give them, reading no other tag's value: out[j] for keys[j] (None: not set).
    pub fn global_tags(&self, i: usize, g: &[Str], keys: &[u64], out: &mut [Option<Str>]) {
        out.iter_mut().for_each(|o| *o = None);
        let at = self.tags[i];
        if at == NO_TAGS {
            return;
        }
        let mut r = ByteReader::new(&self.bytes, at as usize);
        let tagged = r.varint();
        let size = tagged - (tagged & 1);
        let mut used = 0;
        if tagged & 1 != 0 {
            // (Local keys: strings the GOB's table hasn't, so none of these.)
            let local_size = r.varint() * 2;
            while used < local_size {
                let ty = r.varint() & 3;
                r.varint();
                used += 6 + (ty & 2);
            }
        }
        let mut prev_key = 0u64;
        while used < size {
            let key_bits = r.varint() + prev_key;
            prev_key = key_bits & 0xfffc;
            let ty = key_bits & 3;
            let v = r.varint();
            let k = (key_bits & 0xffff_ffff) >> 2;
            if let Some(j) = keys.iter().position(|&x| x == k) {
                out[j] = Some(tag_value(ty, v, g, &self.local));
            }
            used += 4 + (ty & 2);
        }
    }
    pub fn type_of(&self, i: usize) -> u8 {
        if i < self.node_count as usize {
            NODE
        } else if i < (self.node_count + self.way_count) as usize {
            WAY
        } else {
            RELATION
        }
    }
    /// A node's position, if it has one.
    pub fn node_xy(&self, i: usize) -> Option<(i32, i32)> {
        if self.has_pos[i] { Some((self.xs[i], self.ys[i])) } else { None }
    }
    /// The same, in degrees.
    pub fn node_point(&self, i: usize) -> Option<crate::geometry::Pt> {
        self.node_xy(i).map(|(x, y)| [crate::mercator::lon_from_x(x as f64), crate::mercator::lat_from_y(y as f64)])
    }
    pub fn is_area(&self, i: usize) -> bool {
        match self.relations.get(&(i as u32)) {
            Some(rel) => rel.area,
            None => self.area[i],
        }
    }
    /// A way's coordinates, x,y pairs (None: no geometry).
    pub fn way_coords(&self, i: usize) -> Option<Vec<f64>> {
        if self.geom[i] == 0 {
            return None;
        }
        Some(coords_of(self.xs[i], self.ys[i], &self.bytes[self.geom[i] as usize..]))
    }
    /// The box of way_coords' points, and how many: (min x, min y, max x, max y). Read off
    /// its bytes without keeping them, but for a way with a point at the south edge, which
    /// north_edge may move: from way_coords then.
    pub fn way_box(&self, i: usize) -> Option<(usize, [f64; 4])> {
        if self.geom[i] == 0 {
            return None;
        }
        let mut r = ByteReader::new(&self.bytes, self.geom[i] as usize);
        let n = r.varint() as usize;
        let (mut x, mut y) = (self.xs[i] as i64, self.ys[i] as i64);
        let (mut w, mut s, mut e, mut nn) = (i64::MAX, i64::MAX, i64::MIN, i64::MIN);
        for _ in 0..n {
            x += r.svarint();
            y += r.svarint();
            if y == i32::MIN as i64 {
                let c = self.way_coords(i)?;
                let mut b = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
                for p in c.chunks_exact(2) {
                    b = [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])];
                }
                return Some((n, b));
            }
            (w, s, e, nn) = (w.min(x), s.min(y), e.max(x), nn.max(y));
        }
        Some((n, [w as f64, s as f64, e as f64, nn as f64]))
    }
    /// The same as the tile holds them, to keep (way_coords's from coords_of): its first
    /// point, and its bytes (a count, then each point's deltas, varints).
    pub fn way_geom(&self, i: usize) -> Option<(i32, i32, std::boxed::Box<[u8]>)> {
        if self.geom[i] == 0 {
            return None;
        }
        let at = self.geom[i] as usize;
        let mut r = ByteReader::new(&self.bytes, at);
        let n = r.varint();
        r.skip_varints(2 * n);
        Some((self.xs[i], self.ys[i], self.bytes[at..r.p].to_vec().into_boxed_slice()))
    }
    /// A way's node IDs, one per point of way_coords (None: the GOB hasn't them).
    pub fn way_node_ids(&self, i: usize) -> Option<Vec<u64>> {
        if self.nids[i] == 0 || self.geom[i] == 0 {
            return None;
        }
        let mut r = ByteReader::new(&self.bytes, self.geom[i] as usize);
        let n = r.varint();
        let mut r = ByteReader::new(&self.bytes, self.nids[i] as usize);
        let mut id = 0i64;
        Some((0..n).map(|_| { id += r.svarint(); id as u64 }).collect())
    }
    pub fn relation(&self, i: usize) -> Option<&Relation> {
        self.relations.get(&(i as u32))
    }
    /// The relations a feature is a member of: local ones by feature index,
    /// foreign ones as (tip, tex).
    pub fn parent_relations(&self, i: usize) -> Vec<MemberRef> {
        let (at, size) = self.parents[i];
        let mut out = Vec::new();
        if size == 0 {
            return out;
        }
        let mut r = ByteReader::new(&self.bytes, at as usize);
        let (mut used, mut foreign, mut tip, mut tex) = (0u32, false, START_TIP, RELATIONS_START_TEX);
        while used < size {
            let rel = r.varint();
            let different = rel & 1 != 0;
            foreign = foreign || different;
            if foreign {
                let d = unzigzag(rel >> 1);
                tex += d;
                used += if is_wide(d, RELATIONS_TEX_BITS) { 4 } else { 2 };
                if different {
                    let td = r.svarint();
                    tip += td;
                    used += if is_wide(td, TIP_DELTA_BITS) { 4 } else { 2 };
                }
                out.push(MemberRef::Foreign { tip, tex });
            } else {
                used += 4;
                // (Local: counted from the tile's first relation.)
                out.push(MemberRef::Local(self.node_count + self.way_count + (rel >> 1) as u32));
            }
        }
        out
    }

    /// A relation's members (empty without a member table).
    pub fn members(&self, i: usize, g: &[Str]) -> Vec<Member> {
        let Some(rel) = self.relations.get(&(i as u32)) else { return Vec::new() };
        let Some((at, size)) = rel.members else { return Vec::new() };
        let mut r = ByteReader::new(&self.bytes, at);
        let mut out = Vec::new();
        let (mut used, mut tip, mut tex) = (0usize, START_TIP, MEMBERS_START_TEX);
        let mut role: Str = Str::from("");
        while used < size {
            let m = r.varint();
            let rf = if m & 1 != 0 {
                let d = unzigzag(m >> 3);
                tex += d;
                used += if is_wide(d, MEMBERS_TEX_BITS) { 4 } else { 2 };
                if m & 4 != 0 {
                    let td = r.svarint();
                    tip += td;
                    used += if is_wide(td, TIP_DELTA_BITS) { 4 } else { 2 };
                }
                MemberRef::Foreign { tip, tex }
            } else {
                used += 4;
                MemberRef::Local((m >> 2) as u32)
            };
            if m & 2 != 0 {
                let rv = r.varint();
                if rv & 1 != 0 {
                    role = g[(rv >> 1) as usize].clone();
                    used += 2;
                } else {
                    role = self.local[(rv >> 1) as usize].clone();
                    used += 4;
                }
            }
            out.push(Member { r: rf, role: role.clone() });
        }
        out
    }
}

/// A way's coordinates, x,y pairs, from its first point and its bytes (Tile::way_geom).
pub fn coords_of(x0: i32, y0: i32, bytes: &[u8]) -> Vec<f64> {
    let mut r = ByteReader::new(bytes, 0);
    let n = r.varint() as usize;
    let mut c = Vec::with_capacity(2 * n);
    let (mut x, mut y) = (x0 as i64, y0 as i64);
    for _ in 0..n {
        x += r.svarint();
        y += r.svarint();
        c.push(x as f64);
        c.push(y as f64);
    }
    north_edge(&mut c);
    c
}

/// A way's points past the map's north edge (85.05°N) back at it (#900): the GOB has them at
/// its south edge (y i32::MIN, as C++ casts an out-of-range y), so a run of points at the
/// south edge next to a point in the north goes to the north edge. (Antarctica's, south of
/// the edge, there rightly: their neighbours are south too. js/gob/tile.js northEdge: the same.)
pub fn north_edge(c: &mut [f64]) {
    const BOTTOM: f64 = i32::MIN as f64;
    let n = c.len() / 2;
    let mut a = 0;
    while a < n {
        if c[2 * a + 1] != BOTTOM {
            a += 1;
            continue;
        }
        let mut b = a;
        while b + 1 < n && c[2 * (b + 1) + 1] == BOTTOM {
            b += 1;
        }
        let north = (a > 0 && c[2 * (a - 1) + 1] > 0.0) || (b + 1 < n && c[2 * (b + 1) + 1] > 0.0);
        if north {
            for k in a..=b {
                c[2 * k + 1] = i32::MAX as f64;
            }
        }
        a = b + 1;
    }
}

#[cfg(test)]
mod north_tests {
    use super::north_edge;

    #[test]
    fn points_past_the_north_edge_back_at_it() {
        // (#900: way 1528889603's two points north of 85.05°N, at the GOB's south edge.)
        let (lo, hi) = (i32::MIN as f64, i32::MAX as f64);
        let mut c = vec![0.0, 2.0e9, 1.0, lo, 2.0, lo, 3.0, 2.1e9];
        north_edge(&mut c);
        assert_eq!(c, vec![0.0, 2.0e9, 1.0, hi, 2.0, hi, 3.0, 2.1e9]);
        // (Antarctica's, and a way starting at the edge in the south: as they are.)
        let mut s = vec![0.0, lo, 1.0, -2.0e9, 2.0, lo];
        north_edge(&mut s);
        assert_eq!(s, vec![0.0, lo, 1.0, -2.0e9, 2.0, lo]);
        let mut first = vec![0.0, lo, 1.0, 2.0e9];
        north_edge(&mut first);
        assert_eq!(first[1], hi);
    }
}
