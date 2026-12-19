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

/// Math.log10: V8's (ieee754.cc, fdlibm's e_log10.c: log, then scaled by log10(2)'s two
/// halves), not the libm crate's (musl's, by log1p's kernel: now and then a bit off, #491).
/// For x > 0 and finite, as the build asks; anything else, as libm's.
pub fn log10(x: f64) -> f64 {
    const IVLN10: f64 = 4.34294481903251816668e-01;
    const LOG10_2HI: f64 = 3.01029995663611771306e-01;
    const LOG10_2LO: f64 = 3.69423907715893078616e-13;
    let bits = x.to_bits();
    let (mut hx, lx) = ((bits >> 32) as i32, bits as u32);
    if hx < 0x00100000 || hx >= 0x7ff00000 {
        return libm::log10(x); // (0, negative, subnormal, infinite, NaN)
    }
    if hx == 0x3ff00000 && lx == 0 {
        return 0.0;
    }
    let k = (hx >> 20) - 1023;
    let i = ((k as u32 & 0x80000000) >> 31) as i32;
    hx = (hx & 0x000fffff) | ((0x3ff - i) << 20);
    let y = (k + i) as f64;
    let x = f64::from_bits(((hx as u32 as u64) << 32) | lx as u64);
    let z = y * LOG10_2LO + IVLN10 * log(x);
    z + y * LOG10_2HI
}

/// Math.log: V8's (ieee754.cc, fdlibm's e_log.c), not the libm crate's (musl's newer,
/// table-driven one: 0.2% of logs a bit off, #491). For x > 0 and finite, normal; anything
/// else, as libm's.
pub fn log(x: f64) -> f64 {
    const LN2_HI: f64 = 6.93147180369123816490e-01;
    const LN2_LO: f64 = 1.90821492927058770002e-10;
    const LG1: f64 = 6.666666666666735130e-01;
    const LG2: f64 = 3.999999999940941908e-01;
    const LG3: f64 = 2.857142874366239149e-01;
    const LG4: f64 = 2.222219843214978396e-01;
    const LG5: f64 = 1.818357216161805012e-01;
    const LG6: f64 = 1.531383769920937332e-01;
    const LG7: f64 = 1.479819860511658591e-01;
    let bits = x.to_bits();
    let (mut hx, lx) = ((bits >> 32) as i32, bits as u32);
    if hx < 0x00100000 || hx >= 0x7ff00000 {
        return libm::log(x);
    }
    let mut k = (hx >> 20) - 1023;
    hx &= 0x000fffff;
    let i = (hx + 0x95f64) & 0x100000;
    let x = f64::from_bits((((hx | (i ^ 0x3ff00000)) as u32 as u64) << 32) | lx as u64); // x or x/2
    k += i >> 20;
    let f = x - 1.0;
    let dk = k as f64;
    if (0x000fffff & (2 + hx)) < 3 {
        // (|f| < 2**-20)
        if f == 0.0 {
            return if k == 0 { 0.0 } else { dk * LN2_HI + dk * LN2_LO };
        }
        let r = f * f * (0.5 - 0.33333333333333333 * f);
        return if k == 0 { f - r } else { dk * LN2_HI - ((r - dk * LN2_LO) - f) };
    }
    let s = f / (2.0 + f);
    let z = s * s;
    let w = z * z;
    let t1 = w * (LG2 + w * (LG4 + w * LG6));
    let t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
    let r = t2 + t1;
    if ((hx - 0x6147a) | (0x6b851 - hx)) > 0 {
        let hfsq = 0.5 * f * f;
        if k == 0 { f - (hfsq - s * (hfsq + r)) } else { dk * LN2_HI - ((hfsq - (s * (hfsq + r) + dk * LN2_LO)) - f) }
    } else if k == 0 {
        f - s * (f - r)
    } else {
        dk * LN2_HI - ((s * (f - r) - dk * LN2_LO) - f)
    }
}
