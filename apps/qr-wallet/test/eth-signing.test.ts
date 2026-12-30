import { describe, expect, it } from 'vitest'
import { ECDSA } from '../site/account/key-list.js'
import { ethRig, hex } from './support/eth-rig.ts'
import { ABANDON_SEED, seedOf, SoftwareDevice } from './support/software-device.ts'
import { eip1559Transaction, legacyTransaction } from './soft-keystone/rlp.ts'
import { keccak_256, secp256k1 } from './support/vendored.ts'

// The Account's signing of Ethereum payloads over a software Keystone, straight into the Account (the browser's own proxy and Crypto
// are in eth-browser.test.ts): what the device is shown, what `v` it writes, and every way its answer can be wrong.

const PATH = "m/44'/60'/0'/0/0"
const text = (value: string): Uint8Array => new TextEncoder().encode(value)
const tagged = (tag: number, body: Uint8Array): Uint8Array => Uint8Array.from([tag, ...body])
const request = (payloadType: string, payload: Uint8Array, path = PATH, scheme = ECDSA): Record<string, unknown> => ({ scheme, path, payloadType, payload, context: {} })
const message = (body = 'hello world', path = PATH): Record<string, unknown> => request('eth-personal-message', tagged(2, text(body)), path)
const typedData = (extra: Record<string, unknown> = {}): Uint8Array => tagged(3, text(JSON.stringify({
  types: { Mail: [{ name: 'contents', type: 'string' }] },
  primaryType: 'Mail',
  domain: { name: 'Ether Mail', version: '1', chainId: 1 },
  message: { contents: 'Hello, Bob!' },
  ...extra
})))
const DEVICE = new SoftwareDevice(ABANDON_SEED)
const node = (path: string): { publicKey: Uint8Array, privateKey: Uint8Array } => DEVICE.node(path)
/** What `hello world` is signed over: Keccak-256 of the prefix, the length and the text, spelt out here and not taken from the host. */
const HELLO = keccak_256(text('\x19Ethereum Signed Message:\n11hello world'))

/** The signature the key at `path` makes over `digest`: r, s (low) and the recovery bit, 65 bytes. */
function expected (digest: Uint8Array, path = PATH): Uint8Array {
  const signature = secp256k1.sign(digest, node(path).privateKey)
  return Uint8Array.from([...signature.toCompactRawBytes(), signature.recovery ?? 0])
}

describe('an Ethereum request shown to the device', () => {
  it('names the key, the path under the device\'s own fingerprint, the address, the chain and the site, with a request id of its own each time', async () => {
    const { keystone, id, call } = ethRig()
    const to = Uint8Array.from({ length: 20 }, (_, at) => at + 1)
    const payload = tagged(1, legacyTransaction({ chain: 137, to }))
    expect(await call('accountOperate', id, request('eth-transaction', payload))).toMatchObject({ ok: true })
    expect(await call('accountOperate', id, request('eth-transaction', payload))).toMatchObject({ ok: true })
    const [first, second] = keystone.seen
    expect(first).toMatchObject({ dataType: 1, chainId: 137, path: PATH, fingerprint: keystone.master.fingerprint, origin: 'Orivon' })
    expect(first?.signData).toEqual(payload.subarray(1))
    expect(first?.requestId).toHaveLength(16)
    // A version 4 UUID: the version nibble 4 and the variant bits 10.
    expect((first?.requestId?.[6] ?? 0) >> 4).toBe(4)
    expect((first?.requestId?.[8] ?? 0) >> 6).toBe(2)
    expect(hex(first?.requestId as Uint8Array)).not.toBe(hex(second?.requestId as Uint8Array))
    expect(first?.address).toEqual(keccak_256(secp256k1.ProjectivePoint.fromHex(node(PATH).publicKey).toRawBytes(false).subarray(1)).subarray(12))
    expect(keystone.refusals).toEqual([])
  })

  it('tells a legacy transaction (data type 1), an EIP-1559 one (4), typed data (2) and a personal message (3) apart, and gives the chain of the first three', async () => {
    const { keystone, id, call } = ethRig()
    expect(await call('accountOperate', id, request('eth-transaction', tagged(1, legacyTransaction({ chain: 1 }))))).toMatchObject({ ok: true })
    expect(await call('accountOperate', id, request('eth-transaction', tagged(1, eip1559Transaction({ chain: 8453 }))))).toMatchObject({ ok: true })
    expect(await call('accountOperate', id, request('eth-typed-data', typedData({ domain: { name: 'Ether Mail', chainId: '0x89' } })))).toMatchObject({ ok: true })
    expect(await call('accountOperate', id, message())).toMatchObject({ ok: true })
    expect(keystone.seen.map(({ dataType, chainId }) => [dataType, chainId])).toEqual([[1, 1], [4, 8453], [2, 137], [3, undefined]])
  })

  it('writes the domain of typed data the page left out, in the types the device reads, and keeps the domain type a page wrote', async () => {
    const { keystone, id, call } = ethRig()
    expect(await call('accountOperate', id, request('eth-typed-data', typedData()))).toMatchObject({ ok: true })
    const written = JSON.parse(new TextDecoder().decode(keystone.seen[0]?.signData))
    expect(written.types.EIP712Domain).toEqual([{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }])
    expect(written.types.Mail).toEqual([{ name: 'contents', type: 'string' }])
    const own = [{ name: 'name', type: 'string' }]
    expect(await call('accountOperate', id, request('eth-typed-data', typedData({ types: { EIP712Domain: own, Mail: [{ name: 'contents', type: 'string' }] }, domain: { name: 'Ether Mail' } })))).toMatchObject({ ok: true })
    expect(JSON.parse(new TextDecoder().decode(keystone.seen[1]?.signData)).types.EIP712Domain).toEqual(own)
  })

  it('shows the device a code it takes: every part the same size, none over 1536 characters, as many parts as the request needs', async () => {
    const { keystone, id, call } = ethRig()
    expect(await call('accountOperate', id, request('eth-personal-message', tagged(2, new Uint8Array(6000).fill(0x61))))).toMatchObject({ ok: true })
    const [code] = keystone.shown
    expect(code?.parts.length).toBe(Math.ceil(((code as unknown as { cbor: Uint8Array }).cbor.length) / 200))
    expect(code?.parts.length).toBeGreaterThan(30)
    expect(Math.max(...(code?.parts ?? []).map((part) => part.length))).toBeLessThanOrEqual(1536)
    expect(keystone.refusals).toEqual([])
    // A fragment size at which a part would pass what the device reads in one is the host's own mistake: nothing is shown.
    const coarse = ethRig({ fragmentSize: 1000 })
    expect(await coarse.call('accountOperate', coarse.id, request('eth-personal-message', tagged(2, new Uint8Array(6000).fill(0x61))))).toEqual({ ok: false, reason: 'failed' })
    expect(coarse.keystone.asked).toBe(0)
    const fine = ethRig({ fragmentSize: 700 })
    expect(await fine.call('accountOperate', fine.id, request('eth-personal-message', tagged(2, new Uint8Array(6000).fill(0x61))))).toMatchObject({ ok: true })
    expect(Math.max(...fine.keystone.shown[0]!.parts.map((part) => part.length))).toBeLessThanOrEqual(1536)
  })
})

describe('v as the firmware writes it, and the recovery bit the host finds', () => {
  /** What the firmware writes after r and s for a recovery bit, by kind. */
  const legacy = (chain: bigint, recovery: number): number[] => {
    const bytes: number[] = []
    for (let rest = BigInt(recovery) + chain * 2n + 35n; rest > 0n; rest >>= 8n) bytes.unshift(Number(rest & 255n))
    return bytes
  }
  const KINDS: Array<[string, (nonce: number) => Record<string, unknown>, (recovery: number) => number[]]> = [
    ['a legacy transaction on chain 1', (nonce) => request('eth-transaction', tagged(1, legacyTransaction({ chain: 1, nonce }))), (recovery) => legacy(1n, recovery)],
    ['a legacy transaction on chain 137', (nonce) => request('eth-transaction', tagged(1, legacyTransaction({ chain: 137, nonce }))), (recovery) => legacy(137n, recovery)],
    ['a legacy transaction on a chain id past 2^32', (nonce) => request('eth-transaction', tagged(1, legacyTransaction({ chain: 4_294_967_301, nonce }))), (recovery) => legacy(4_294_967_301n, recovery)],
    ['a legacy transaction on a chain id past 2^40', (nonce) => request('eth-transaction', tagged(1, legacyTransaction({ chain: 1_000_000_007_000, nonce }))), (recovery) => legacy(1_000_000_007_000n, recovery)],
    ['an EIP-1559 transaction', (nonce) => request('eth-transaction', tagged(1, eip1559Transaction({ chain: 1, nonce }))), (recovery) => [recovery]],
    ['a personal message', (nonce) => message(`hello ${String(nonce)}`), (recovery) => [27 + recovery]],
    ['typed data', (nonce) => request('eth-typed-data', typedData({ message: { contents: `Hello ${String(nonce)}` } })), (recovery) => [27 + recovery]]
  ]

  it.each(KINDS)('is %s: the device\'s v, whatever its length, and a signature with the bit the key gives', async (_name, make, v) => {
    const { keystone, id, call } = ethRig()
    const seen = new Set<number>()
    for (let nonce = 0; nonce < 12; nonce += 1) {
      const answer = await call('accountOperate', id, make(nonce))
      expect(answer.ok, String(nonce)).toBe(true)
      const recovery = answer.signature[64] as number
      seen.add(recovery)
      // What the device wrote after r and s is what the firmware writes for the bit it signed with, and the host gave that same bit.
      expect([...(keystone.answers.at(-1) as Uint8Array).subarray(64)]).toEqual(v(recovery))
      expect(answer.signature).toHaveLength(65)
    }
    expect([...seen].sort()).toEqual([0, 1])
  })

  it('is as long as a chain id needs, and the host reads r and s from the first 64 bytes of any of them', async () => {
    const { keystone, id, call } = ethRig()
    await call('accountOperate', id, request('eth-transaction', tagged(1, legacyTransaction({ chain: 1_000_000_007_000 }))))
    expect((keystone.answers.at(-1) as Uint8Array).length).toBe(64 + 6)
    await call('accountOperate', id, request('eth-transaction', tagged(1, legacyTransaction({ chain: 1 }))))
    expect((keystone.answers.at(-1) as Uint8Array).length).toBe(64 + 1)
  })

  it('is no byte at all for a typed transaction\'s 0 when the firmware strips it, and the signature is still read', async () => {
    const { keystone, id, call } = ethRig()
    keystone.switches.strippedV = true
    const lengths = new Set<number>()
    for (let nonce = 0; nonce < 12; nonce += 1) {
      const answer = await call('accountOperate', id, request('eth-transaction', tagged(1, eip1559Transaction({ chain: 1, nonce }))))
      expect(answer.ok).toBe(true)
      lengths.add((keystone.answers.at(-1) as Uint8Array).length)
    }
    expect([...lengths].sort()).toEqual([64, 65])
  })

  it('is never trusted: a v of nothing, of nine bytes of noise or of 32 bytes does not change the signature the host gives', async () => {
    const plain = ethRig()
    const base = await plain.call('accountOperate', plain.id, message())
    expect(hex(base.signature)).toBe(hex(expected(HELLO)))
    for (const v of [new Uint8Array(), Uint8Array.of(0), Uint8Array.of(99), Uint8Array.from({ length: 9 }, (_, at) => 250 - at), new Uint8Array(32).fill(0xff)]) {
      const { keystone, id, call } = ethRig()
      keystone.switches.v = v
      expect(hex((await call('accountOperate', id, message())).signature), String(v.length)).toBe(hex(base.signature))
    }
    const long = ethRig()
    long.keystone.switches.v = new Uint8Array(33)
    expect(await long.call('accountOperate', long.id, message())).toEqual({ ok: false, reason: 'failed' })
  })
})

describe('the signature given back', () => {
  it('is the key\'s own: r, s, and the recovery bit, 65 bytes, equal to what the same key makes over the digest', async () => {
    const { id, call } = ethRig()
    const answer = await call('accountOperate', id, message())
    expect(answer.ok).toBe(true)
    expect(hex(answer.signature)).toBe(hex(expected(HELLO)))
    expect(secp256k1.verify(answer.signature.slice(0, 64), HELLO, node(PATH).publicKey, { prehash: false, lowS: true })).toBe(true)
  })

  it('is the low-s one when the device gave the high-s twin, with the recovery bit that goes with it', async () => {
    const { keystone, id, call } = ethRig()
    keystone.switches.highS = true
    const answer = await call('accountOperate', id, message())
    expect(answer.ok).toBe(true)
    const given = keystone.answers.at(-1) as Uint8Array
    const s = BigInt(`0x${hex(given.subarray(32, 64))}`)
    expect(s > secp256k1.CURVE.n / 2n).toBe(true)
    expect(hex(answer.signature)).toBe(hex(expected(HELLO)))
    expect(BigInt(`0x${hex(answer.signature.subarray(32, 64))}`) <= secp256k1.CURVE.n / 2n).toBe(true)
  })

  it('is made for each address of the account: the key at the path asked, not the first', async () => {
    const { id, call } = ethRig()
    for (const path of ["m/44'/60'/0'/0/1", "m/44'/60'/0'/0/19", "m/44'/60'/0'/1"]) {
      const answer = await call('accountOperate', id, message('hello world', path))
      expect(hex(answer.signature), path).toBe(hex(expected(HELLO, path)))
    }
  })
})

describe('an answer that is not the key\'s signature of this request', () => {
  const failed = { ok: false, reason: 'failed' }

  it('is refused when it answers another request, or none', async () => {
    for (const switches of [{ otherRequestId: true }, { noRequestId: true }]) {
      const { keystone, id, call } = ethRig()
      Object.assign(keystone.switches, switches)
      expect(await call('accountOperate', id, message()), JSON.stringify(switches)).toEqual(failed)
      expect(keystone.answers).toHaveLength(1)
    }
  })

  it('is refused when it is the signature of another key: a sibling address of the account, or another device', async () => {
    for (const signWith of [() => node("m/44'/60'/0'/0/1").privateKey, () => new SoftwareDevice(seedOf('another device')).node(PATH).privateKey]) {
      const { keystone, id, call } = ethRig()
      keystone.switches.signWith = signWith
      expect(await call('accountOperate', id, message())).toEqual(failed)
    }
  })

  it('is refused when it is the key\'s signature of something else', async () => {
    const { keystone, id, call } = ethRig()
    keystone.switches.digest = keccak_256(text('something else'))
    expect(await call('accountOperate', id, message())).toEqual(failed)
  })

  it('is refused when r and s are not a signature at all: zeros, values past the curve\'s order, too few bytes', async () => {
    const order = secp256k1.CURVE.n.toString(16).padStart(64, '0')
    const values = [new Uint8Array(64), Uint8Array.from(Buffer.from(order + order, 'hex')), new Uint8Array(63).fill(1), new Uint8Array(64).fill(0xff), Uint8Array.from(Buffer.from(`${'00'.repeat(31)}01${order}`, 'hex'))]
    for (const rs of values) {
      const { keystone, id, call } = ethRig()
      keystone.switches.rs = rs
      expect(await call('accountOperate', id, message()), String(rs.length)).toEqual(failed)
    }
  })

  it('is refused when it is not an eth-signature, or not complete, or not a code', async () => {
    const hdkey = new SoftwareDevice(ABANDON_SEED).hdkeyCode("m/44'/60'/0'")
    const answers: Array<[string, readonly unknown[]]> = [
      ['another type of code', [hdkey]],
      ['no part', []],
      ['text that is no code', ['hello', 'ur:eth-signature/', '']],
      ['a part that is no text', [7, null]]
    ]
    for (const [name, parts] of answers) {
      const { id, call } = ethRig({ device: () => ({ exchange: async () => ({ ok: true, parts }) }) })
      expect(await call('accountOperate', id, message()), name).toEqual(failed)
    }
    for (const reply of [undefined, null, {}, { ok: true }, { ok: false }, { ok: false, reason: 'locked' }]) {
      const { id, call } = ethRig({ device: () => ({ exchange: async () => reply }) })
      expect(await call('accountOperate', id, message()), JSON.stringify(reply)).toEqual(failed)
    }
    const { id, call } = ethRig({ device: () => ({ exchange: async () => { throw new Error('the camera is gone') } }) })
    expect(await call('accountOperate', id, message())).toEqual(failed)
  })

  it('is refused when only some parts of its code were read, and given when every part was, in any order, repeated, between frames that are not parts', async () => {
    const answering = (read: (parts: string[]) => unknown[]) => ethRig({
      device: (keystone) => {
        keystone.switches.answerFragment = 16
        return { exchange: async (shown: never) => { const done = await keystone.exchange(shown); return done.ok ? { ok: true, parts: read([...done.parts]) } : done } }
      }
    })
    const cut = answering((parts) => parts.slice(0, -1))
    expect(await cut.call('accountOperate', cut.id, message())).toEqual(failed)
    expect(cut.keystone.lastParts.length).toBeGreaterThan(3)
    const mixed = answering((parts) => ['not a code', ...[...parts].reverse(), ...parts.slice(0, 2), '', 'ur:eth-signature/1-9/zz', ...parts.slice(1)])
    expect(hex((await mixed.call('accountOperate', mixed.id, message())).signature)).toBe(hex(expected(HELLO)))
  })
})
