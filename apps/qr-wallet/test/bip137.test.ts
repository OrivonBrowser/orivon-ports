import { beforeEach, describe, expect, it } from 'vitest'
import { createQrAccount } from '../site/account/account.js'
import { bip137Digest, createBip137Handler, judgeBip137, prepareBip137 } from '../site/account/btc-bip137.js'
import { createOperate } from '../site/account/operate.js'
import { TEST_NETWORK, WIF, base64, bytesToHex, secp256k1 } from '../site/vendor/bitcoin.js'
import { BtcSignature, Buffer } from '../site/vendor/ur.js'
import { browserAvailable, browserModule, NEEDS_BROWSER } from './support/browser.ts'
import { type KeyAt, keyOf } from './support/psbt-builder.ts'
import { secp256k1 as curve } from './support/vendored.ts'
import { BITCOIN_ACCOUNTS } from './support/qr-bitcoin.ts'
import { type Kind, addressOf, frame, leafAccount, messageRequest, pairedAccount, recoveredKey, text, VectorKeystone } from './support/qr-message.ts'
import { ABANDON_SEED, SoftwareDevice, seedOf } from './support/software-device.ts'
import { SoftKeystone, type Switches } from './soft-keystone/index.ts'
import { signedMessageDigest } from './soft-keystone/message.ts'

// A Bitcoin message (BIP-137) signed on a software Keystone. The firmware writes the header of a compressed P2PKH signature for every
// address, and the Account writes the header of the address's own kind after recovering the key from the signature, so the tests hold the
// answer to Bitcoin Core's `signmessage`, to a recovery written apart from the host's, and to every way a device can be wrong.
//
// Bitcoin Core's vector: `test/functional/rpc_signmessagewithprivkey.py` (https://github.com/bitcoin/bitcoin) signs "This is just a test
// message" with the testnet WIF key below, expects the signature below, and verifies it for the P2PKH address below.

const CORE = {
  wif: 'cUeKHd5orzT3mz8P9pxyREHfsWtVfgsfDjiZZBcjUBAaGk1BTj7N',
  message: 'This is just a test message',
  address: 'mpLQjfK79b7CCV4VMJWEWAj5Mpx8Up5zxB',
  signature: 'INbVnW4e6PeRmsv2Qgu8NuopvrVjkcxob+sX8OcZG0SALhWybUjzMLPdAsXI46YZGb0KQTRii+wWIQzRpG/U+S0='
}
const device = new SoftwareDevice(ABANDON_SEED)
const other = new SoftwareDevice(seedOf('another party'))
const MESSAGE = 'Hello, Orivon'
const BASE: Record<Exclude<Kind, 'tr'>, number> = { pkh: 31, 'sh(wpkh)': 35, wpkh: 39 }
const KINDS = ['pkh', 'sh(wpkh)', 'wpkh'] as const

const core = (() => {
  const privateKey = WIF(TEST_NETWORK).decode(CORE.wif) as Uint8Array
  return { privateKey, publicKey: secp256k1.getPublicKey(privateKey, true) as Uint8Array, signature: base64.decode(CORE.signature) as Uint8Array }
})()
const coreAt = (kind: Exclude<Kind, 'tr'>): string => `m/${{ pkh: 44, 'sh(wpkh)': 49, wpkh: 84 }[kind]}'/1'/0'/0/0`

/** The Account over a seed's own keys and a software Keystone of that seed, with a record of what the host told its problem report. */
function rig (switches: Partial<Switches> = {}, keystone = new SoftKeystone(ABANDON_SEED), paths?: readonly string[]) {
  Object.assign(keystone.switches, switches)
  const notes: Array<[string, string]> = []
  const { store, account } = pairedAccount(device, paths)
  const operate = createOperate({ device: keystone, handlers: [createBip137Handler({ note: (reason, detail) => notes.push([reason, detail]) })] })
  const { protocol } = createQrAccount({ store, operate })
  const ask = async (path: string, payload: Uint8Array, over: Record<string, unknown> = {}): Promise<any> => await protocol.accountOperate({ depth: 0 }, account.id, messageRequest('btc-bip137', path, payload, over))
  const forKey = async (key: KeyAt, message: string | Uint8Array = MESSAGE, over: Record<string, unknown> = {}): Promise<any> => await ask(key.path, frame(addressOf(key.kind, key.publicKey), message), over)
  return { keystone, notes, account, ask, forKey, protocol }
}

describe('Bitcoin Core\'s signmessage', () => {
  it('signs the digest this Account computes to the signature Core expects, whose key is the one of Core\'s P2PKH address', () => {
    const digest = bip137Digest(text(CORE.message))
    expect(bytesToHex(digest)).toBe(bytesToHex(signedMessageDigest(text(CORE.message))))
    const signed = curve.sign(digest, core.privateKey)
    expect(base64.encode(Uint8Array.from([27 + 4 + (signed.recovery as number), ...signed.toCompactRawBytes()]))).toBe(CORE.signature)
    expect(addressOf('pkh', core.publicKey, 'test')).toBe(CORE.address)
    expect(bytesToHex(recoveredKey(core.signature, text(CORE.message), 'pkh') as Uint8Array)).toBe(bytesToHex(core.publicKey))
  })

  it('is kept by the check of an answer for a P2PKH address, and given the header of the other two kinds, for the same r and s', () => {
    const requestId = Uint8Array.from({ length: 16 }, (_, at) => at)
    const answer = new BtcSignature(Buffer.from(core.signature), Buffer.from(requestId), Buffer.from(core.publicKey)).toCBOR()
    const header = core.signature[0] as number
    for (const kind of KINDS) {
      const judged: any = judgeBip137({ requestId, digest: bip137Digest(text(CORE.message)), kind, publicKey: core.publicKey }, answer)
      expect(judged.ok, kind).toBe(true)
      expect(judged.signature[0], kind).toBe(header - 31 + BASE[kind])
      expect(bytesToHex(judged.signature.subarray(1)), kind).toBe(bytesToHex(core.signature.subarray(1)))
      expect(bytesToHex(recoveredKey(judged.signature, text(CORE.message), kind) as Uint8Array), kind).toBe(bytesToHex(core.publicKey))
    }
  })

  it('is given back, through the device, for the key of Core\'s vector under each of the three kinds', async () => {
    const keystone = new VectorKeystone(seedOf('a vector'), core, KINDS.map(coreAt))
    const operate = createOperate({ device: keystone, handlers: [createBip137Handler()] })
    const account = leafAccount(keystone, KINDS.map((kind) => ({ path: coreAt(kind), publicKey: core.publicKey })))
    for (const kind of KINDS) {
      const request = messageRequest('btc-bip137', coreAt(kind), frame(addressOf(kind, core.publicKey, 'test'), CORE.message), { context: { chain: 'bitcoin', network: 'testnet' } })
      const answered: any = await operate({}, account, request)
      expect(answered, kind).toMatchObject({ ok: true })
      expect(answered.signature, kind).toHaveLength(65)
      if (kind === 'pkh') expect(base64.encode(answered.signature)).toBe(CORE.signature)
      expect(answered.signature[0], kind).toBe((core.signature[0] as number) - 31 + BASE[kind])
      expect(bytesToHex(recoveredKey(answered.signature, text(CORE.message), kind) as Uint8Array), kind).toBe(bytesToHex(core.publicKey))
    }
    // The firmware wrote 31 to 34 each time, and nothing else of its answer reached the browser.
    expect(keystone.answers.map((signature) => signature[0])).toEqual([32, 32, 32])
  })
})

describe('what the device is shown, and what it answers', () => {
  for (const kind of KINDS) {
    it(`signs for a ${kind} address with the header of its kind, over the key at the path, from a request it reads as the firmware does`, async () => {
      for (const index of [0, 7]) {
        const key = keyOf(device, kind, index)
        const { keystone, forKey, notes } = rig()
        const answered = await forKey(key)
        expect(answered, `${kind} ${index}`).toMatchObject({ ok: true })
        expect(notes).toEqual([])
        const [seen] = keystone.messages
        expect(seen).toMatchObject({ dataType: 1, path: key.path, fingerprint: device.master.fingerprint, addresses: [addressOf(kind, key.publicKey)], origin: 'Orivon', paths: 1 })
        expect(new TextDecoder().decode(seen?.message)).toBe(MESSAGE)
        expect(seen?.requestId).toHaveLength(16)
        expect(answered.signature).toHaveLength(65)
        // The firmware wrote a header of the first group whatever the kind of address, and the Account wrote the kind's own.
        const [firmware] = keystone.answers
        expect(firmware?.[0] as number).toBeGreaterThanOrEqual(31)
        expect(firmware?.[0] as number).toBeLessThanOrEqual(34)
        expect(answered.signature[0] - BASE[kind]).toBe((firmware?.[0] as number) - 31)
        expect(bytesToHex(recoveredKey(answered.signature, text(MESSAGE), kind) as Uint8Array)).toBe(bytesToHex(key.publicKey))
        expect(secp256k1.Signature.fromCompact(answered.signature.subarray(1)).hasHighS()).toBe(false)
      }
    })
  }

  it('asks a fresh request id each time, and a message of UTF-8 text with line feeds, an empty message, and a long one all go through', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const { keystone, forKey } = rig()
    const messages = ['UTF-8 support: öäüéàè 测试文本 😄', 'two\nlines\n', '', 'x'.repeat(5000)]
    for (const message of messages) {
      const answered = await forKey(key, message)
      expect(answered, message.slice(0, 12)).toMatchObject({ ok: true })
      expect(bytesToHex(recoveredKey(answered.signature, text(message), 'wpkh') as Uint8Array)).toBe(bytesToHex(key.publicKey))
    }
    const ids = keystone.messages.map((request) => bytesToHex(request.requestId as Uint8Array))
    expect(new Set(ids).size).toBe(messages.length)
  })

  it('takes a device that writes the header of the address\'s own kind, which a firmware that fixed this would', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const first = await rig().forKey(key)
    const recovery = (first.signature[0] as number) - BASE.wpkh
    for (const switches of [{ header: BASE.wpkh + recovery }, { answerFragment: 60 }] as Array<Partial<Switches>>) {
      const answered = await rig(switches).forKey(key)
      expect(answered, JSON.stringify(switches)).toMatchObject({ ok: true })
      expect(bytesToHex(answered.signature), JSON.stringify(switches)).toBe(bytesToHex(first.signature))
    }
  })

  it('takes the low twin of a high S, with the recovery bit that goes with it, as the browser\'s own Account gives one', async () => {
    const key = keyOf(device, 'sh(wpkh)', 3)
    const plain = await rig().forKey(key)
    const flipped = await rig({ highS: true }).forKey(key)
    expect(flipped).toMatchObject({ ok: true })
    expect(bytesToHex(flipped.signature)).toBe(bytesToHex(plain.signature))
  })
})

describe('what is refused before the device is asked', () => {
  const key = keyOf(device, 'wpkh', 0)
  const mine = addressOf('wpkh', key.publicKey)
  const taproot = keyOf(device, 'tr', 0)
  const cases: Array<[string, string, string, string, Uint8Array, Record<string, unknown>?]> = [
    ['a Taproot address, which BIP-137 does not sign', 'unsupported', 'address-kind', taproot.path, frame(addressOf('tr', taproot.publicKey), MESSAGE)],
    ['a Taproot address at a SegWit path', 'unsupported', 'address-kind', key.path, frame(addressOf('tr', taproot.publicKey), MESSAGE)],
    ['a P2WSH address', 'unsupported', 'address-kind', key.path, frame('bc1qp0ahvfh83088w49k405szqgg4f3pptr7p2g06tdxfjcd40z4lh4q95lsz9', MESSAGE)],
    ['a message that is not UTF-8', 'unsupported', 'message-encoding', key.path, frame(mine, Uint8Array.of(0x68, 0xff, 0xfe, 0x69))],
    ['a message that stops in the middle of a character', 'unsupported', 'message-encoding', key.path, frame(mine, text('😄').subarray(0, 3))],
    ['a payload with no line feed', 'failed', 'unreadable', key.path, new Uint8Array(40)],
    ['an address that is none', 'failed', 'unreadable', key.path, frame('not an address', MESSAGE)],
    ['an address of ten thousand characters', 'failed', 'unreadable', key.path, frame('1'.repeat(10_000), MESSAGE)],
    ['a message over 64 KiB', 'failed', 'unreadable', key.path, frame(mine, new Uint8Array(65_537))],
    ['another scheme than the two of Bitcoin', 'unsupported', 'scheme', key.path, frame(mine, MESSAGE), { scheme: 'ed25519' }],
    ['the Schnorr scheme for a SegWit address', 'path-not-served', 'path', key.path, frame(mine, MESSAGE), { scheme: 'secp256k1-schnorr' }],
    ['a path that is not a Bitcoin address\'s', 'path-not-served', 'path', "m/44'/60'/0'/0/0", frame(mine, MESSAGE)],
    ['an address that is another index\'s', 'path-not-served', 'address-not-key', key.path, frame(addressOf('wpkh', keyOf(device, 'wpkh', 1).publicKey), MESSAGE)],
    ['a P2PKH address at a BIP-84 path', 'path-not-served', 'address-not-key', key.path, frame(addressOf('pkh', key.publicKey), MESSAGE)],
    ['an address of another seed', 'path-not-served', 'address-not-key', key.path, frame(addressOf('wpkh', keyOf(other, 'wpkh', 0).publicKey), MESSAGE)],
    ['a main network address at a test network path', 'path-not-served', 'network', "m/84'/1'/0'/0/0", frame(mine, MESSAGE)],
    ['a test network address at a main network path', 'path-not-served', 'network', key.path, frame(addressOf('wpkh', keyOf(device, 'wpkh', 0, 0, 1).publicKey, 'test'), MESSAGE)]
  ]
  for (const [name, reason, detail, path, payload, over] of cases) {
    it(`answers ${reason} for ${name}`, async () => {
      const { keystone, ask, notes } = rig()
      expect(await ask(path, payload, over)).toEqual({ ok: false, reason })
      expect(notes).toEqual([[reason, detail]])
      expect(keystone.asked).toBe(0)
    })
  }

  it('answers path-not-served, with no key invented, for an account that holds none for the path', () => {
    const { account } = pairedAccount(device, ["m/44'/60'/0'"])
    expect(prepareBip137(account, messageRequest('btc-bip137', key.path, frame(mine, MESSAGE)))).toEqual({ ok: false, reason: 'path-not-served', detail: 'key' })
  })
})

describe('what a device may answer, and the host refuses', () => {
  const key = keyOf(device, 'wpkh', 0)
  const rules: Array<[string, Partial<Switches>, string]> = [
    ['an answer to another request', { otherRequestId: true }, 'answer-request-id'],
    ['an answer with no request id', { noRequestId: true }, 'answer-unreadable'],
    ['a signature by another key than the one at the path', { signWith: () => other.node("m/84'/0'/0'/0/0").privateKey }, 'answer-signature'],
    ['a signature of another message', { digest: signedMessageDigest(text('another message')) }, 'answer-signature'],
    ['a signature of the message by Ethereum\'s rules instead', { digest: new Uint8Array(32).fill(7) }, 'answer-signature'],
    ['an answer that names another key', { publicKey: keyOf(other, 'wpkh', 0).publicKey }, 'answer-key'],
    ['an answer that names the x-only key', { publicKey: key.publicKey.subarray(1) }, 'answer-key'],
    ['a header of uncompressed keys', { header: 27 }, 'answer-header'],
    ['a header of another kind of address', { header: 35 }, 'answer-header'],
    ['a header past every group', { header: 43 }, 'answer-header'],
    ['a header of zero', { header: 0 }, 'answer-header'],
    ['a signature one byte short', { rs: new Uint8Array(63).fill(1) }, 'answer-form'],
    ['a signature one byte long', { rs: new Uint8Array(65).fill(1) }, 'answer-form'],
    ['an r and s that are no signature', { rs: new Uint8Array(64) }, 'answer-signature']
  ]
  for (const [name, switches, detail] of rules) {
    it(`refuses ${name}`, async () => {
      const { forKey, notes } = rig(switches)
      expect(await forKey(key)).toEqual({ ok: false, reason: 'failed' })
      expect(notes).toEqual([['failed', detail]])
    })
  }

  it('refuses the answer of a code that is another kind than a btc-signature', async () => {
    const notes: Array<[string, string]> = []
    const { account } = pairedAccount(device)
    // The device answers with the request it was shown: a code of another type than the one this step needs.
    const echo = createOperate({ device: { exchange: async (shown: { parts: readonly string[] }) => ({ ok: true, parts: shown.parts }) } as any, handlers: [createBip137Handler({ note: (reason, detail) => notes.push([reason, detail]) })] })
    expect(await echo({}, account, messageRequest('btc-bip137', key.path, frame(addressOf('wpkh', key.publicKey), MESSAGE)))).toEqual({ ok: false, reason: 'failed' })
    expect(notes).toEqual([['failed', 'answer-code']])
  })

  it('answers rejected when the person says no, and when the device refuses a request that is not for it', async () => {
    expect(await rig({ reject: true }).forKey(key)).toEqual({ ok: false, reason: 'rejected' })
    const stranger = new SoftKeystone(seedOf('another party'))
    const { forKey } = rig({}, stranger)
    expect(await forKey(key)).toEqual({ ok: false, reason: 'rejected' })
    expect(stranger.refusals).toEqual(['MasterFingerprintMismatch'])
  })
})

describe('what the browser\'s check of an answer says of what this Account answers', () => {
  // The browser's own check of a `btc-bip137` answer (`bip137Answer` of the coin library's `answer-checks.ts`), run on what this Account answers. The
  // built-in Bitcoin Crypto asks for no BIP-137 message yet, so what is shown is that the check accepts this Account's answer as it is, and
  // refuses the others, not that the Crypto asks for it.
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  type Verdict = { ok: true, value: Uint8Array } | { ok: false, side: 'answer' | 'request', reason: string }
  type Pinned = (scheme: string, path: string) => Uint8Array | null | undefined
  type Asks = Array<{ scheme: string, path: string }>
  interface Checks {
    bip137Answer: (request: Record<string, unknown>, pinned: Pinned, answer: Uint8Array) => Verdict
    keyAtPath: (request: Record<string, unknown>) => Asks
  }
  /**
   * The browser's check as the Bitcoin Crypto runs it: before the check, the Account is asked once for each key `keyAtPath(request)` names and its answers are
   * kept (a key, or null when the Account gave none), and the check reads them through `pinned`, which says undefined for a key that was never asked for.
   */
  const judgeOf = async (protocol: ReturnType<typeof rig>['protocol'], account: { id: string }) => {
    const { bip137Answer, keyAtPath } = await browserModule<Checks>('packages/coin-lib/btc/answer-checks.ts')
    return async (request: Record<string, unknown>, _publicKey: Uint8Array, answer: Uint8Array): Promise<Verdict> => {
      const kept = new Map<string, Uint8Array | null>()
      for (const { scheme, path } of keyAtPath(request)) {
        const given: any = await protocol.accountGetKey({ depth: 0 }, account.id, { scheme, path })
        kept.set(`${scheme} ${path}`, given.ok === true ? given.publicKey : null)
      }
      return bip137Answer(request, (scheme, path) => kept.get(`${scheme} ${path}`), answer)
    }
  }
  /** The answer a verdict holds, as hex, or the verdict itself when it holds none. */
  const heldHex = (verdict: Verdict): string | Verdict => verdict.ok ? bytesToHex(verdict.value) : verdict
  const NETWORKS = [['main', 0], ['test', 1]] as const

  for (const kind of KINDS) {
    for (const [network, coin] of NETWORKS) {
      it(`passes, unchanged, for the answer to a ${kind} address on the ${network} network`, async () => {
        for (const index of [0, 7]) {
          const key = keyOf(device, kind, index, 0, coin)
          const { protocol, account, ask } = rig({}, undefined, [...BITCOIN_ACCOUNTS, "m/44'/1'/0'", "m/49'/1'/0'"])
          const judge = await judgeOf(protocol, account)
          const payload = frame(addressOf(kind, key.publicKey, network), MESSAGE)
          const answered = await ask(key.path, payload)
          expect(answered, `${kind} ${index}`).toMatchObject({ ok: true })
          const request = messageRequest('btc-bip137', key.path, payload)
          expect(heldHex(await judge(request, key.publicKey, answered.signature)), `${kind} ${index}`).toBe(bytesToHex(answered.signature))
        }
      })
    }
  }

  it('refuses the same answer with the header of another address type, and the firmware\'s own header for the kinds it is not the header of', async () => {
    const wrongSignature = { ok: false, side: 'answer', reason: 'signature' }
    for (const kind of KINDS) {
      const key = keyOf(device, kind, 0)
      const { protocol, account, ask, keystone } = rig()
      const judge = await judgeOf(protocol, account)
      const payload = frame(addressOf(kind, key.publicKey), MESSAGE)
      const answered = await ask(key.path, payload)
      const request = messageRequest('btc-bip137', key.path, payload)
      const asked = async (signature: Uint8Array): Promise<Verdict> => await judge(request, key.publicKey, signature)
      const recovery = (answered.signature[0] as number) - BASE[kind]
      for (const other of KINDS.filter((candidate) => candidate !== kind)) {
        const moved = Uint8Array.from(answered.signature)
        moved[0] = BASE[other] + recovery
        expect(await asked(moved), `${kind} answered with the header of ${other}`).toEqual(wrongSignature)
      }
      // What Keystone's firmware writes (31 to 34) is the header of a P2PKH address: the other two kinds' answers are refused until the Account writes their own.
      const firmware = Uint8Array.from([(keystone.answers[0]?.[0] as number), ...answered.signature.subarray(1)])
      if (kind === 'pkh') expect(heldHex(await asked(firmware)), 'pkh answered with the firmware\'s header').toBe(bytesToHex(firmware))
      else expect(await asked(firmware), `${kind} answered with the firmware's header`).toEqual(wrongSignature)
      expect(heldHex(await asked(answered.signature)), kind).toBe(bytesToHex(answered.signature))
    }
  })

  it('refuses an answer for another message, another address\'s key or a path that is not the address\'s, which this Account never gives', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const { protocol, account, ask } = rig()
    const judge = await judgeOf(protocol, account)
    const payload = frame(addressOf('wpkh', key.publicKey), MESSAGE)
    const answered = await ask(key.path, payload)
    const asked = async (request: Record<string, unknown>): Promise<Verdict> => await judge(request, key.publicKey, answered.signature)
    expect(heldHex(await asked(messageRequest('btc-bip137', key.path, payload)))).toBe(bytesToHex(answered.signature))
    // The answer is judged and fails: it is not this key's signature of that message, or of the message the other address's key is asked about.
    expect(await asked(messageRequest('btc-bip137', key.path, frame(addressOf('wpkh', key.publicKey), 'another message')))).toEqual({ ok: false, side: 'answer', reason: 'signature' })
    const next = keyOf(device, 'wpkh', 1)
    expect(await asked(messageRequest('btc-bip137', next.path, frame(addressOf('wpkh', next.publicKey), MESSAGE)))).toEqual({ ok: false, side: 'answer', reason: 'signature' })
    // The request cannot be judged, so the answer is not blamed (side 'request', not 'answer'): the browser reads the address's kind (here P2PKH) against the path's
    // purpose (here 84, native SegWit) before it looks at any key, and refuses a path that is not the address's with `request-path`.
    expect(await asked(messageRequest('btc-bip137', key.path, frame(addressOf('pkh', key.publicKey), MESSAGE)))).toEqual({ ok: false, side: 'request', reason: 'request-path' })
  })
})
