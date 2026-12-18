//! IDS.bin: what IDS.json holds (the basemap's IDs, predict-ids'), in 1 to 3 bytes an ID, not
//! about 11, and read straight into the build's ID sets, with no list of 8-byte IDs first.
//! tools/goblin/idsfile.mjs reads it too. In order:
//!   "goblids1"; the zoom; the build's text (its length, then its UTF-8);
//!   node, way, relation: a count, then each ID as its gap from the one before (sorted, no
//!   repeats; the first's from 0);
//!   node, way, relation again, their lakes (waterFrom): a count, then each as its ID's gap
//!   and its zoom (a byte).
//! Every number but the zooms is a varint (7 bits a byte, low first; the top bit: more).
use std::io::{BufRead, Write};

pub const MAGIC: &[u8; 8] = b"goblids1";

fn put(w: &mut impl Write, mut v: u64) -> std::io::Result<()> {
    let mut b = [0u8; 10];
    let mut n = 0;
    while v >= 0x80 {
        b[n] = v as u8 | 0x80;
        v >>= 7;
        n += 1;
    }
    b[n] = v as u8;
    w.write_all(&b[..=n])
}

/// Writes IDS.bin: new(), then for each list (node, way, relation, then their lakes) list()
/// and its IDs (and lakes' zooms), in order.
pub struct Out<W: Write> {
    w: W,
    last: Option<u64>,
    left: u64,
}

impl<W: Write> Out<W> {
    pub fn new(mut w: W, zoom: u64, build: &str) -> std::io::Result<Out<W>> {
        w.write_all(MAGIC)?;
        put(&mut w, zoom)?;
        put(&mut w, build.len() as u64)?;
        w.write_all(build.as_bytes())?;
        Ok(Out { w, last: None, left: 0 })
    }
    /// The next list, of n.
    pub fn list(&mut self, n: u64) -> std::io::Result<()> {
        assert_eq!(self.left, 0, "IDS.bin: a list's IDs short of its count");
        self.last = None;
        self.left = n;
        put(&mut self.w, n)
    }
    pub fn id(&mut self, id: u64) -> std::io::Result<()> {
        assert!(self.left > 0, "IDS.bin: more IDs than the list's count");
        let gap = match self.last {
            Some(l) if id <= l => panic!("IDS.bin: IDs out of order ({id} after {l})"),
            Some(l) => id - l,
            None => id,
        };
        self.last = Some(id);
        self.left -= 1;
        put(&mut self.w, gap)
    }
    /// A lake's zoom, after its ID.
    pub fn zoom(&mut self, z: u8) -> std::io::Result<()> {
        self.w.write_all(&[z])
    }
    pub fn finish(mut self) -> std::io::Result<W> {
        assert_eq!(self.left, 0, "IDS.bin: a list's IDs short of its count");
        self.w.flush()?;
        Ok(self.w)
    }
}

/// Whether the file at path is IDS.bin (else IDS.json).
pub fn is_bin(path: &str) -> bool {
    let mut b = [0u8; 8];
    std::fs::File::open(path).and_then(|mut f| std::io::Read::read_exact(&mut f, &mut b)).is_ok() && &b == MAGIC
}

struct In<R: BufRead> {
    r: R,
    path: String,
}

impl<R: BufRead> In<R> {
    fn byte(&mut self) -> u8 {
        let mut b = [0u8; 1];
        std::io::Read::read_exact(&mut self.r, &mut b).unwrap_or_else(|e| panic!("{}: {e} (cut short?)", self.path));
        b[0]
    }
    fn get(&mut self) -> u64 {
        let (mut v, mut shift) = (0u64, 0);
        loop {
            let b = self.byte();
            if shift > 63 || (shift == 63 && b > 1) {
                panic!("{}: a number too big for 64 bits", self.path);
            }
            v |= ((b & 0x7f) as u64) << shift;
            if b & 0x80 == 0 {
                return v;
            }
            shift += 7;
        }
    }
    /// A list's IDs, each to f, and its count.
    fn ids(&mut self, mut f: impl FnMut(&mut Self, u64)) -> u64 {
        let n = self.get();
        let mut last: Option<u64> = None;
        for _ in 0..n {
            let gap = self.get();
            let id = match last {
                Some(l) if gap == 0 => panic!("{}: an ID repeated ({l})", self.path),
                Some(l) => l.checked_add(gap).unwrap_or_else(|| panic!("{}: an ID too big for 64 bits", self.path)),
                None => gap,
            };
            last = Some(id);
            f(self, id);
        }
        n
    }
}

/// Reads IDS.bin: each ID to id(type, id) in order (by type, then sorted, no repeats), each
/// lake onto water (by type, sorted); its zoom and build.
pub fn read(path: &str, mut id: impl FnMut(usize, u64), water: &mut crate::build::Water) -> (u64, String) {
    let f = std::fs::File::open(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let mut r = In { r: std::io::BufReader::with_capacity(1 << 20, f), path: path.to_string() };
    let mut m = [0u8; 8];
    for b in m.iter_mut() {
        *b = r.byte();
    }
    assert!(&m == MAGIC, "{path}: not IDS.bin");
    let zoom = r.get();
    let n = r.get();
    let build: Vec<u8> = (0..n).map(|_| r.byte()).collect();
    let build = String::from_utf8(build).unwrap_or_else(|_| panic!("{path}: its build isn't UTF-8"));
    for t in 0..3 {
        r.ids(|_, x| id(t, x));
    }
    for w in water.iter_mut() {
        r.ids(|r, x| {
            let z = r.byte();
            w.push((x, z));
        });
    }
    let mut rest = [0u8; 1];
    if std::io::Read::read(&mut r.r, &mut rest).unwrap_or_else(|e| panic!("{path}: {e}")) != 0 {
        panic!("{path}: more after its lists");
    }
    (zoom, build)
}
