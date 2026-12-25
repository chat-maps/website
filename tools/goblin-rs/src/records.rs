// SPDX-License-Identifier: AGPL-3.0-only
// A sidecar tile's JSON (the build's records) read straight into Recs: what JSON.parse
// would give, a few times faster than serde_json's tree. Numbers are parsed as JS
// parses them (Rust's f64 parse rounds correctly, as JS's does); tags keep a JS
// object's order.

use crate::codec::{Rec, Ring};
use crate::geometry::{Geom, Pt};
use crate::json;

pub struct Parser<'a> {
    b: &'a [u8],
    i: usize,
}

type R<T> = Result<T, String>;

impl<'a> Parser<'a> {
    pub fn new(b: &'a [u8]) -> Self {
        Parser { b, i: 0 }
    }
    fn err<T>(&self, what: &str) -> R<T> {
        Err(format!("goblin: JSON at byte {}: {what}", self.i))
    }
    #[inline]
    fn ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }
    #[inline]
    fn peek(&mut self) -> u8 {
        self.ws();
        *self.b.get(self.i).unwrap_or(&0)
    }
    #[inline]
    fn eat(&mut self, c: u8) -> R<()> {
        if self.peek() != c {
            return self.err(&format!("expected '{}'", c as char));
        }
        self.i += 1;
        Ok(())
    }
    /// After a value in a list: true for another (a comma), false at `close`.
    #[inline]
    fn more(&mut self, close: u8) -> R<bool> {
        match self.peek() {
            b',' => {
                self.i += 1;
                Ok(true)
            }
            c if c == close => {
                self.i += 1;
                Ok(false)
            }
            _ => self.err("expected ',' or a close"),
        }
    }
    /// Is the list (just opened) empty? (Then its close is eaten.)
    #[inline]
    fn empty(&mut self, close: u8) -> bool {
        if self.peek() == close {
            self.i += 1;
            return true;
        }
        false
    }
    fn string(&mut self) -> R<String> {
        self.eat(b'"')?;
        let start = self.i;
        while self.i < self.b.len() && self.b[self.i] != b'"' && self.b[self.i] != b'\\' {
            self.i += 1;
        }
        if self.b.get(self.i) == Some(&b'"') {
            let s = std::str::from_utf8(&self.b[start..self.i]).map_err(|e| e.to_string())?.to_string();
            self.i += 1;
            return Ok(s);
        }
        let mut out: Vec<u8> = self.b[start..self.i].to_vec();
        loop {
            match self.b.get(self.i) {
                None => return self.err("an unended string"),
                Some(b'"') => {
                    self.i += 1;
                    return String::from_utf8(out).map_err(|e| e.to_string());
                }
                Some(b'\\') => {
                    let c = *self.b.get(self.i + 1).unwrap_or(&0);
                    self.i += 2;
                    let ch = match c {
                        b'"' => '"',
                        b'\\' => '\\',
                        b'/' => '/',
                        b'b' => '\u{8}',
                        b'f' => '\u{c}',
                        b'n' => '\n',
                        b'r' => '\r',
                        b't' => '\t',
                        b'u' => {
                            let hi = self.hex4()?;
                            let cp = if (0xD800..0xDC00).contains(&hi) && self.b.get(self.i) == Some(&b'\\') && self.b.get(self.i + 1) == Some(&b'u') {
                                self.i += 2;
                                let lo = self.hex4()?;
                                if !(0xDC00..0xE000).contains(&lo) {
                                    return self.err("a lone surrogate");
                                }
                                0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00)
                            } else {
                                hi
                            };
                            match char::from_u32(cp) {
                                Some(ch) => ch,
                                None => return self.err("a lone surrogate"),
                            }
                        }
                        _ => return self.err("a bad escape"),
                    };
                    let mut buf = [0u8; 4];
                    out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                }
                Some(&c) => {
                    out.push(c);
                    self.i += 1;
                }
            }
        }
    }
    fn hex4(&mut self) -> R<u32> {
        let s = self.b.get(self.i..self.i + 4).ok_or("goblin: JSON: a short \\u")?;
        self.i += 4;
        u32::from_str_radix(std::str::from_utf8(s).map_err(|e| e.to_string())?, 16).map_err(|e| e.to_string())
    }
    fn number_text(&mut self) -> &'a str {
        self.ws();
        let start = self.i;
        while self.i < self.b.len() && matches!(self.b[self.i], b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E') {
            self.i += 1;
        }
        // (Only ASCII bytes were taken.)
        unsafe { std::str::from_utf8_unchecked(&self.b[start..self.i]) }
    }
    #[inline]
    fn num(&mut self) -> R<f64> {
        let t = self.number_text();
        t.parse::<f64>().map_err(|_| format!("goblin: JSON at byte {}: a number ({t:?})", self.i))
    }
    fn int(&mut self) -> R<i64> {
        let t = self.number_text();
        match t.parse::<i64>() {
            Ok(v) => Ok(v),
            Err(_) => t.parse::<f64>().map(|v| v as i64).map_err(|_| format!("goblin: JSON at byte {}: a number ({t:?})", self.i)),
        }
    }
    fn skip(&mut self) -> R<()> {
        match self.peek() {
            b'"' => {
                self.string()?;
            }
            b'{' => {
                self.i += 1;
                if !self.empty(b'}') {
                    loop {
                        self.string()?;
                        self.eat(b':')?;
                        self.skip()?;
                        if !self.more(b'}')? {
                            break;
                        }
                    }
                }
            }
            b'[' => {
                self.i += 1;
                if !self.empty(b']') {
                    loop {
                        self.skip()?;
                        if !self.more(b']')? {
                            break;
                        }
                    }
                }
            }
            b't' | b'f' | b'n' => {
                for w in [&b"true"[..], b"false", b"null"] {
                    if self.b[self.i..].starts_with(w) {
                        self.i += w.len();
                        return Ok(());
                    }
                }
                return self.err("a bad word");
            }
            _ => {
                self.num()?;
            }
        }
        Ok(())
    }
    fn list<T>(&mut self, mut f: impl FnMut(&mut Self) -> R<T>) -> R<Vec<T>> {
        self.eat(b'[')?;
        let mut out = Vec::new();
        if self.empty(b']') {
            return Ok(out);
        }
        loop {
            out.push(f(self)?);
            if !self.more(b']')? {
                return Ok(out);
            }
        }
    }
    fn obj(&mut self, mut f: impl FnMut(&mut Self, String) -> R<()>) -> R<()> {
        self.eat(b'{')?;
        if self.empty(b'}') {
            return Ok(());
        }
        loop {
            let k = self.string()?;
            self.eat(b':')?;
            f(self, k)?;
            if !self.more(b'}')? {
                return Ok(());
            }
        }
    }
    fn pt(&mut self) -> R<Pt> {
        self.eat(b'[')?;
        let x = self.num()?;
        self.eat(b',')?;
        let y = self.num()?;
        self.eat(b']')?;
        Ok([x, y])
    }
    fn pts(&mut self) -> R<Vec<Pt>> {
        self.list(|p| p.pt())
    }
    fn geom(&mut self) -> R<Geom> {
        let mut ty: Option<String> = None;
        let mut g: Option<Geom> = None;
        self.obj(|p, k| {
            match k.as_str() {
                "type" => ty = Some(p.string()?),
                "coordinates" | "geometries" => {
                    // (The build writes "type" first.)
                    let Some(t) = ty.as_deref() else { return p.err("a geometry's type after its coordinates") };
                    g = Some(match t {
                        "Point" => Geom::Point(p.pt()?),
                        "MultiPoint" => Geom::MultiPoint(p.pts()?),
                        "LineString" => Geom::LineString(p.pts()?),
                        "MultiLineString" => Geom::MultiLineString(p.list(|p| p.pts())?),
                        "Polygon" => Geom::Polygon(p.list(|p| p.pts())?),
                        "MultiPolygon" => Geom::MultiPolygon(p.list(|p| p.list(|p| p.pts()))?),
                        "GeometryCollection" => Geom::GeometryCollection(p.list(|p| p.geom())?),
                        t => return p.err(&format!("geometry {t}")),
                    });
                }
                _ => p.skip()?,
            }
            Ok(())
        })?;
        g.ok_or_else(|| "goblin: a geometry without coordinates".to_string())
    }
    fn kind(&mut self) -> R<u8> {
        match self.string()?.as_str() {
            "n" => Ok(0),
            "w" => Ok(1),
            "r" => Ok(2),
            t => self.err(&format!("type {t}")),
        }
    }
    fn rec(&mut self) -> R<Rec> {
        let mut r = Rec { t: 0, id: 0, tags: Vec::new(), p: None, b: None, tl: 0, pt: None, wz: None, ca: None, cl: None, g: None, o: None, m: None, sq: None, pa: None, j: None, gc: None, oc: None };
        self.obj(|p, k| {
            match k.as_str() {
                "t" => r.t = p.kind()?,
                "id" => r.id = p.int()?,
                "tags" => {
                    let mut tags = Vec::new();
                    p.obj(|p, k| {
                        if p.peek() != b'"' {
                            return p.err(&format!("tag {k} isn't a string"));
                        }
                        tags.push((k, p.string()?));
                        Ok(())
                    })?;
                    // (In a JS object's order, as JSON.parse would give them.)
                    let order: Vec<usize> = {
                        let keys = json::key_order(tags.iter().map(|(k, _)| k.as_str()));
                        if keys.iter().zip(&tags).all(|(a, (b, _))| *a == b.as_str()) {
                            Vec::new()
                        } else {
                            keys.iter().map(|k| tags.iter().position(|(t, _)| t == k).unwrap()).collect()
                        }
                    };
                    r.tags = if order.is_empty() { tags } else { order.iter().map(|&i| tags[i].clone()).collect() };
                }
                "p" => r.p = Some(p.pt()?),
                "b" => {
                    let v = p.list(|p| p.num())?;
                    if v.len() != 4 {
                        return p.err("a box of other than 4");
                    }
                    r.b = Some([v[0], v[1], v[2], v[3]]);
                }
                "tl" => {
                    r.tl = match p.peek() {
                        b'"' if p.string()? == "blob" => 2,
                        b't' | b'f' => {
                            let t = p.b[p.i] == b't';
                            p.skip()?;
                            t as u8
                        }
                        _ => return p.err("tl"),
                    }
                }
                "pt" => r.pt = Some(p.int()? as u32),
                "wz" => r.wz = Some(p.int()? as u8),
                "ca" => r.ca = Some(p.int()? as u32),
                "cl" => r.cl = Some(p.int()? as u32),
                "g" => r.g = Some(p.geom()?),
                "o" => r.o = Some(p.geom()?),
                "sq" => {
                    r.sq = Some(p.list(|p| {
                        if p.peek() == b'[' {
                            Ok(Ring::Square(p.list(|p| p.int())?))
                        } else {
                            Ok(if p.int()? == 1 { Ring::Fine } else { Ring::Plain })
                        }
                    })?)
                }
                "m" => {
                    r.m = Some(p.list(|p| {
                        p.eat(b'[')?;
                        let t = p.kind()?;
                        p.eat(b',')?;
                        let id = p.int()?;
                        let role = if p.peek() == b',' {
                            p.i += 1;
                            if p.peek() == b'"' { p.string()? } else { p.skip()?; String::new() }
                        } else {
                            String::new()
                        };
                        p.eat(b']')?;
                        Ok((t, id, role))
                    })?)
                }
                // (Its parents' IDs, as goblin-rs build gives them: for tests' records.)
                "pa" => r.pa = Some(p.list(|p| Ok(p.int()? as u64))?),
                // (And its junctions, [index, node ID] each: the same.)
                "j" => {
                    r.j = Some(p.list(|p| {
                        p.eat(b'[')?;
                        let i = p.int()? as u32;
                        p.eat(b',')?;
                        let id = p.int()? as u64;
                        p.eat(b']')?;
                        Ok((i, id))
                    })?)
                }
                _ => p.skip()?,
            }
            Ok(())
        })?;
        Ok(r)
    }
    pub fn records(&mut self) -> R<Vec<Rec>> {
        let rs = self.list(|p| p.rec())?;
        self.ws();
        if self.i != self.b.len() {
            return self.err("more after the records");
        }
        Ok(rs)
    }
}
