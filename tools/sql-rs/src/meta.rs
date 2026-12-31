// SPDX-License-Identifier: AGPL-3.0-only
//! meta (#1233): one row, of the data itself. What its index.json says: nothing more is read.
use crate::table::Engine;
use crate::tiles::Data;
use crate::vtab::{result_said, Ctx, Value};
use crate::Res;
use rusqlite::ffi;
use serde::Deserialize;
use std::ffi::{c_int, CStr};

/// Of index.json: where the data's from, and what it was built by.
#[derive(Deserialize, Default, PartialEq, Debug)]
pub struct Source {
    /// (The GOB's: a pois build and the name index made of the same one have the same, #1331.)
    #[serde(default)]
    guid: Option<String>,
    #[serde(default)]
    timestamp: Option<String>,
    #[serde(default)]
    revision: Option<i64>,
}
impl Source {
    /// Whether two builds are of the same data: both say where they're from, alike.
    pub fn same(&self, o: &Source) -> bool {
        self.guid.is_some() && self.revision.is_some() && self == o
    }
}
#[derive(Deserialize, Default)]
pub struct Built {
    #[serde(default)]
    commit: Option<String>,
}
/// A region's cut's place (none: cut by a box), the build it's of, and when it was made.
#[derive(Deserialize, Default)]
pub struct Cut {
    #[serde(default)]
    pub place: Option<Place>,
    #[serde(default)]
    pub of: Option<String>,
    #[serde(default)]
    pub made: Option<String>,
}
#[derive(Deserialize)]
pub struct Place {
    osm: String,
    name: String,
}

enum Said {
    Text(Option<String>),
    Int(Option<i64>),
}
fn row(e: &'static Engine) -> Res<[Said; 9]> {
    let d: &Data = e.data()?;
    let (source, built, cut, bbox) = d.about();
    let place = |f: fn(&Place) -> &String| cut.and_then(|c| c.place.as_ref()).map(|p| f(p).clone());
    // (A cut's build is the one it's of, by its URL.)
    let build = match cut {
        Some(c) => c.of.as_ref().map(|u| u.trim_end_matches('/').rsplit('/').next().unwrap_or(u).to_string()),
        None => d.host.build(),
    };
    // (With layers over it: as recent as they are, which no day's revision is. A build's time has thousandths.)
    let (time, revision) = match e.late.get() {
        Some(l) => (l.to.as_ref().map(|t| if t.contains('.') { t.clone() } else { t.replace('Z', ".000Z") }), None),
        None => (source.timestamp.clone(), source.revision),
    };
    Ok([
        Said::Text(time),
        Said::Int(revision),
        Said::Text(build),
        Said::Text(built.commit.clone()),
        Said::Text(Some(d.format.clone())),
        Said::Text(place(|p| &p.name)),
        Said::Text(place(|p| &p.osm)),
        Said::Text(bbox.map(|b| b.map(|v| v.to_string()).join(","))),
        Said::Text(cut.and_then(|c| c.made.clone())),
    ])
}

#[derive(Clone, Copy)]
pub struct Meta;
impl crate::vtab::Table for Meta {
    /// Whether it's past its row.
    type Cursor = bool;
    fn name(self) -> &'static CStr {
        c"meta"
    }
    fn schema(self) -> &'static CStr {
        c"CREATE TABLE x(osm_timestamp TEXT, osm_revision INTEGER, build TEXT, build_commit TEXT, format TEXT, region TEXT, region_osm TEXT, region_bbox TEXT, cut_made TEXT)"
    }
    fn takes(self, _: c_int) -> bool {
        false
    }
    unsafe fn plan(self, _: &'static Engine, info: *mut ffi::sqlite3_index_info) -> String {
        ((*info).estimatedCost, (*info).estimatedRows) = (1.0, 1);
        String::new()
    }
    unsafe fn filter(self, _: &'static Engine, past: &mut bool, _: c_int, _: &[u8], _: &[Value]) -> Res<()> {
        *past = false;
        Ok(())
    }
    fn next(self, _: &'static Engine, past: &mut bool) -> Res<()> {
        *past = true;
        Ok(())
    }
    fn eof(self, past: &bool) -> bool {
        *past
    }
    fn rowid(self, _: &bool) -> i64 {
        1
    }
    unsafe fn column(self, e: &'static Engine, _: &mut bool, ctx: Ctx, col: c_int) -> Res<()> {
        match &row(e)?[col as usize] {
            Said::Text(s) => result_said(ctx, s.as_deref().unwrap_or("")),
            Said::Int(Some(n)) => ffi::sqlite3_result_int64(ctx, *n),
            Said::Int(None) => ffi::sqlite3_result_null(ctx),
        }
        Ok(())
    }
}
