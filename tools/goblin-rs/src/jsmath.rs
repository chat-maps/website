// SPDX-License-Identifier: AGPL-3.0-only
// JavaScript's Math, to the bit: V8's exp, atan and atan2 are fdlibm's (FreeBSD msun),
// as are the libm crate's; and Math.round rounds halves up, not away from zero. Its
// sin and cos are fdlibm's too, but the libm crate's (musl's) kernels differ in the
// last bit now and then: so here are fdlibm's (V8's ieee754.cc), for |x| < 3π/4 only.

pub fn exp(x: f64) -> f64 {
    libm::exp(x)
}

pub fn atan(x: f64) -> f64 {
    libm::atan(x)
}

pub fn atan2(y: f64, x: f64) -> f64 {
    libm::atan2(y, x)
}

fn high(x: f64) -> i32 {
    (x.to_bits() >> 32) as i32
}

// fdlibm's k_cos.c, k_sin.c and e_rem_pio2.c's first case.
const C1: f64 = 4.16666666666666019037e-02;
const C2: f64 = -1.38888888888741095749e-03;
const C3: f64 = 2.48015872894767294178e-05;
const C4: f64 = -2.75573143513906633035e-07;
const C5: f64 = 2.08757232129817482790e-09;
const C6: f64 = -1.13596475577881948265e-11;
const S1: f64 = -1.66666666666666324348e-01;
const S2: f64 = 8.33333333332248946124e-03;
const S3: f64 = -1.98412698298579493134e-04;
const S4: f64 = 2.75573137070700676789e-06;
const S5: f64 = -2.50507602534068634195e-08;
const S6: f64 = 1.58969099521155010221e-10;
const PIO2_1: f64 = 1.57079632673412561417e+00;
const PIO2_1T: f64 = 6.07710050650619224932e-11;
const PIO2_2: f64 = 6.07710050630396597660e-11;
const PIO2_2T: f64 = 2.02226624879595063154e-21;

fn kernel_cos(x: f64, y: f64) -> f64 {
    let ix = high(x) & 0x7fffffff;
    if ix < 0x3e400000 && x as i32 == 0 {
        return 1.0;
    }
    let z = x * x;
    let r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
    if ix < 0x3fd33333 {
        return 1.0 - (0.5 * z - (z * r - x * y));
    }
    let qx = if ix > 0x3fe90000 { 0.28125 } else { f64::from_bits(((ix - 0x00200000) as u64) << 32) };
    let hz = 0.5 * z - qx;
    (1.0 - qx) - (hz - (z * r - x * y))
}

fn kernel_sin(x: f64, y: f64, iy: bool) -> f64 {
    let ix = high(x) & 0x7fffffff;
    if ix < 0x3e400000 && x as i32 == 0 {
        return x;
    }
    let z = x * x;
    let v = z * x;
    let r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
    if !iy { x + v * (S1 + z * r) } else { x - ((z * (0.5 * y - v * r) - y) - v * S1) }
}

/// x less a quarter turn (n = ±1), as y0 + y1.
fn rem_pio2(x: f64) -> (i32, f64, f64) {
    let hx = high(x);
    let ix = hx & 0x7fffffff;
    assert!(ix < 0x4002d97c, "jsmath: sin and cos only for |x| < 3π/4");
    if hx > 0 {
        let z = x - PIO2_1;
        if ix != 0x3ff921fb {
            let y0 = z - PIO2_1T;
            return (1, y0, (z - y0) - PIO2_1T);
        }
        let z = z - PIO2_2;
        let y0 = z - PIO2_2T;
        return (1, y0, (z - y0) - PIO2_2T);
    }
    let z = x + PIO2_1;
    if ix != 0x3ff921fb {
        let y0 = z + PIO2_1T;
        return (-1, y0, (z - y0) + PIO2_1T);
    }
    let z = z + PIO2_2;
    let y0 = z + PIO2_2T;
    (-1, y0, (z - y0) + PIO2_2T)
}

pub fn cos(x: f64) -> f64 {
    if high(x) & 0x7fffffff <= 0x3fe921fb {
        return kernel_cos(x, 0.0);
    }
    let (n, a, b) = rem_pio2(x);
    if n == 1 { -kernel_sin(a, b, true) } else { kernel_sin(a, b, true) }
}

pub fn sin(x: f64) -> f64 {
    if high(x) & 0x7fffffff <= 0x3fe921fb {
        return kernel_sin(x, 0.0, false);
    }
    let (n, a, b) = rem_pio2(x);
    if n == 1 { kernel_cos(a, b) } else { -kernel_cos(a, b) }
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
