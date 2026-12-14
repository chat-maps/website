// SPDX-License-Identifier: AGPL-3.0-only
// JavaScript's Math, to the bit: V8's exp and atan are fdlibm's (FreeBSD msun),
// as are the libm crate's; and Math.round rounds halves up, not away from zero.

pub fn exp(x: f64) -> f64 {
    libm::exp(x)
}

pub fn atan(x: f64) -> f64 {
    libm::atan(x)
}

/// Math.round: the nearest integer, halves toward +Infinity.
pub fn round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// Math.hypot of two (V8: the larger scaled, to avoid overflow; for finite
/// values it computes sqrt(a*a + b*b) with the max factored out).
pub fn hypot(a: f64, b: f64) -> f64 {
    let (a, b) = (a.abs(), b.abs());
    let max = a.max(b);
    if max == 0.0 {
        return 0.0;
    }
    // V8 (builtins-math-gen / math.tq): Kahan-compensated sum of (x/max)^2, then sqrt * max.
    let mut sum = 0.0f64;
    let mut compensation = 0.0f64;
    for v in [a, b] {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}
