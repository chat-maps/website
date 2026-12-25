// SPDX-License-Identifier: AGPL-3.0-only
//   sql-spike CUT PLACE-ID KEY VALUE [count | sql | rows]
// TIMES=1: where the time goes, on stderr. RAYON_NUM_THREADS=1: on one thread.
use std::os::unix::fs::FileExt;
use std::time::Instant;

struct Disk {
    cut: String,
    times: Option<Instant>,
}
impl sql_spike::Host for Disk {
    fn read(&self, file: &str, at: u64, n: Option<usize>) -> Vec<u8> {
        let path = format!("{}/{file}", self.cut);
        let Some(n) = n else { return std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}")) };
        let mut b = vec![0; n];
        std::fs::File::open(&path).and_then(|f| f.read_exact_at(&mut b, at)).unwrap_or_else(|e| panic!("{path}: {n} bytes at {at}: {e}"));
        b
    }
    fn lap(&self, what: &str) {
        if let Some(t) = self.times {
            eprintln!("{:7.2} ms  {what}", t.elapsed().as_secs_f64() * 1e3);
        }
    }
}

fn main() {
    let times = std::env::var("TIMES").is_ok().then(Instant::now);
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [cut, place, key, value, how @ ..] = &args[..] else { panic!("sql-spike CUT PLACE-ID KEY VALUE [count | sql | rows]") };
    let out = sql_spike::run(&Disk { cut: cut.clone(), times }, place, key, value, how.first().map_or("count", |h| h));
    println!("{}", out.trim_end());
}
