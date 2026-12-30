import { describe, expect, it } from 'vitest'
import { parseBtcPath, prepareBtcPsbt } from '../site/account/btc-request.js'
import { readPsbt } from '../site/account/psbt.js'
import { bytesToHex, p2wpkh } from '../site/vendor/bitcoin.js'
import { type KeyAt, type SpendInput, buildPsbt, keyOf, originOf, segmentsOf } from './support/psbt-builder.ts'
import { mustPrepare, pairedAccount, psbtRequest } from './support/qr-bitcoin.ts'
import { ABANDON_SEED, SoftwareDevice, seedOf } from './support/software-device.ts'

// What the host asks of a device for a Bitcoin payment: the device's fingerprint on exactly the inputs the browser's own signer would sign,
// no key origin on any other input, the fingerprint on the change, and a refusal, before the device is asked, of what the browser's own
// signer refuses. `prepareBtcPsbt` reads the browser's PSBT and writes the one the device is shown; the browser's own bytes are left as they were.

const device = new SoftwareDevice(ABANDON_SEED)
const other = new SoftwareDevice(seedOf('another party'))
const { account } = pairedAccount(device)
const FINGERPRINT = device.master.fingerprint as number
const HARDENED = 2 ** 31

const input = (key: KeyAt, extra: Partial<SpendInput> = {}): SpendInput => ({ key, amount: 100_000n, ...extra })
const payment = { script: keyOf(other, 'wpkh', 4).script, amount: 60_000n }
const change = (kind: 'wpkh' | 'tr' = 'wpkh', index = 0): { script: Uint8Array, amount: bigint, key: KeyAt } => {
  const key = keyOf(device, kind, index, 1)
  return { script: key.script, amount: 39_000n, key }
}

function prepare (inputs: SpendInput[], path: string, over: Record<string, unknown> = {}, outputs = [payment, change()]): any {
  return prepareBtcPsbt(account, psbtRequest(path, buildPsbt(inputs, outputs).bytes, over))
}

const sentTx = (prepared: any) => readPsbt(prepared.sent) as any
const refused = (prepared: any) => ({ reason: prepared.reason, detail: prepared.detail })

describe('the request a device is shown', () => {
  it('names the device on the inputs the request signs, on no other input, and on the change', () => {
    const key = keyOf(device, 'wpkh', 0)
    const prepared = prepare([input(key), input(keyOf(other, 'wpkh', 0), { fingerprint: other.master.fingerprint as number }), input(keyOf(device, 'wpkh', 0, 1))], key.path)
    expect(prepared.ok).toBe(true)
    const tx = sentTx(prepared)
    const origin = (at: number) => tx.getInput(at).bip32Derivation?.[0]
    expect(origin(0)).toEqual([key.publicKey, { fingerprint: FINGERPRINT, path: segmentsOf(key.path) }])
    expect(origin(1)).toBeUndefined()
    expect(origin(2)?.[1]).toEqual({ fingerprint: FINGERPRINT, path: segmentsOf(keyOf(device, 'wpkh', 0, 1).path) })
    expect(tx.getOutput(0).bip32Derivation).toBeUndefined()
    expect(tx.getOutput(1).bip32Derivation?.[0]?.[1].fingerprint).toBe(FINGERPRINT)
    expect(prepared.signs.map((sign: { index: number }) => sign.index)).toEqual([0, 2])
  })

  it('leaves the browser\'s own PSBT as it was, with fingerprint zero', () => {
    const key = keyOf(device, 'wpkh', 0)
    const built = buildPsbt([input(key)], [payment, change()])
    const prepared = mustPrepare(account, psbtRequest(key.path, built.bytes))
    expect(bytesToHex(prepared.original)).toBe(bytesToHex(built.bytes))
    expect((readPsbt(prepared.original) as any).getInput(0).bip32Derivation[0][1].fingerprint).toBe(0)
  })

  it('does not sign an input of another index, unless the request names it, and then only a receive key', () => {
    const key = keyOf(device, 'wpkh', 0)
    const inputs = [input(key), input(keyOf(device, 'wpkh', 5)), input(keyOf(device, 'wpkh', 6, 1)), input(keyOf(device, 'wpkh', 9))]
    expect(prepare(inputs, key.path).signs.map((sign: { index: number }) => sign.index)).toEqual([0])
    expect(prepare(inputs, key.path, { ownIndexes: [5, 6] }).signs.map((sign: { index: number }) => sign.index)).toEqual([0, 1])
    expect(refused(prepare([input(keyOf(device, 'wpkh', 5))], key.path))).toEqual({ reason: 'failed', detail: 'nothing-to-sign' })
    // A request at the change key of an index signs that index's receive key as well.
    expect(prepare([input(key), input(keyOf(device, 'wpkh', 0, 1))], keyOf(device, 'wpkh', 0, 1).path).signs).toHaveLength(2)
  })

  it('does not sign an input whose origin is not the key the input pays to', () => {
    const key = keyOf(device, 'wpkh', 0)
    const theirs = keyOf(other, 'wpkh', 0)
    const lies: Array<[string, SpendInput]> = [
      ['another device\'s fingerprint on the right key', input(key, { fingerprint: 0xdeadbeef })],
      ['the right path with another key', input(key, { origin: false, extra: { bip32Derivation: [[theirs.publicKey, { fingerprint: 0, path: segmentsOf(key.path) }]] } })],
      ['the right key under another path', input(key, { origin: false, extra: { bip32Derivation: [[key.publicKey, { fingerprint: 0, path: segmentsOf(keyOf(device, 'wpkh', 1).path) }]] } })],
      ['a script that is not that key\'s', input(theirs, { origin: false, extra: originOf(key) })],
      ['another account of the same purpose', input(key, { origin: false, extra: { bip32Derivation: [[key.publicKey, { fingerprint: 0, path: [84 + HARDENED, HARDENED, 1 + HARDENED, 0, 0] }]] } })],
      ['a path that is not an address', input(key, { origin: false, extra: { bip32Derivation: [[key.publicKey, { fingerprint: 0, path: [84 + HARDENED, HARDENED, HARDENED] }]] } })]
    ]
    for (const [name, spend] of lies) expect(refused(prepare([spend], key.path)), name).toEqual({ reason: 'failed', detail: 'nothing-to-sign' })
  })

  it('writes the redeem script of a BIP-49 input, and takes a BIP-44 input as it is', () => {
    const wrapped = keyOf(device, 'sh(wpkh)', 0)
    const prepared = prepare([input(wrapped)], wrapped.path)
    expect(prepared.ok).toBe(true)
    expect(bytesToHex(sentTx(prepared).getInput(0).redeemScript)).toBe(bytesToHex(p2wpkh(wrapped.publicKey).script))
    expect(sentTx(prepared).getInput(0).bip32Derivation[0][1].fingerprint).toBe(FINGERPRINT)
    const legacy = keyOf(device, 'pkh', 3)
    const plain = prepare([input(legacy)], legacy.path)
    expect(plain.ok).toBe(true)
    expect(plain.signs).toMatchObject([{ index: 0, kind: 'pkh' }])
    expect(sentTx(plain).getInput(0).nonWitnessUtxo).toBeDefined()
  })

  it('writes a Taproot input as the key path with the internal key, and takes every input\'s amount and script along', () => {
    const key = keyOf(device, 'tr', 0)
    const theirs = keyOf(other, 'tr', 0)
    const prepared = prepare([input(key), input(theirs, { fingerprint: other.master.fingerprint as number })], key.path, {}, [payment, change('tr')])
    expect(prepared.ok).toBe(true)
    const tx = sentTx(prepared)
    const internal = key.publicKey.subarray(1)
    expect(bytesToHex(tx.getInput(0).tapInternalKey)).toBe(bytesToHex(internal))
    expect(tx.getInput(0).tapBip32Derivation[0][1].der).toEqual({ fingerprint: FINGERPRINT, path: segmentsOf(key.path) })
    expect(tx.getInput(1).tapBip32Derivation).toBeUndefined()
    expect(tx.getOutput(1).tapBip32Derivation[0][1].der.fingerprint).toBe(FINGERPRINT)
    // Every input must state what it spends, because a Taproot signature commits to all of them.
    const unknown = prepare([input(key), input(keyOf(other, 'pkh', 0), { noProof: true })], key.path, {}, [payment, change('tr')])
    expect(refused(unknown)).toEqual({ reason: 'failed', detail: 'missing-prevout' })
  })

  it('refuses a script-path spend, a script tree, and an internal key that is not the signer\'s, before asking', () => {
    const key = keyOf(device, 'tr', 0)
    const leaf = { tapLeafScript: [[{ version: 0xc0, internalKey: key.publicKey.subarray(1), merklePath: [] }, Uint8Array.of(0x51, 0xc0)]] }
    const cases: Array<[string, SpendInput[], string]> = [
      ['a leaf script on the signer\'s input', [input(key, { extra: leaf })], 'script-path'],
      ['a leaf script on another party\'s input', [input(key), input(keyOf(other, 'tr', 0), { extra: leaf })], 'script-path'],
      ['a script tree', [input(key, { extra: { tapMerkleRoot: new Uint8Array(32).fill(7) } })], 'script-tree'],
      ['another internal key', [input(key, { extra: { tapInternalKey: keyOf(other, 'tr', 0).publicKey.subarray(1) } })], 'foreign-internal-key']
    ]
    for (const [name, inputs, detail] of cases) expect(refused(prepare(inputs, key.path, {}, [payment, change('tr')])), name).toEqual({ reason: 'unsupported', detail })
  })

  it('refuses a sighash the browser\'s own signer would not sign, on the signer\'s input only', () => {
    const key = keyOf(device, 'wpkh', 0)
    const foreign = input(keyOf(other, 'wpkh', 0), { fingerprint: other.master.fingerprint as number, sighashType: 2 })
    for (const type of [0, 2, 3, 0x81]) expect(refused(prepare([input(key, { sighashType: type })], key.path)), String(type)).toEqual({ reason: 'unsupported', detail: 'sighash' })
    expect(prepare([input(key, { sighashType: 1 }), foreign], key.path).ok).toBe(true)
    const taproot = keyOf(device, 'tr', 0)
    for (const type of [0, 1]) expect(prepare([input(taproot, { sighashType: type })], taproot.path, {}, [payment, change('tr')]).ok, String(type)).toBe(true)
    for (const type of [2, 3, 0x81]) expect(refused(prepare([input(taproot, { sighashType: type })], taproot.path, {}, [payment, change('tr')])), String(type)).toEqual({ reason: 'unsupported', detail: 'sighash' })
  })

  it('refuses an amount nothing proves, for a SegWit or legacy input, and takes a Taproot output as its own proof', () => {
    const key = keyOf(device, 'wpkh', 0)
    expect(refused(prepare([input(key, { noProof: true })], key.path))).toEqual({ reason: 'failed', detail: 'unproven-amount' })
    const legacy = keyOf(device, 'pkh', 0)
    expect(refused(prepare([input(legacy, { noProof: true })], legacy.path))).toEqual({ reason: 'failed', detail: 'nothing-to-sign' })
    const taproot = keyOf(device, 'tr', 0)
    expect(prepare([input(taproot)], taproot.path, {}, [payment, change('tr')]).ok).toBe(true)
  })

  it('names no device on an output that is not the change of the signer\'s own index', () => {
    const key = keyOf(device, 'wpkh', 0)
    const lyingOutput = { ...payment, key: keyOf(device, 'wpkh', 0) }
    const elsewhere = { ...change('wpkh', 4) }
    const prepared = prepare([input(key)], key.path, {}, [lyingOutput, elsewhere, change()])
    expect(prepared.ok).toBe(true)
    const tx = sentTx(prepared)
    // The first pays another party's script but names the signer's key, the second is the signer's own address at another index.
    expect(tx.getOutput(0).bip32Derivation).toBeUndefined()
    expect(tx.getOutput(1).bip32Derivation).toBeUndefined()
    expect(tx.getOutput(2).bip32Derivation[0][1].fingerprint).toBe(FINGERPRINT)
  })

  it('refuses the transaction a message is signed over as a payment, for a SegWit and a Taproot key', () => {
    // One output worth nothing that is a bare OP_RETURN, and an input worth nothing: a signature of it proves a message.
    const nothing = { script: Uint8Array.of(0x6a), amount: 0n }
    for (const kind of ['wpkh', 'tr'] as const) {
      const key = keyOf(device, kind, 0)
      expect(refused(prepare([input(key, { amount: 0n })], key.path, {}, [nothing])), kind).toEqual({ reason: 'unsupported', detail: 'message-proof' })
      // A payment that carries an empty data output, or burns its whole input into one, is not one.
      expect(prepare([input(key)], key.path, {}, [payment, nothing]).ok, kind).toBe(true)
      expect(prepare([input(key)], key.path, {}, [nothing]).ok, kind).toBe(true)
    }
  })

  it('refuses a request its path, scheme, request or index list says is not one it serves', () => {
    const key = keyOf(device, 'wpkh', 0)
    const bytes = buildPsbt([input(key)], [payment, change()]).bytes
    const ask = (over: Record<string, unknown>) => refused(prepareBtcPsbt(account, psbtRequest(key.path, bytes, over)))
    expect(ask({ scheme: 'ed25519' })).toEqual({ reason: 'unsupported', detail: 'scheme' })
    expect(ask({ scheme: 'secp256k1-schnorr' })).toEqual({ reason: 'path-not-served', detail: 'path' })
    expect(ask({ path: "m/84'/0'/1'/0/0" })).toEqual({ reason: 'path-not-served', detail: 'path' })
    expect(ask({ path: "m/84'/0'/0'" })).toEqual({ reason: 'path-not-served', detail: 'path' })
    expect(ask({ path: "m/84'/2'/0'/0/0" })).toEqual({ reason: 'path-not-served', detail: 'path' })
    expect(ask({ path: 7 })).toEqual({ reason: 'path-not-served', detail: 'path' })
    expect(refused(prepareBtcPsbt(account, psbtRequest(keyOf(device, 'tr', 0).path, bytes, { scheme: 'secp256k1-ecdsa' })))).toEqual({ reason: 'unsupported', detail: 'scheme-of-kind' })
    for (const ownIndexes of ['5', [-1], [2 ** 31], [1.5], Array.from({ length: 101 }, (_, at) => at), [5, 'x']]) expect(ask({ ownIndexes }), JSON.stringify(ownIndexes)).toEqual({ reason: 'path-not-served', detail: 'own-indexes' })
    expect(ask({ payload: new Uint8Array(30) })).toEqual({ reason: 'failed', detail: 'unreadable' })
    expect(ask({ payload: 'psbt' })).toEqual({ reason: 'failed', detail: 'unreadable' })
    expect(ask({ payload: new Uint8Array(262_145) })).toEqual({ reason: 'payload-too-large', detail: 'psbt-size' })
  })
})

describe('the paths of an account\'s Bitcoin addresses', () => {
  it('are five steps of a purpose, a coin type and an account, then a chain and an index', () => {
    expect(parseBtcPath("m/84'/0'/0'/0/5")).toEqual({ purpose: 84, kind: 'wpkh', coin: 0, account: 0, chain: 0, index: 5 })
    expect(parseBtcPath("m/86'/1'/0'/1/7")).toMatchObject({ kind: 'tr', coin: 1, chain: 1 })
    expect(parseBtcPath("m/49'/0'/0'/0/0")).toMatchObject({ kind: 'sh(wpkh)' })
    expect(parseBtcPath("m/44'/0'/0'/0/0")).toMatchObject({ kind: 'pkh' })
    for (const path of ["m/84'/0'/0'/0", "m/84'/0'/0'/0/5/1", "m/84'/0/0'/0/5", "m/84'/0'/0'/0'/5", "m/84'/0'/0'/0/5'", "m/44'/60'/0'/0/0", "m/84'/0'/0'/2/0", "m/84'/2'/0'/0/0", "m/45'/0'/0'/0/0", 'nonsense', undefined, 7]) {
      expect(parseBtcPath(path as string), String(path)).toBeNull()
    }
  })
})
