import { beforeEach, describe, expect, it } from 'vitest'
import { createQrAccount } from '../site/account/account.js'
import { createBip322Handler, messageHash, prepareBip322, toSignTransaction, toSpend } from '../site/account/btc-bip322.js'
import { shownCode } from '../site/account/device.js'
import { createOperate } from '../site/account/operate.js'
import { readPsbt } from '../site/account/psbt.js'
import { RawTx, RawWitness, WIF, NETWORK, base64, bytesToHex, secp256k1, sha256 } from '../site/vendor/bitcoin.js'
import { browserAvailable, browserModule, NEEDS_BROWSER } from './support/browser.ts'
import { P2TR, P2WPKH, TX_HASHES } from './support/bip322-vectors.ts'
import { type KeyAt, keyOf } from './support/psbt-builder.ts'
import { addressOf, frame, leafAccount, messageRequest, text, VectorKeystone } from './support/qr-message.ts'
import { pairedAccount } from './support/qr-bitcoin.ts'
import { ABANDON_SEED, SoftwareDevice, seedOf } from './support/software-device.ts'
import { SoftKeystone, type Switches } from './soft-keystone/index.ts'

// A BIP-322 message signed on a software Keystone: the PSBT of the `to_sign` transaction is what the device is shown, and its answer is
// held to the rules every Bitcoin answer is held to. The virtual transactions are BIP-322's own published ones, and so are the signatures
// the vector keys give; the answers are also accepted by the browser's own verifier, which is the one that decides.

const device = new SoftwareDevice(ABANDON_SEED)
const HELLO = 'Hello World'
const hash256 = (bytes: Uint8Array): string => bytesToHex(sha256(sha256(bytes)).reverse())

/** The key a published vector names, as the account and the device that hold it. */
function vectorKey (wif: string) {
  const privateKey = WIF(NETWORK).decode(wif) as Uint8Array
  return { privateKey, publicKey: secp256k1.getPublicKey(privateKey, true) as Uint8Array }
}

/** The Account over a seed's own keys and a software Keystone of that seed, with a record of what the host told its problem report. */
function rig (switches: Partial<Switches> = {}) {
  const keystone = new SoftKeystone(ABANDON_SEED)
  Object.assign(keystone.switches, switches)
  const notes: Array<[string, string]> = []
  const { store, account } = pairedAccount(device)
  const operate = createOperate({ device: keystone, handlers: [createBip322Handler({ note: (reason, detail) => notes.push([reason, detail]) })] })
  const { protocol } = createQrAccount({ store, operate })
  const ask = async (path: string, payload: Uint8Array, over: Record<string, unknown> = {}): Promise<any> => await protocol.accountOperate({ depth: 0 }, account.id, messageRequest('btc-bip322', path, payload, over))
  /** The request for `key`'s own address and `message`. */
  const forKey = async (key: KeyAt, message: string = HELLO, over: Record<string, unknown> = {}): Promise<any> => await ask(key.path, frame(addressOf(key.kind, key.publicKey), message), over)
  return { keystone, notes, account, ask, forKey, protocol }
}

describe('the virtual transactions of BIP-322', () => {
  it('give the message hash and the ids of to_spend and to_sign that BIP-322 publishes, for each of its messages', () => {
    for (const vector of TX_HASHES) {
      const key = vectorKey(P2WPKH[0]?.key as string)
      const path = "m/84'/0'/0'/0/0"
      const account = leafAccount(device, [{ path, publicKey: key.publicKey }])
      const prepared: any = prepareBip322(account, messageRequest('btc-bip322', path, frame(vector.address, vector.message)))
      expect(prepared.ok, vector.message).toBe(true)
      expect(bytesToHex(messageHash(text(vector.message))), 'message hash').toBe(vector.messageHash)
      const { script } = prepared.signs[0]
      expect(hash256(RawTx.encode(toSpend(script, text(vector.message)))), 'to_spend').toBe(vector.toSpendTxid)
      expect(hash256(toSignTransaction(script, text(vector.message)).toBytes(true, false)), 'to_sign').toBe(vector.toSignTxid)
    }
  })
})

describe('a message signed with a key a published vector names', () => {
  it('gives for P2WPKH the simple signature BIP-322 publishes, for each message', async () => {
    const vector = vectorKey(P2WPKH[0]?.key as string)
    const path = "m/84'/0'/0'/0/0"
    const keystone = new VectorKeystone(seedOf('a vector'), vector, [path])
    const operate = createOperate({ device: keystone, handlers: [createBip322Handler()] })
    const account = leafAccount(keystone, [{ path, publicKey: vector.publicKey }])
    for (const row of P2WPKH) {
      expect(addressOf('wpkh', vector.publicKey)).toBe(row.address)
      const answered: any = await operate({}, account, messageRequest('btc-bip322', path, frame(row.address, row.message)))
      expect(answered, row.message).toMatchObject({ ok: true })
      // The second signature of each row is the plain RFC 6979 one, which is what a signer that does not grind for a short r gives.
      expect(`smp${base64.encode(answered.signature)}`, row.message).toBe(row.signatures[1])
      expect(RawWitness.decode(answered.signature)).toHaveLength(2)
    }
    expect(keystone.asked).toBe(P2WPKH.length)
  })

  it('gives for Taproot a 64-byte key-path signature under the key the address commits to', async () => {
    const vector = vectorKey(P2TR.key)
    const path = "m/86'/0'/0'/0/0"
    expect(addressOf('tr', vector.publicKey)).toBe(P2TR.address)
    const keystone = new VectorKeystone(seedOf('a vector'), vector, [path])
    const operate = createOperate({ device: keystone, handlers: [createBip322Handler()] })
    const answered: any = await operate({}, leafAccount(keystone, [{ path, publicKey: vector.publicKey }]), messageRequest('btc-bip322', path, frame(P2TR.address, P2TR.message)))
    expect(answered).toMatchObject({ ok: true })
    const stack = RawWitness.decode(answered.signature)
    expect(stack).toHaveLength(1)
    expect(stack[0]).toHaveLength(64)
    expect(bytesToHex(stack[0])).not.toBe(bytesToHex(RawWitness.decode(base64.decode(P2TR.signatures[0] as string))[0]))
  })
})

describe('what the device is shown', () => {
  it('is the to_sign PSBT with the device\'s fingerprint and the key\'s path on its one input, and no other key', async () => {
    const key = keyOf(device, 'wpkh', 3)
    const { keystone, forKey } = rig()
    expect(await forKey(key, 'Hello World')).toMatchObject({ ok: true })
    expect(keystone.asked).toBe(1)
    const [seen] = keystone.psbts
    const tx: any = readPsbt(seen?.psbt as Uint8Array)
    expect(tx.inputsLength).toBe(1)
    expect(tx.outputsLength).toBe(1)
    const [[publicKey, origin]] = tx.getInput(0).bip32Derivation
    expect(bytesToHex(publicKey)).toBe(bytesToHex(key.publicKey))
    expect(origin.fingerprint).toBe(device.master.fingerprint)
    expect(origin.path).toEqual([0x80000000 + 84, 0x80000000, 0x80000000, 0, 3])
    expect(tx.getInput(0).witnessUtxo).toMatchObject({ amount: 0n })
    expect(tx.getOutput(0).amount).toBe(0n)
    expect(tx.getOutput(0).script).toEqual(Uint8Array.of(0x6a))
    expect(hash256(tx.toBytes(true, false))).toBe(hash256(toSignTransaction(key.script, text('Hello World')).toBytes(true, false)))
  })

  it('names the internal key of a Taproot address, and the answer is the one key-path signature', async () => {
    const key = keyOf(device, 'tr', 2)
    const { keystone, forKey } = rig()
    const answered = await forKey(key, 'Hello World')
    expect(answered).toMatchObject({ ok: true })
    const tx: any = readPsbt(keystone.psbts[0]?.psbt as Uint8Array)
    expect(bytesToHex(tx.getInput(0).tapInternalKey)).toBe(bytesToHex(key.publicKey.subarray(1)))
    expect(tx.getInput(0).tapBip32Derivation[0][1].der.fingerprint).toBe(device.master.fingerprint)
    expect(RawWitness.decode(answered.signature)).toHaveLength(1)
  })

  it('is a code of a few parts the device reads, whatever the message: the message is hashed into the transaction, never carried', () => {
    const key = keyOf(device, 'wpkh', 0)
    const { account } = pairedAccount(device)
    const sizes = [HELLO, 'x'.repeat(60_000)].map((message) => {
      const prepared: any = prepareBip322(account, messageRequest('btc-bip322', key.path, frame(addressOf('wpkh', key.publicKey), message)))
      expect(prepared.ok).toBe(true)
      const shown = shownCode(prepared.item)
      expect(shown.type).toBe('crypto-psbt')
      expect(shown.partCount).toBeLessThan(8)
      return prepared.sent.length
    })
    expect(sizes[1]).toBe(sizes[0])
  })
})

describe('what is refused before the device is asked', () => {
  const key = keyOf(device, 'wpkh', 0)
  const mine = addressOf('wpkh', key.publicKey)
  const mineTr = addressOf('tr', keyOf(device, 'tr', 0).publicKey)
  const testnet = addressOf('wpkh', keyOf(device, 'wpkh', 0, 0, 1).publicKey, 'test')
  const cases: Array<[string, string, string, string, Uint8Array, Record<string, unknown>?]> = [
    ['a payload with no line feed', 'failed', 'unreadable', key.path, new Uint8Array(40)],
    ['a payload with no address', 'failed', 'unreadable', key.path, Uint8Array.from([0x0a, ...text('Hello')])],
    ['an address that is none', 'failed', 'unreadable', key.path, frame('not an address', HELLO)],
    ['an address of ten thousand characters', 'failed', 'unreadable', key.path, frame('1'.repeat(10_000), HELLO)],
    ['an address that is not text', 'failed', 'unreadable', key.path, Uint8Array.from([0xff, 0xfe, 0x0a])],
    ['a message over 64 KiB', 'failed', 'unreadable', key.path, frame(mine, new Uint8Array(65_537))],
    ['a P2PKH address, which BIP-322 simple does not sign', 'unsupported', 'address-kind', "m/44'/0'/0'/0/0", frame(addressOf('pkh', keyOf(device, 'pkh', 0).publicKey), HELLO)],
    ['a P2SH address', 'unsupported', 'address-kind', "m/49'/0'/0'/0/0", frame(addressOf('sh(wpkh)', keyOf(device, 'sh(wpkh)', 0).publicKey), HELLO)],
    ['a P2WSH address', 'unsupported', 'address-kind', key.path, frame('bc1qp0ahvfh83088w49k405szqgg4f3pptr7p2g06tdxfjcd40z4lh4q95lsz9', HELLO)],
    ['another scheme than the two of Bitcoin', 'unsupported', 'scheme', key.path, frame(mine, HELLO), { scheme: 'ed25519' }],
    ['a Taproot address with the ECDSA scheme', 'unsupported', 'scheme-of-kind', "m/86'/0'/0'/0/0", frame(mineTr, HELLO), { scheme: 'secp256k1-ecdsa' }],
    ['a SegWit address with the Schnorr scheme', 'path-not-served', 'path', key.path, frame(mine, HELLO), { scheme: 'secp256k1-schnorr' }],
    ['a path that is not a Bitcoin address\'s', 'path-not-served', 'path', "m/44'/60'/0'/0/0", frame(mine, HELLO)],
    ['an address of the path\'s kind but another index', 'path-not-served', 'address-not-key', key.path, frame(addressOf('wpkh', keyOf(device, 'wpkh', 1).publicKey), HELLO)],
    ['a SegWit address at a BIP-49 path', 'path-not-served', 'address-not-key', "m/49'/0'/0'/0/0", frame(mine, HELLO)],
    ['a main network address at a test network path', 'path-not-served', 'network', "m/84'/1'/0'/0/0", frame(mine, HELLO)],
    ['a test network address at a main network path', 'path-not-served', 'network', key.path, frame(testnet, HELLO)]
  ]
  for (const [name, reason, detail, path, payload, over] of cases) {
    it(`answers ${reason} for ${name}`, async () => {
      const { keystone, ask, notes } = rig()
      expect(await ask(path, payload, over)).toEqual({ ok: false, reason })
      expect(notes).toEqual([[reason, detail]])
      expect(keystone.asked).toBe(0)
    })
  }
})

describe('an account that holds no key for the path', () => {
  it('answers path-not-served and asks nothing, whatever the address says', () => {
    const key = keyOf(device, 'wpkh', 0)
    const { account } = pairedAccount(device, ["m/44'/60'/0'", "m/86'/0'/0'"])
    expect(prepareBip322(account, messageRequest('btc-bip322', key.path, frame(addressOf('wpkh', key.publicKey), HELLO)))).toEqual({ ok: false, reason: 'path-not-served', detail: 'key' })
  })
})

describe('what a device may answer, and the host refuses', () => {
  const key = keyOf(device, 'wpkh', 0)
  const taproot = keyOf(device, 'tr', 0)

  it('refuses a signature over another digest, a high S, and a sighash other than ALL, by the rule of each', async () => {
    const rules: Array<[Partial<Switches>, string]> = [[{ badSignature: true }, 'answer-signature'], [{ highS: true }, 'answer-form'], [{ sighashNone: true }, 'answer-sighash']]
    for (const [switches, detail] of rules) {
      const { forKey, notes } = rig(switches)
      expect(await forKey(key), detail).toEqual({ ok: false, reason: 'failed' })
      expect(notes, detail).toEqual([['failed', detail]])
    }
    const { forKey, notes } = rig({ badSignature: true })
    expect(await forKey(taproot)).toEqual({ ok: false, reason: 'failed' })
    expect(notes).toEqual([['failed', 'answer-signature']])
  })

  it('refuses the PSBT of another message, which a device could sign for a request it was not shown', async () => {
    const { keystone, account } = rig()
    const operate = createOperate({ device: { exchange: async () => await keystone.exchange(shownFor(account, 'another message')) } as any, handlers: [createBip322Handler()] })
    const answered = await operate({}, account, messageRequest('btc-bip322', key.path, frame(addressOf('wpkh', key.publicKey), HELLO)))
    expect(answered).toEqual({ ok: false, reason: 'failed' })
    expect(keystone.asked).toBe(1)
  })

  it('refuses a device that answers a code of another kind', async () => {
    const { forKey, notes } = rig({ answerType: 'crypto-account' })
    expect(await forKey(key)).toEqual({ ok: false, reason: 'failed' })
    expect(notes).toEqual([['failed', 'answer-code']])
  })

  it('takes the answer of a device that finalizes, one that answers under the version 2 name, and one that shows many parts', async () => {
    for (const switches of [{ finalize: true }, { answerFragment: 40 }, { answerType: 'psbt' }] as Array<Partial<Switches>>) {
      const { forKey } = rig(switches)
      expect(await forKey(key), JSON.stringify(switches)).toMatchObject({ ok: true })
      expect(await forKey(taproot), JSON.stringify(switches)).toMatchObject({ ok: true })
    }
  })

  it('answers rejected when the person says no, and failed when the device refuses what it was shown', async () => {
    expect(await rig({ reject: true }).forKey(key)).toEqual({ ok: false, reason: 'rejected' })
    const stranger = new SoftKeystone(seedOf('another party'))
    const { account } = pairedAccount(device)
    const operate = createOperate({ device: stranger, handlers: [createBip322Handler()] })
    expect(await operate({}, account, messageRequest('btc-bip322', key.path, frame(addressOf('wpkh', key.publicKey), HELLO)))).toEqual({ ok: false, reason: 'rejected' })
    expect(stranger.refusals).toEqual(['NoInputToSign'])
  })

  function shownFor (account: any, message: string) {
    const prepared: any = prepareBip322(account, messageRequest('btc-bip322', key.path, frame(addressOf('wpkh', key.publicKey), message)))
    return shownCode(prepared.item)
  }
})

describe('through the browser\'s own Bitcoin Crypto', () => {
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  async function browser () {
    return {
      ...(await browserModule<any>('packages/wallet/btc/crypto.ts')),
      ...(await browserModule<any>('packages/coin-lib/btc/bip322.ts')),
      ...(await browserModule<any>('packages/coin-lib/btc/btc-address.ts')),
      ...(await browserModule<any>('packages/coin-lib/sign-payloads/btc.ts'))
    }
  }

  /** The browser's Crypto writes the request, the Account answers it, and the Crypto judges the answer. */
  async function through (key: KeyAt, message: string) {
    const modules = await browser()
    const { protocol, account, keystone, notes } = rig()
    const crypto = modules.createBtcCrypto({ getTransaction: async () => null })
    const source = { accountId: account.id, path: key.path, scheme: key.kind === 'tr' ? 'secp256k1-schnorr' : 'secp256k1-ecdsa', address: addressOf(key.kind, key.publicKey) }
    const op = { name: 'signMessage', args: [message] }
    const prepared = await crypto.prepare(op, source)
    expect(prepared.ok, JSON.stringify(prepared)).toBe(true)
    const answered: any = await protocol.accountOperate({ depth: 0 }, account.id, prepared.request)
    const finished = answered.ok === true ? await crypto.finish(op, prepared.carry, answered.signature) : undefined
    return { modules, prepared, answered, finished, keystone, notes, source }
  }

  it('gives for P2WPKH what the browser\'s own signer gives with the same seed, byte for byte, and what its verifier accepts', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const { modules, prepared, answered, finished, source } = await through(key, HELLO)
    expect(finished.ok).toBe(true)
    expect(modules.verifySimple(source.address, text(HELLO), finished.result)).toBe(true)
    const own = modules.signBtcPayload(prepared.request, { fingerprint: device.master.fingerprint, privateKeyAt: (path: string) => Uint8Array.from(device.node(path).privateKey), auxRand: new Uint8Array(32) })
    expect(own.ok).toBe(true)
    // The browser's signer grinds nothing, and the device signs with RFC 6979 too: the same witness.
    expect(bytesToHex(answered.signature)).toBe(bytesToHex(own.signature))
  })

  it('gives for Taproot a signature the browser\'s verifier accepts for the address, and refuses it for another message', async () => {
    const key = keyOf(device, 'tr', 0)
    const { modules, finished, answered, source } = await through(key, 'a message for a Taproot address')
    expect(finished.ok).toBe(true)
    expect(modules.verifySimple(source.address, text('a message for a Taproot address'), finished.result)).toBe(true)
    expect(modules.verifySimple(source.address, text('another message'), answered.signature)).toBe(false)
  })

  it('accepts the signatures BIP-322 publishes, which is what the vectors of this folder are held to', async () => {
    const modules = await browser()
    for (const row of [...P2WPKH, P2TR]) for (const signature of row.signatures) expect(modules.verifySimple(row.address, text(row.message), signature), row.message).toBe(true)
  })

  it('has the browser refuse what the host would, so that the two agree on a message of an address that is not the key\'s', async () => {
    const modules = await browser()
    const key = keyOf(device, 'wpkh', 0)
    const { forKey } = rig()
    const answered = await forKey(key, HELLO)
    expect(answered.ok).toBe(true)
    expect(modules.verifySimple(addressOf('wpkh', keyOf(device, 'wpkh', 1).publicKey), text(HELLO), answered.signature)).toBe(false)
  })
})

describe('the answer is the witness of the signed input, and nothing the device added', () => {
  it('is two items for P2WPKH, the signature with its sighash byte and the compressed key, and one for Taproot', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const { forKey } = rig()
    const [signature, publicKey] = RawWitness.decode((await forKey(key)).signature) as Uint8Array[]
    expect(signature?.[signature.length - 1]).toBe(1)
    expect(bytesToHex(publicKey as Uint8Array)).toBe(bytesToHex(key.publicKey))
    expect(secp256k1.Signature.fromDER((signature as Uint8Array).subarray(0, -1)).hasHighS()).toBe(false)
    expect(RawWitness.decode((await forKey(keyOf(device, 'tr', 0))).signature)).toHaveLength(1)
  })
})
