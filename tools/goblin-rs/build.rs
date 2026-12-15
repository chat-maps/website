// Node's own zlib (zlib/ORIGIN): goblin-rs's gzip is byte for byte Node's gzipSync.
fn main() {
    let files = ["deflate.c", "trees.c", "adler32.c", "crc32.c", "zutil.c", "cpu_features.c"];
    let mut b = cc::Build::new();
    b.include("zlib").define("Z_PREFIX", None).warnings(false).opt_level(2);
    for f in files {
        b.file(format!("zlib/{f}"));
        println!("cargo:rerun-if-changed=zlib/{f}");
    }
    b.compile("nodezlib");
}
