# How the page and `nymvpnd` talk

`nymvpnd` is a WASI 0.2 command (Rust, `wasm32-wasip2`, one thread). It has no files, no TLS and no way to resolve names: the page
that runs it does its HTTPS and keeps its state. It opens its own sockets only to Nym's gateways (TCP for registration, UDP for
WireGuard).

## The door

The program listens on `127.0.0.1:1`. In Orivon that listener is an object in the page's memory, so no port of the computer is
opened. A native build listens on the address in `NYMVPND_LISTEN` (port 0 allowed) and prints `listening <address>`: a test then
speaks the same protocol over real TCP.

Each connection starts with one line of JSON (UTF-8, ended by `\n`, 4 KiB at most) that says what it is.

| First line | Then |
|---|---|
| `{"kind":"control"}` | JSON lines both ways (below). One at a time: a second one ends the first. When it ends the program exits |
| `{"kind":"stream","host":"example.com","port":443,"isolation":"..."}` | The program answers one line, `{"ok":true}` or `{"ok":false,"code":"...","words":"..."}`. After `ok` the connection carries the raw bytes of that TCP stream both ways, half-close included |

At most 1,024 streams are open at once; the next is refused with `failed`. A stream to an address that is not on the public
internet is refused with `failed`. Once the client has ended its side, the stream ends 60 s after the last byte from the
server.

`code` of a refused stream: `notFound` (the name does not exist), `reset` (the destination refused), `timeout`, `signed-out`,
`no-subscription`, `failed` (anything else; `words` says what, for the person). A stream asked for while signed in and not connected
starts a connection and waits for it, 60 s at most.

## Control lines

Both sides ask and answer. A question has `ask` (its name) and `id` (a number the asker picks); the answer repeats `id` with `ok` true
and its fields, or `ok` false with `code` and `words`. An event has `event` and no answer. Unknown fields are ignored.

### The page asks

| `ask` | Fields | Answer |
|---|---|---|
| `init` | `state`: the text of the last `save`, or null | `signedIn`. First question on every start; nothing touches the network before it |
| `login` | `passphrase`; `made`: true when the account was just made for the person, on nym.com's payment page | Checks the words, signs in, registers this device when needed. Codes: `bad-passphrase`, `unknown-account`, `inactive-account`, `device-limit`, `offline`, `failed`. An account with no subscription still signs in (`status` says so) |
| `redeem` | `code` | Turns a code for free time into a plan. Signed in: on that account. Signed out: on a new account the program makes, which it then signs in to; `made` is true in that answer. The new account's words are kept before the code is sent, so when the answer is lost (`offline`) the same question asked again finds the account and spends no second code. Codes: `bad-code` (Nym refused it: mistyped, used up or over), `offline`, `device-limit`, `failed` |
| `words` | | `words`: the words of the account in use. Null when nobody is signed in, and for an account signed in to before the program kept them, until its words are given again |
| `logout` | | `removed`: true once this device is off the account, false when it stays listed there (Nym did not answer within 10 s, or refused), so the person removes it on Nym's site. Either way everything is forgotten and an empty state saved. The phase is `signing-out` while it runs |
| `refresh` | | Reads the account again. When Nym says the account is unknown or closed the program signs out, and `status` carries the code in `problem` |
| `countries` | | `countries`: `[{ "code": "CH", "entry": 12, "exit": 9 }]`, usable gateways of each |
| `connect` | `entry`, `exit`: a country code or null for any; `fresh`: true for other gateways than those in use | When both hops are up. Connecting again with other countries moves the tunnel; streams of the old one end |
| `disconnect` | | |

### The program asks

| `ask` | Fields | Answer |
|---|---|---|
| `http` | `method`, `url`, `headers` (an object), `body` (text or null), `timeoutMs` | `status`, `headers` (`date`, `retry-after`, `content-type` when present), `body` (text). `ok` false with code `offline` when no answer came |
| `save` | `state`: text, to keep sealed | When it is kept. The program waits for it before it spends a ticket or relies on a request it could not repeat |

### Events

`{"event":"log","level":"info","text":"..."}`: never holds the passphrase, a code, a key, a ticket, a token, or the host of a stream.

`{"event":"status", ...}`, sent on every change and after `init`:

```json
{
  "event": "status",
  "phase": "signed-out | signing-out | checking | no-subscription | getting-tickets | registering | connecting | measuring | connected | idle | failed",
  "waitingSince": 1798034862,
  "account": { "id": "n1...", "made": false },
  "subscription": { "active": true, "until": "2027-01-22T00:00:00Z", "kind": "freepass" },
  "usage": { "usedGB": 1, "limitGB": 2000, "resetsOn": "..." },
  "tickets": { "entry": 48, "exit": 48 },
  "entry": { "country": "CH", "id": "<gateway identity>", "address": "..." },
  "exit": { "country": "DE", "id": "...", "address": "..." },
  "traffic": { "down": 0, "up": 0 },
  "problem": { "code": "...", "words": "..." }
}
```

Members that do not apply are null. `idle` is signed in, paid and not connected.

`account.made`: this account was made for the person, from a code or while they paid, so they may still have to save its words. An
account's words leave the program only as the answer to `words`, and are forgotten with the account.

`measuring`: new gateways carried their first bytes and are measured, 5 s at most, before anything of the person's runs through
them. A pair that carries under 150 kB/s, while this computer's own line is at least four times as fast, is left for another;
after three pairs the fastest is used. A kept registration is not measured.

`waitingSince` (Unix seconds) stands in the phase `getting-tickets` once Nym has taken the request and not sent the tickets. That
phase has no time limit: Nym gives tickets in about 15 seconds on a good day and in hours on a bad one. The program looks again
every few seconds at first and every minute later, asks for new ones at growing pauses (a request can be lost at Nym), and goes
on with the connection as soon as it can pay. `disconnect` ends the wait. A stream that is asked for while Nym has owed the
tickets for longer than a minute is refused at once with `failed`.

`problem.code` is one of the codes above or `blocked`: two entry gateways in a row did not answer, so this network seems to stop WireGuard (UDP). The words say
what the person can do. The program makes no more registrations then, since each one spends tickets, and tries again only what it has already paid for.
