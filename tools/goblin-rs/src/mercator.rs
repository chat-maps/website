// SPDX-License-Identifier: AGPL-3.0-only
// GeoDesk coordinates (js/gob/mercator.js): int32 Web Mercator over the full
// 32-bit range, and the tile grid laid over it. The float steps are in the
// same order as the JS, so results agree to the bit.

pub const MAP_WIDTH: f64 = 4294967294.9999;
const TWO_31: f64 = 2147483648.0;

#[derive(Clone, Copy, Debug)]
pub struct Box {
    pub min_x: i64,
    pub min_y: i64,
    pub max_x: i64,
    pub max_y: i64,
}

pub fn lon_from_x(x: f64) -> f64 {
    (x * 360.0) / MAP_WIDTH
}

pub fn lat_from_y(y: f64) -> f64 {
    (crate::jsmath::atan(crate::jsmath::exp((y * std::f64::consts::PI * 2.0) / MAP_WIDTH)) * 360.0) / std::f64::consts::PI - 90.0
}

/// lon_from_x and lat_from_y backwards (not to the bit: for boxes to look in).
pub fn x_from_lon(lon: f64) -> f64 {
    lon * MAP_WIDTH / 360.0
}

pub fn y_from_lat(lat: f64) -> f64 {
    (((lat + 90.0) * std::f64::consts::PI / 360.0).tan()).ln() * MAP_WIDTH / (std::f64::consts::PI * 2.0)
}

pub fn column_from_x(x: i64, zoom: u32) -> i64 {
    ((x as f64 + TWO_31) / 2f64.powi(32 - zoom as i32)).floor() as i64
}

pub fn row_from_y(y: i64, zoom: u32) -> i64 {
    ((TWO_31 - 1.0 - y as f64) / 2f64.powi(32 - zoom as i32)).floor() as i64
}

/// Bounds of tile (zoom, col, row), inclusive, in GeoDesk units.
pub fn tile_bounds(zoom: u32, col: i64, row: i64) -> Box {
    let extent = 1i64 << (32 - zoom);
    let min_x = if zoom == 0 { -(1i64 << 31) } else { (col - (1i64 << (zoom - 1))) * extent };
    let max_y = (1i64 << 31) - 1 - row * extent;
    Box { min_x, min_y: max_y - extent + 1, max_x: min_x + extent - 1, max_y }
}

/// [west, south, east, north] in degrees.
pub fn bbox_from_box(b: &Box) -> [f64; 4] {
    [lon_from_x(b.min_x as f64), lat_from_y(b.min_y as f64), lon_from_x(b.max_x as f64), lat_from_y(b.max_y as f64)]
}
