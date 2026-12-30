# Upstream: Nym

| | |
|---|---|
| Source | `https://github.com/nymtech/nym` |
| Pinned commit | `ee8d1e0207ee09e1206612e275d01d389f4828bc` (branch `vpn/release/2026.24-kyoto`) |
| Licence | Apache-2.0, but for the files below |

The program is written in this repository on Nym's platform libraries (`upstream.library` in
[`recipe.json`](recipe.json)). NymVPN's own
client, `nym-vpn-client`, is a program of its own: none of its code is here, built or linked.

## Licence of this app: GPL-3.0-only

Some files of Nym's crates carry the header `SPDX-License-Identifier: GPL-3.0-only` although the crate's `Cargo.toml` says
Apache-2.0. They are compiled into the program, so the program as a whole is under the GNU General Public License, version 3,
and the pages and the build that go with it are too: [`LICENSE`](LICENSE) covers every file of `apps/nymvpn` that names no
other licence. The licences of everything else in it can be combined under that one. What the licence asks of who hands the app on:

- its text, which the build puts in the served tree as `LICENSE.txt`, beside `THIRD_PARTY_LICENSES.txt`;
- the complete source: this folder, with the pinned commit, the patches in `build/patches/` and the crates `daemon/Cargo.lock`
  names. The served pages say where it is.

A browser that opens the app runs it as a separate program: it talks to it through the integration's interface, links none of
it, and keeps its own licence.

| Crate | Files under `src/` |
|---|---|
| `nym-api-requests` | `models/directory.rs`, `models/geolocation.rs`, `models/node_families.rs`, `models/performance.rs`, `models/described/v3.rs` |
| `nym-authenticator-requests` | `client_message.rs` |
| `nym-bandwidth-controller` | `ticketbooks.rs` |
| `nym-common` | `flood.rs`, `lib.rs`, `error.rs` |
| `nym-directory-types` | `error.rs` |
| `nym-node-families-contract-common` | `types.rs`, `msg.rs`, `constants.rs`, `error.rs` |
| `nym-node-requests` | `api/v2/mod.rs`, `api/v2/node/mod.rs`, `api/v2/node/models.rs` |
| `nym-noise-keys` | `lib.rs` |
| `nym-validator-client` | `nyxd/cosmwasm_client/module_traits/feegrant/mod.rs`, `nyxd/cosmwasm_client/module_traits/feegrant/query.rs` |

## Components

| Component | Licence | How it is used |
|---|---|---|
| Nym's crates (`smoldvpn`, `nym-lp`, its gateway client, the ecash and credential crates) | Apache-2.0 by their `Cargo.toml`, GPL-3.0-only in the files above | Linked into the program, with `build/patches/nym.patch` |
| `boringtun` 0.7.1 | BSD-3-Clause | WireGuard; patched for a WASI clock |
| `tokio-smoltcp` 0.6.0 | MIT OR Apache-2.0 | The user-space TCP stack for tokio; patched to use `smoltcp` 0.14, Cubic congestion control, keep-alive, a time-out and buffers that may grow |
| `smoltcp` 0.14.0 | 0BSD | The TCP stack itself; patched to send again only what was lost (RFC 6582, and the ranges the other end says it holds), and to wait 250 ms, not 1 s, before it repeats the last segment. Without this an upload sent up to ten times its size Also patched: a stream's buffers start small and double while it is fast enough to need it (a fixed window either caps a download or costs half a megabyte for each idle connection), and a socket with nothing to do is passed over (asking each of hundreds of silent ones for every packet took a whole core) |
| `hyper-util` 0.1.22 | MIT | Patched to count WASI as a system with sockets |
| `orivon-shim` | MIT | The WASI 0.2 host the page runs the program on |
| Rust's standard library and wasi-libc | MIT OR Apache-2.0; Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | Linked in by the toolchain |

The served tree carries `THIRD_PARTY_LICENSES.txt`: the licence files of each crate and package in it, and the standard text
for one that ships none. `build/licences.mjs` writes it from the crates' own files and stops the build for a licence it does
not know.

## Crates compiled into the program

What `cargo tree -p nymvpnd --target wasm32-wasip2 -e normal,no-proc-macro` names for `daemon/Cargo.lock`, with the licence
each declares. 469 crates; the program's own three are under this repository's licence.

### MIT OR Apache-2.0 (150)

aead 0.5.2, aead 0.6.1, aes 0.9.4, aes-gcm-siv 0.12.1, anyhow 1.0.105, arrayvec 0.7.9, async-compression 0.4.54,
base64 0.22.1, base64 0.23.1, bitflags 2.13.2, blake2 0.10.6, blake2 0.11.0, block-buffer 0.10.4, block-buffer 0.12.3,
block-buffer 0.9.0, bnum 0.11.0, cfg-if 1.0.5, chacha20 0.10.2, cipher 0.4.4, cipher 0.5.3, compression-codecs 0.4.49,
compression-core 0.4.34, cpubits 0.1.1, crc32fast 1.5.6, critical-section 1.2.0, crypto-common 0.1.7,
crypto-common 0.2.2, ctr 0.10.1, deranged 0.5.9, digest 0.10.7, digest 0.11.3, digest 0.9.0, dirs 6.0.0,
dirs-sys 0.5.0, dyn-clone 1.0.20, ed25519-consensus 2.1.0, either 1.19.0, eyre 0.6.14, flate2 1.1.11,
form_urlencoded 1.2.3, futures 0.3.34, futures-channel 0.3.34, futures-core 0.3.34, futures-executor 0.3.34,
futures-io 0.3.34, futures-sink 0.3.34, futures-task 0.3.34, futures-util 0.3.34, getrandom 0.2.17, getrandom 0.4.4,
hash32 0.3.1, hashbrown 0.12.3, hashbrown 0.14.5, hashbrown 0.17.2, heapless 0.9.4, hex 0.4.3, hickory-proto 0.26.4,
hkdf 0.12.4, hkdf 0.13.0, hmac 0.12.1, hmac 0.13.0, http 1.6.0, httparse 1.10.1, httpdate 1.0.4, humantime 2.4.0,
humantime-serde 1.1.1, hybrid-array 0.4.16, idna 1.1.0, indenter 0.3.4, inout 0.1.4, inout 0.2.6, inventory 0.3.27,
ipnet 2.12.3, itertools 0.14.0, itoa 1.0.19, js-sys 0.3.107, lazy_static 1.5.1, libc 0.2.192, lock_api 0.4.14,
log 0.4.35, mime 0.3.18, num-conv 0.2.2, num-traits 0.2.19, once_cell 1.21.4, opaque-debug 0.3.1, parking_lot 0.12.5,
parking_lot_core 0.9.12, percent-encoding 2.3.2, pest 2.9.7, pest_stack_guard 1.0.1, powerfmt 0.2.1, ppv-lite86 0.2.21,
rand 0.10.5, rand 0.8.8, rand_chacha 0.10.0, rand_chacha 0.3.1, rand_core 0.10.1, rand_core 0.6.4, rand_distr 0.6.0,
regex 1.13.2, regex-automata 0.4.19, regex-syntax 0.8.12, reqwest 0.13.5, ripemd 0.1.3, rsa 0.10.0,
rustls-pki-types 1.16.0, rustls-platform-verifier 0.7.1, scopeguard 1.2.0, semver 1.0.28, serde 1.0.230,
serde_bytes 0.11.19, serde_core 1.0.230, serde_json 1.0.157, serde_path_to_error 0.1.20, serde_spanned 0.6.9,
serde_with 3.25.0, serde_yaml 0.9.34+deprecated, serde-json-wasm 1.0.1, sha2 0.10.9, sha2 0.11.3, sha2 0.9.9,
sha3 0.10.9, shake 0.1.0, si-scale 0.3.2, siphasher 1.0.5, smallvec 1.16.7, socket2 0.6.7, sponge-cursor 0.1.0,
stable_deref_trait 1.2.1, static_assertions 1.1.0, thiserror 1.0.69, thiserror 2.0.21, thread_local 1.1.10,
time 0.3.55, time-core 0.1.9, tokio-rustls 0.26.6, tokio-smoltcp 0.6.0, toml 0.8.23, toml_datetime 0.6.11,
toml_edit 0.22.27, toml_write 0.1.2, typenum 1.20.1, ucd-trie 0.1.8, universal-hash 0.5.1, universal-hash 0.6.1,
url 2.5.9, utoipa 5.5.0, wasm-bindgen 0.2.130, wasm-bindgen-futures 0.4.80, wasm-bindgen-shared 0.2.130

### Apache-2.0 (109)

cosmos-sdk-proto 0.27.0, cosmrs 0.22.0, cosmwasm-core 2.3.7, cosmwasm-schema 2.2.2, cosmwasm-std 2.2.2,
cw-controllers 2.0.0, cw-storage-plus 2.0.0, cw-utils 2.0.0, cw2 2.0.0, cw20 2.0.0, cw3 2.0.0, cw4 2.0.0,
flex-error 0.4.4, libcrux-aes 0.0.10, libcrux-chacha20poly1305 0.0.10, libcrux-curve25519 0.0.9, libcrux-ecdh 0.0.9,
libcrux-ed25519 0.0.10, libcrux-hacl-rs 0.0.6, libcrux-hkdf 0.0.9, libcrux-hmac 0.0.9, libcrux-intrinsics 0.0.9,
libcrux-kem 0.0.10, libcrux-ml-dsa 0.0.11, libcrux-ml-kem 0.0.11, libcrux-p256 0.0.9, libcrux-platform 0.0.4,
libcrux-poly1305 0.0.7, libcrux-psq 0.0.11, libcrux-secrets 0.0.7, libcrux-sha2 0.0.9, libcrux-sha3 0.0.11,
libcrux-traits 0.0.9, lioness-rs 0.2.0, nym-api-requests 3.0.1, nym-authenticator-requests 3.0.1,
nym-bandwidth-controller 3.0.1, nym-bin-common 3.0.1, nym-coconut-dkg-common 3.0.1, nym-common 3.0.1,
nym-compact-ecash 3.0.1, nym-config 3.0.1, nym-config-score 3.0.1, nym-contract-attestation 3.0.1,
nym-contracts-common 3.0.1, nym-credential-storage 3.0.1, nym-credentials 3.0.1, nym-credentials-interface 3.0.1,
nym-crypto 3.0.1, nym-directory-contract-common 3.0.1, nym-directory-types 3.0.1, nym-ecash-contract-common 3.0.1,
nym-ecash-signer-check-types 3.0.1, nym-ecash-time 3.0.1, nym-exit-policy 3.0.1, nym-geolocation-contract-common 3.0.1,
nym-group-contract-common 3.0.1, nym-http-api-client 3.0.1, nym-http-api-common 3.0.1, nym-ip-packet-requests 3.0.1,
nym-kkt 3.0.1, nym-kkt-ciphersuite 3.0.1, nym-kkt-context 3.0.1, nym-lp 3.0.1, nym-lp-data 3.0.1,
nym-lp-gateway-client 3.0.1, nym-lthash 3.0.1, nym-metrics 3.0.1, nym-mixnet-contract-common 3.0.1,
nym-multisig-contract-common 3.0.1, nym-network-defaults 3.0.1, nym-network-monitors-contract-common 3.0.1,
nym-node-families-contract-common 3.0.1, nym-node-requests 3.0.1, nym-noise-keys 3.0.1, nym-pemstore 3.0.1,
nym-performance-contract-common 3.0.1, nym-registration-common 3.0.1, nym-serde-helpers 3.0.1,
nym-service-provider-requests-common 3.0.1, nym-smol-core 3.0.1, nym-smoldvpn 3.0.1, nym-sphinx 3.0.1,
nym-sphinx-acknowledgements 3.0.1, nym-sphinx-addressing 3.0.1, nym-sphinx-anonymous-replies 3.0.1,
nym-sphinx-chunking 3.0.1, nym-sphinx-cover 3.0.1, nym-sphinx-forwarding 3.0.1, nym-sphinx-params 3.0.1,
nym-sphinx-routing 3.0.1, nym-sphinx-types 3.0.1, nym-task 3.0.1, nym-ticketbooks-merkle 3.0.1, nym-topology 3.0.1,
nym-upgrade-mode-check 3.0.1, nym-validator-client 3.0.1, nym-vesting-contract-common 3.0.1,
nym-wireguard-private-metadata-client 3.0.1, nym-wireguard-private-metadata-shared 3.0.1, nym-wireguard-types 3.0.1,
prometheus 0.14.0, prost 0.13.5, sphinx-packet 0.8.0, sync_wrapper 1.0.3, tendermint 0.40.4, tendermint-config 0.40.4,
tendermint-proto 0.40.4, tendermint-rpc 0.40.4

### Apache-2.0 OR MIT (63)

aes-gcm 0.11.1, atomic-waker 1.1.2, base16ct 0.2.0, base16ct 1.0.0, base64ct 1.8.3, bip32 0.5.3, celes 2.8.2,
chacha20 0.9.1, chacha20poly1305 0.10.1, cmov 0.5.4, const-oid 0.10.3, const-oid 0.9.6, crypto-bigint 0.5.5,
crypto-bigint 0.7.12, crypto-primes 0.7.2, ctutils 0.4.9, der 0.7.10, der 0.8.3, ecdsa 0.16.9, ecdsa 0.17.1,
ed25519 2.2.3, ed25519 3.0.0, elliptic-curve 0.13.8, elliptic-curve 0.14.3, equivalent 1.0.3, fastrand 2.5.0,
ghash 0.6.0, idna_adapter 1.2.2, indexmap 1.9.3, indexmap 2.15.0, k256 0.13.4, keccak 0.1.6, keccak 0.2.4,
ml-dsa 0.1.3, module-lattice 0.2.7, p256 0.13.2, p384 0.13.1, pem-rfc7468 0.7.0, pem-rfc7468 1.0.0, pin-project 1.2.0,
pin-project-lite 0.2.19, pkcs1 0.8.0, pkcs8 0.10.2, pkcs8 0.11.0, poly1305 0.8.0, polyval 0.7.3,
portable-atomic 1.15.0, primeorder 0.13.6, rfc6979 0.4.0, sec1 0.7.3, sec1 0.8.1, serdect 0.3.0, serdect 0.4.3,
signature 2.2.0, signature 3.0.0, spki 0.7.3, spki 0.8.1, subtle-encoding 0.5.1, tls_codec 0.5.0, utf_types 1.0.0,
utf8_iter 1.1.0, uuid 1.30.0, zeroize 1.9.2

### MIT (59)

aes-keywrap 0.9.2, axum 0.8.9, axum-core 0.5.6, bech32 0.11.1, bincode 1.3.3, binstring 0.1.9, blake2b_simd 1.0.5,
bytes 1.12.2, classic-mceliece-rust 3.1.0, const-str 0.5.7, ct-codecs 1.1.8, dashmap 5.5.3, data-encoding 2.11.1,
derive_more 1.0.0, dotenvy 0.15.7, ed25519-compact 2.6.1, generic-array 0.14.7, h2 0.4.21, handlebars 3.5.5,
http-body 1.1.0, http-body-util 0.1.5, hyper 1.13.1, hyper-util 0.1.22, ip_network_table-deps-treebitmap 0.5.0,
libm 0.2.16, matchers 0.2.0, mio 1.2.6, nu-ansi-term 0.50.3, peg 0.8.6, peg-runtime 0.8.6, pem 0.8.3, phf 0.13.1,
phf_shared 0.13.1, protobuf 3.7.2, protobuf-support 3.7.2, rmp 0.8.15, rmp-serde 1.3.1, schemars 0.8.22,
sharded-slab 0.1.7, simd-adler32 0.3.10, slab 0.4.12, strum 0.28.0, tokio 1.55.0, tokio-util 0.7.20, tower 0.5.3,
tower-http 0.6.11, tower-layer 0.3.3, tower-service 0.3.3, tracing 0.1.45, tracing-core 0.1.37, tracing-log 0.2.0,
tracing-subscriber 0.3.24, tracing-test 0.2.6, try-lock 0.2.5, unsafe-libyaml 0.2.11, want 0.3.2, wasmtimer 0.4.6,
winnow 0.7.15, zmij 1.0.23

### Unicode-3.0 (15)

icu_collections 2.4.0, icu_locale_core 2.4.0, icu_normalizer 2.4.0, icu_normalizer_data 2.4.0, icu_properties 2.4.0,
icu_properties_data 2.4.0, icu_provider 2.4.0, litemap 0.8.3, potential_utf 0.1.6, tinystr 0.8.5, writeable 0.6.4,
yoke 0.8.4, zerofrom 0.1.8, zerotrie 0.2.5, zerovec 0.11.9

### BSD-3-Clause (13)

alloc-no-stdlib 3.0.0, alloc-stdlib 0.3.0, boringtun 0.7.1, curve25519-dalek 4.1.3, curve25519-dalek 5.1.0,
curve25519-dalek-ng 4.1.1, ed25519-dalek 3.0.0, subtle 2.6.1, subtle-ng 2.5.0, x25519-dalek 2.0.1, x25519-dalek 3.0.0,
zstd 0.14.6, zstd-safe 8.5.0

### MIT/Apache-2.0 (12)

base64 0.13.1, bitflags 1.3.2, bs58 0.5.1, ff 0.13.1, ff 0.14.0, group 0.13.0, group 0.14.0,
nym-bls12_381-fork 0.9.0-forked, pairing 0.24.2, quick-error 2.0.1, serde_plain 1.0.2, serde_urlencoded 0.7.1

### ISC (7)

hmac-sha1-compact 1.1.10, hmac-sha256 1.1.17, hmac-sha512 1.1.15, jwt-simple 0.12.17, rustls-webpki 0.103.17,
superboring 0.1.19, untrusted 0.9.0

### BSD-2-Clause (4)

arrayref 0.3.9, coarsetime 0.1.39, ip_network 0.4.1, ip_network_table 0.2.0

### CC0-1.0 (4)

bip39 2.2.2, bip39 3.0.0, bitcoin_hashes 0.14.101, hex-conservative 0.2.3

### (MIT OR Apache-2.0) AND Unicode-3.0 (2)

unicode-ident 1.0.27, unicode-normalization 0.1.26

### 0BSD (2)

managed 0.8.0, smoltcp 0.14.0

### Apache-2.0 OR ISC OR MIT (2)

hyper-rustls 0.27.11, rustls 0.23.49

### Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT (2)

wasi 0.11.1+wasi-snapshot-preview1, wasix 0.13.2

### MPL-2.0 (2)

colored 2.2.0, option-ext 0.2.0

### Unlicense OR MIT (2)

byteorder 1.5.1, memchr 2.8.4

### Unlicense/MIT (2)

same-file 1.0.6, walkdir 2.5.1

### (Apache-2.0 OR MIT) AND BSD-3-Clause (1)

encoding_rs 0.8.44

### 0BSD OR MIT OR Apache-2.0 (1)

adler2 2.0.1

### Apache-2.0 / MIT (1)

fnv 1.0.7

### Apache-2.0 AND ISC (1)

ring 0.17.14

### Apache-2.0 OR BSL-1.0 (1)

ryu 1.0.23

### Apache-2.0/MIT (1)

rs_merkle 1.5.0

### BSD-2-Clause OR Apache-2.0 OR MIT (1)

zerocopy 0.8.66

### BSD-3-Clause AND BSD-2-Clause (1)

zstd-sys 2.2.1+zstd.1.6.0

### BSD-3-Clause AND MIT (1)

brotli 9.1.6

### BSD-3-Clause OR MIT OR Apache-2.0 (1)

num_enum 0.7.6

### BSD-3-Clause/MIT (1)

brotli-decompressor 6.4.2

### CC0-1.0 OR Apache-2.0 OR Apache-2.0 WITH LLVM-exception (1)

blake3 1.8.3

### CC0-1.0 OR MIT-0 OR Apache-2.0 (1)

constant_time_eq 0.4.2

### CDLA-Permissive-2.0 (1)

webpki-root-certs 1.0.12

### ISC AND (Apache-2.0 OR ISC) (1)

aws-lc-rs 1.20.0

### ISC AND (Apache-2.0 OR ISC) AND Apache-2.0 AND MIT AND BSD-3-Clause AND (Apache-2.0 OR ISC OR MIT) AND (Apache-2.0 OR ISC OR MIT-0) (1)

aws-lc-sys 0.48.0

### MIT AND BSD-3-Clause (1)

matchit 0.8.4

### MIT OR Zlib OR Apache-2.0 (1)

miniz_oxide 0.9.1

### Zlib OR Apache-2.0 OR MIT (1)

tinyvec 1.13.3

## What crosses into this repository

The patches in `build/patches/`, which are changes to the files of the projects above and stay under
their licences; their context lines quote those files. Nothing else of theirs: the sources are fetched at build time into
`/tmp/orivon-nymvpn-build`.

The rest of the app is this repository's own: `PROTOCOL.md` (how the page and the program talk), `referral.json` (the
referral code), `plan.json` (the plan the payment page opens on), `daemon/.gitignore`, the files under `test/`, and the two JSON files under `daemon/link/tests/data/`, captured
answers of Nym's public gateway directory and status service, kept for the tests that read them.

## What to re-check when the pin moves

- `build/patches/nym.patch` applies whole, and `daemon/Cargo.toml`'s paths still name the crates.
- The checksums in `build/crates.mjs` when a patched crate's version moves.
- `PROTOCOL.md` and the hosts the program asks, against the grant in `orivon.json`.
