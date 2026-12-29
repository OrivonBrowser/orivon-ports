fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("p2") {
        // src/wasi_udp.rs says why.
        println!("cargo:rustc-link-arg-bins=--wrap=udp_list_incoming_datagram_free");
    }
}
