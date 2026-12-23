//! A short, fixed benchmark of the machine, for a build's record (tools/goblin/pipeline.sh
//! runs it before the build and baseline.sh after it): the same work on every run, so two
//! builds' times tell whether the machine was slower, not the code.
//!   goblin-rs bench
//! Four parts, like the build's own work: trig (the Mercator round trip), a sort, zstd, and
//! reads at random over 1 GB (main memory's speed: what busy neighbours share). Each on one
//! core, then on every core at once (each core its own copy of the work; the memory one
//! all over one array). Its time, best of 3 tries, each a fraction of a second.
//!
//! Never change the work: a change makes the times not comparable with builds before it.
//! If it must change, change BENCH's version, which the output names.
use std::time::Instant;

const BENCH: u32 = 1;
const TRIG: usize = 4_000_000;
const SORT: usize = 10_000_000;
const ZSTD: usize = 32 << 20;
const MEMORY: usize = 1 << 27; // (u64s: 1 GB)
const READS: usize = 20_000_000;

/// xorshift64*: the same numbers on every machine.
fn rng(seed: u64) -> impl FnMut() -> u64 {
    let mut s = seed | 1;
    move || {
        s ^= s >> 12;
        s ^= s << 25;
        s ^= s >> 27;
        s.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
}

fn trig(seed: u64) -> u64 {
    let mut r = rng(seed);
    let mut sum = 0f64;
    for _ in 0..TRIG {
        let lat = (r() % 170_000_000) as f64 / 1e6 - 85.0;
        sum += crate::mercator::lat_from_y(crate::mercator::y_from_lat(lat));
    }
    sum.to_bits()
}

fn sort(seed: u64) -> u64 {
    let mut r = rng(seed);
    let mut v: Vec<u64> = (0..SORT).map(|_| r()).collect();
    v.sort_unstable();
    v[SORT / 2]
}

/// Text like a tile's: words from a small vocabulary, numbers, tabs and newlines.
fn text(seed: u64) -> Vec<u8> {
    const WORDS: [&str; 16] = ["street", "avenue", "park", "school", "amenity", "cafe", "highway", "residential", "name", "building", "yes", "road", "north", "east", "church", "station"];
    let mut r = rng(seed);
    let mut t = Vec::with_capacity(ZSTD + 64);
    while t.len() < ZSTD {
        let n = r();
        t.extend_from_slice(WORDS[(n % 16) as usize].as_bytes());
        t.push(b'\t');
        t.extend_from_slice(((n >> 8) % 100_000).to_string().as_bytes());
        t.push(if n >> 40 & 7 == 0 { b'\n' } else { b' ' });
    }
    t.truncate(ZSTD);
    t
}
fn zstd(t: &[u8]) -> u64 {
    let z = zstd::bulk::compress(t, 3).unwrap();
    let back = zstd::bulk::decompress(&z, t.len()).unwrap();
    (z.len() + back.len()) as u64
}

fn memory(a: &[u64], seed: u64) -> u64 {
    let mut r = rng(seed);
    let mut sum = 0u64;
    for _ in 0..READS {
        sum = sum.wrapping_add(a[(r() as usize) & (MEMORY - 1)]);
    }
    sum
}

/// Best of 3: on one core, or on `cores` at once (its slowest).
fn time(cores: usize, f: &(dyn Fn(u64) -> u64 + Sync)) -> f64 {
    (0..3)
        .map(|k| {
            let t = Instant::now();
            std::thread::scope(|s| {
                let hs: Vec<_> = (0..cores).map(|c| s.spawn(move || std::hint::black_box(f(1 + k * 64 + c as u64)))).collect();
                for h in hs {
                    h.join().unwrap();
                }
            });
            t.elapsed().as_secs_f64()
        })
        .fold(f64::INFINITY, f64::min)
}

pub fn run() {
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    let t = text(7);
    let mut r = rng(11);
    let a: Vec<u64> = (0..MEMORY).map(|_| r()).collect();
    let parts: [(&str, &(dyn Fn(u64) -> u64 + Sync)); 4] = [("trig", &trig), ("sort", &sort), ("zstd", &|_| zstd(&t)), ("memory", &|s| memory(&a, s))];
    for (label, n) in [("one core", 1), ("every core", cores)] {
        let times: Vec<String> = parts.iter().map(|(name, f)| format!("{name} {:.3} s", time(n, *f))).collect();
        println!("bench {BENCH}, {label} ({n}): {}", times.join(", "));
    }
}
