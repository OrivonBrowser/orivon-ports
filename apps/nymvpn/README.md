# NymVPN

## About this app

**NymVPN as a tunnel in Orivon.** The traffic a person sends through it goes over two Nym gateways,
one where it enters and one where it leaves, each a WireGuard tunnel in user space. No program is
installed and nothing needs root. A plan is bought on Nym's own page, inside the settings page.

| | |
|---|---|
| Built on | [Nym](https://github.com/nymtech/nym) (`smoldvpn`, `nym-lp`, the ecash libraries), commit `ee8d1e0207ee` |
| Version | 0.2.0 |
| Licence | GPL-3.0-only, the whole app ([`LICENSE`](LICENSE)), not this repository's licence: why is in [`UPSTREAM.md`](UPSTREAM.md) |
| Recipe | [`recipe.json`](recipe.json), [`orivon.json`](orivon.json), [`PROTOCOL.md`](PROTOCOL.md) |
| Name | `nymvpn.orivonstack.eth` |
| In another browser | The site's page only: a tunnel needs Orivon |

Measured on one computer (Linux), with a real account:

| What | Run in Node | Run in headless Orivon |
|---|---|---|
| Sign in, tickets, registration, the two hops | Yes | Yes; signing in took 1.4 s |
| First connection | Yes | 22 s on a new device: tickets, registering, and measuring the gateways |
| Reconnect on a kept registration | 0.16 to 0.21 s, no ticket spent | Restart reconnects with no new sign-in, the tab loaded in 1.5 s |
| Speed through the tunnel | 8 to 11 MB/s with three downloads at once, 3 to 7 for one (14 to 16 MB/s without it) | 4.0 MB/s before this version (14.9 MB/s without it) |
| Paying gateways again on the way | 2.4 GB in one tunnel, no cut; memory stays at 22 MB | Not run |
| 25 dials a second to addresses that never answer, beside it | A 50 MB file and 100 small ones all arrive | Not run |
| Sign out removes the device | Yes | Yes |

The pages, the door, the tunnel opener and the settings page are also tested against a stand-in for the program (`test/`).
Not run: Windows, macOS, a network that blocks UDP, a sleep and wake. The referral code is `orivon` (`referral.json`).

## Paying

With no account, or none with a plan, the settings page is Nym's own payment page: `nym.com/checkout-v2/purchase`, shown inside it
in a `<webview>` (Orivon's `web.embed`), with every way to pay Nym takes and Nym's prices and tax. It opens on the plan of
[`plan.json`](plan.json); the page's own Pricing button leads to the others.

The account is connected in both directions, by the place where nym.com keeps a tab's sign-in (`sessionStorage`):

- **An account in use here** is put there before the payment page loads, so the page opens signed in to it.
- **An account the page makes when the person pays**, or signs in to, is read from there within a second or two, before any money
  moves, and NymVPN signs in to it. Its 24 words are then kept with the account, and shown to be saved once the plan is on.

An account in use here is never replaced by another one of the page's, which NymVPN signs in to once the first is signed out. The plan is noticed by reading the account every 30 s, every
10 s once Nym says a payment is on its way.

A way to pay that needs a window of its own (Google Pay may) works only in a tab: the page says so and links one. An account made in a
tab is signed in to with its 24 words, under **I have an account**.

`node test/plan.live.mjs` reads nym.com's pricing page once and says whether the plan of `plan.json` is still there. The place of the
sign-in is nym.com's own and may change: the page then still takes payments, and the person signs in with the 24 words Nym shows.

The program can also turn a code for free time into a plan (`redeem` in [`PROTOCOL.md`](PROTOCOL.md)); no page offers it.

## Who learns what

- The entry gateway learns your address, and not the sites you visit.
- The exit gateway learns the addresses of the sites, and not yours.
- Nym's account service learns your account, your address when it is asked (hourly while Orivon is open and you are signed in), and when tickets
  are made, and not where they are spent. Nym's gateway directory and status service are read from your address too.
- nym.com, and the company that handles the way to pay you choose (Stripe for cards), learn what they learn in any browser when you
  pay there. That page loads each time the settings page is opened with no plan.
- Cloudflare's resolver (1.1.1.1), or Quad9's (9.9.9.9) when that does not answer, learns the names of the sites, asked from
  the exit. An answer is kept for as long as its record says, 30 s to 10 minutes, and only in memory.
- Cloudflare's speed test (speed.cloudflare.com) sees the exit's address when new gateways are measured.

Known gaps:

- **One exit address for every site.** The browser's isolation tokens reach the program, which
  uses one tunnel for all of them.
- **No UDP through the tunnel.** Orivon's `provideTunnel` can carry datagrams; the program does not yet. A Swarm node that starts
  for the first time on the tunnel finds its peers only in an Orivon that asks their names over TCP.
- **An exit lets only some ports through**, those of Nym's exit policy: 443, 4001 and 1633 to 1636 among them, 4002 and most
  above 2,080 not. Four in five of the addresses of the Swarm network are on open ones.
- **Some registrations are cut when their first ticket is used up**, after some 400 MB, because the gateway credits what it is
  paid to another device. The program finds that out after 20 MB and registers again beside the tunnel, three times an hour at
  most; a single download longer than what is left on the old tunnel is still cut.
- **IPv4 only.**
- **Some sites refuse the addresses of VPNs**, or send their page and refuse its parts, so that it looks broken: Cloudflare does
  so for whatismyipaddress.com, in any browser. Nym's directory marks some gateways as residential; of four tried, the three
  that are data centres all the same were refused 15 times of 15, the one on a home line never.
- **It can only connect once Nym has given tickets.** Nym usually takes about 15 seconds and now and then hours; the program
  waits, asks again at growing pauses and goes on by itself. It replaces tickets three days before they end, so a device
  that has some outlasts such a time.
- **From a loopback or plain-http address the sign-in lasts until Orivon quits**, as an
  integration's storage does there.

The sections below are for people working on the app.

## Running it

It needs Rust from [rustup](https://rustup.rs) and `daemon/Cargo.lock`:

```bash
node src/cli.ts run nymvpn
```

The build takes the pinned Nym clone's committed files into `/tmp/orivon-nymvpn-build`, applies
`build/patches/nym.patch`, fetches `boringtun`, `tokio-smoltcp`, `smoltcp` and `hyper-util` from crates.io
against their checksums and applies their patches, builds `daemon/` for `wasm32-wasip2`,
transpiles it, bundles the pages and writes `THIRD_PARTY_LICENSES.txt`. The app is served at `http://127.0.0.1:8912`.

The unit tests are `npx vitest run apps/nymvpn/test/`.

[`test/live.mjs`](test/live.mjs) runs the real program from a command: it signs in with the
passphrase in a file, connects, compares the country seen directly and through the tunnel, times a
20 MB download and disconnects. Its variables are listed at the top of the file. The native program
is named by `NYMVPND_BIN`; the transpiled component by `NYMVPND_P2`, run with
`node --experimental-wasm-jspi`. `test/fake-program.mjs` stands in for `NYMVPND_BIN`.

## How it fits together

| Path | What it is |
|---|---|
| `daemon/` | `nymvpnd`, the program: account, tickets, registration, the two hops |
| `page/host.html`, `src/host.js` | The integration's hidden page: the tunnel's opener and the program on `orivon-shim`'s WASI host |
| `page/src/door.js` | The listener the program accepts on, in memory, with back pressure both ways |
| `page/src/program.js` | The control line, the program's HTTPS and state, streams, restarts (three a minute at most) |
| `page/src/http1.js` | HTTPS over `connectSecure` |
| `page/src/vault.js` | The state, sealed |
| `page/src/clock.js` | The program's wall clock, read from the computer at each call |
| `build/licences.mjs` | The licence texts of what is compiled in |
| `page/gui.html`, `src/gui.js` | The settings page, which talks to the hidden page over a `BroadcastChannel` |
| `page/src/paying.js`, `checkout.js`, `pay.js`, `words.js` | On it: the payment screen and the wait for the plan, Nym's page in its `<webview>`, its addresses, the 24 words |
| `page/index.html` | The site's own page, with the link to Nym's pricing |

**Why the program's HTTPS goes over sockets.** An integration's hidden page serves its own bundle
and nothing else: its `fetch` reaches no host, granted or not. The program's requests go out over
`orivonIntegration.net.connectSecure`, which checks the certificate and holds the call to the hosts
of the grant; the page holds them to the same five hosts, redirects included.

**How the state is kept.** The program's state holds the passphrase, the device key and the ticket
books. It is sealed with AES-GCM under a random key, that key is sealed by
`orivonIntegration.secrets`, and both sit in IndexedDB. Without `secrets` it stays in memory and the
settings page says NymVPN will ask again.

## What it is granted, and why

The site itself asks for nothing. The tunnel's declaration asks for:

| Grant | Why |
|---|---|
| `net.tcp.connect` `*:1024-65535` | Registration is a TCP connection to a gateway whose address comes from Nym's directory, so no host can be named. The port is 41264 unless the gateway's operator set another, which the directory says. Privileged ports stay out |
| `net.udp.bind.network` `49152-65535` | WireGuard sends and receives on one socket of its own; a socket bound to loopback reaches no gateway |
| `net.udp.send` `*:*` | A gateway's WireGuard address and port are told at registration. The manifest reader takes a wildcard host for UDP only with a wildcard port |
| `net.https.connect` six hosts on 443 | Nym's account API, its two fronts, the gateway directory and Nym's status service, which says which gateways its probe saw work. Named, so no other host can be asked. `nym.com` is not asked by the program: the grant lets the settings page's payment links open it in a tab |
| `web.embed` `*` | Nym's payment page. A bank's check of a card opens a frame at the bank's own address, which cannot be named ahead, so any public site may be shown; the page itself only ever opens nym.com |
| `secrets` | Seals the key of the state |

A wildcard host reaches public addresses only, never this computer or a private network.

## The referral code

`referral.json` holds Orivon's code. Every address of nym.com on either page carries it, and each page says beside it who earns and
that the price is the same. There is no switch for it.
