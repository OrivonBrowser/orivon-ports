import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createQrAccount } from '../site/account/account.js'
import { createBitcoinHandler } from '../site/account/btc-sign.js'
import { shownCbor } from '../site/account/device.js'
import { createOperate } from '../site/account/operate.js'
import { ECDSA } from '../site/account/key-list.js'
import { readPsbt } from '../site/account/psbt.js'
import { bytesToHex } from '../site/vendor/bitcoin.js'
import { browserAvailable, browserModule, NEEDS_BROWSER } from './support/browser.ts'
import { type KeyAt, buildPsbt, keyOf } from './support/psbt-builder.ts'
import { SoftKeystone, type Switches } from './soft-keystone/index.ts'
import { encode } from './soft-keystone/cbor.ts'
import { MAINNET, pairedAccount } from './support/qr-bitcoin.ts'
import { ABANDON_SEED, SoftwareDevice, seedOf } from './support/software-device.ts'

// A Bitcoin payment signed on a software Keystone through the host, between the browser's own Bitcoin Crypto (which writes the request and
// judges the answer) and the browser's own built-in signer (the answer it would give with the same seed). Each way a device can misbehave is
// a switch on the software device, and the host must refuse it: nothing a device answers wrongly is given to the browser.

const device = new SoftwareDevice(ABANDON_SEED)
const other = new SoftwareDevice(seedOf('another party'))
const OWNED = 100_000n
const pays = (key: KeyAt) => [{ script: key.script, amount: 60_000n }, { script: keyOf(device, key.kind, 0, 1).script, amount: 39_000n, key: keyOf(device, key.kind, 0, 1) }]

interface Asked { ok: boolean, reason?: string, kind?: string, keys?: Array<{ scheme: string, path: string }>, request?: any, carry?: unknown }
interface Modules {
  /** What the browser's Bitcoin Crypto answers to `prepare`: a request, or the keys it needs first. */
  createBtcAsk: (deps: Record<string, unknown>) => (op: unknown, from: unknown, keys: unknown[], about: unknown) => Promise<Asked>
  finishAsked: (op: unknown, carry: unknown, signature: Uint8Array, keys: unknown[]) => Promise<any>
  signBtcPayload: (request: unknown, signer: unknown) => { ok: boolean, signature?: Uint8Array, reason?: string }
  encodeAddress: (script: Uint8Array, network: string) => string | null
  checkPsbtAnswer: (sent: Uint8Array, owned: readonly Uint8Array[], answer: Uint8Array) => { ok: boolean, reason?: string }
}

const browser: Modules | undefined = browserAvailable
  ? {
      ...(await browserModule('packages/wallet/btc/ask.ts') as Pick<Modules, 'createBtcAsk'>),
      ...(await browserModule('packages/wallet/btc/finish.ts') as Pick<Modules, 'finishAsked'>),
      ...(await browserModule('packages/coin-lib/sign-payloads/btc.ts') as Pick<Modules, 'signBtcPayload'>),
      ...(await browserModule('packages/coin-lib/btc/btc-address.ts') as Pick<Modules, 'encodeAddress'>),
      ...(await browserModule('packages/coin-lib/btc/psbt-answer.ts') as Pick<Modules, 'checkPsbtAnswer'>)
    }
  : undefined
const modules = (): Modules => browser as Modules

/** The built-in signer of the browser, over the same seed, with the Schnorr randomness it uses when it is told one. */
const builtIn = { fingerprint: device.master.fingerprint as number, privateKeyAt: (path: string) => Uint8Array.from(device.node(path).privateKey as Uint8Array), auxRand: new Uint8Array(32) }

function rig (switches: Partial<Switches> = {}, ownIndexes: number[] = []) {
  const keystone = new SoftKeystone(ABANDON_SEED)
  Object.assign(keystone.switches, switches)
  const notes: Array<[string, string]> = []
  const { store, account } = pairedAccount(device)
  const operate = createOperate({ device: keystone, handlers: [createBitcoinHandler({ note: (reason, detail) => notes.push([reason, detail]) })] })
  const { protocol } = createQrAccount({ store, operate })
  const ask = modules().createBtcAsk({ getTransaction: async () => null })
  /** The keys the wallet asks the Account for on the Crypto's behalf, as it gives them. */
  const keysFor = (asked: ReadonlyArray<{ scheme: string, path: string }>): Array<{ scheme: string, path: string, publicKey: Uint8Array }> => asked.flatMap(({ scheme, path }) => {
    const key: any = protocol.accountGetKey({ depth: 0 }, account.id, { scheme, path })
    return key.ok === true ? [{ scheme, path, publicKey: key.publicKey as Uint8Array }] : []
  })
  /** The keys each request was made with, which `finish` is held to. */
  const held = new Map<unknown, ReturnType<typeof keysFor>>()
  /** The browser's Crypto as the wallet drives it: `prepare`, again with the keys it asks for, and `finish` over the answer and those keys. */
  const crypto = {
    prepare: async (operation: unknown, from: unknown) => {
      const about = { own: ownIndexes }
      let keys: ReturnType<typeof keysFor> = []
      let asked = await ask(operation, from, keys, about)
      for (let round = 0; asked.ok && asked.kind === 'keys' && round < 2; round += 1) {
        keys = keysFor(asked.keys ?? [])
        asked = await ask(operation, from, keys, about)
      }
      if (asked.ok) held.set(asked.carry, keysFor(asked.keys ?? []))
      return asked as any
    },
    finish: async (operation: unknown, carry: unknown, signature: Uint8Array): Promise<any> => await modules().finishAsked(operation, carry, signature, held.get(carry) ?? [])
  }
  const op = (psbt: Uint8Array) => ({ name: 'signTransaction', args: [psbt] })
  const source = (key: KeyAt) => ({ accountId: account.id, path: key.path, scheme: key.kind === 'tr' ? 'secp256k1-schnorr' : ECDSA, address: modules().encodeAddress(key.script, 'mainnet') })

  /** The browser's Crypto writes the request; the Account answers; the Crypto judges the answer. */
  async function run (psbt: Uint8Array, key: KeyAt) {
    const prepared = await crypto.prepare(op(psbt), source(key))
    if (!prepared.ok) throw new Error(`prepare refused: ${String(prepared.reason)}`)
    const answered: any = await protocol.accountOperate({ depth: 0 }, account.id, prepared.request)
    const finished = answered.ok === true ? await crypto.finish(op(psbt), prepared.carry, answered.signature) : undefined
    return { prepared, answered, finished, keystone, notes }
  }
  return { run, keystone, notes, account, crypto, op, source, protocol }
}

const spend = (key: KeyAt, extra: Record<string, unknown> = {}) => ({ key, amount: OWNED, ...extra })
const txHexOf = (finished: any): string => finished.result.txHex as string

describe('a Bitcoin payment signed on a software Keystone', () => {
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  it('gives, for native SegWit, the transaction the browser\'s own signer makes with the same seed, byte for byte', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const second = keyOf(device, 'wpkh', 0, 1)
    const built = buildPsbt([spend(key), spend(second)], pays(key))
    const { run, crypto, op } = rig()
    const { prepared, answered, finished } = await run(built.bytes, key)
    expect(answered).toMatchObject({ ok: true })
    expect(finished.ok).toBe(true)
    const own = modules().signBtcPayload(prepared.request, builtIn)
    expect(own.ok).toBe(true)
    const reference = await crypto.finish(op(built.bytes), prepared.carry, own.signature as Uint8Array)
    expect(reference.ok).toBe(true)
    expect(txHexOf(finished)).toBe(txHexOf(reference))
    expect(txHexOf(finished).length).toBeGreaterThan(200)
    // The answer is the browser's own PSBT with the signatures added, so what the browser reads is what its own signer would have given.
    expect(bytesToHex(answered.signature)).toBe(bytesToHex(own.signature as Uint8Array))
  })

  it('gives, for Taproot, a transaction the browser\'s Crypto accepts, and the same one when the device uses the randomness the built-in signer does', async () => {
    const key = keyOf(device, 'tr', 0)
    const built = buildPsbt([spend(key)], pays(key))
    const random = await rig().run(built.bytes, key)
    expect(random.finished.ok).toBe(true)
    expect(txHexOf(random.finished).length).toBeGreaterThan(150)
    const { run, crypto, op } = rig({ zeroAux: true })
    const fixed = await run(built.bytes, key)
    const own = modules().signBtcPayload(fixed.prepared.request, builtIn)
    const reference = await crypto.finish(op(built.bytes), fixed.prepared.carry, own.signature as Uint8Array)
    expect(txHexOf(fixed.finished)).toBe(txHexOf(reference))
  })

  it('signs a BIP-49 and a BIP-44 input and verifies it, which the browser refuses until it builds them: when that changes, this says so', async () => {
    for (const kind of ['sh(wpkh)', 'pkh'] as const) {
      const key = keyOf(device, kind, 0)
      const built = buildPsbt([spend(key)], [{ script: keyOf(device, 'wpkh', 3).script, amount: 90_000n }])
      const { keystone, account, protocol, source, crypto, op } = rig()
      // The browser's Crypto does not write a request for this path yet.
      expect((await crypto.prepare(op(built.bytes), source(key))).ok).toBe(false)
      const request = { scheme: ECDSA, path: key.path, payloadType: 'btc-psbt', payload: built.bytes, context: MAINNET }
      const answered: any = await protocol.accountOperate({ depth: 0 }, account.id, request)
      expect(answered, kind).toMatchObject({ ok: true })
      expect(keystone.psbts).toHaveLength(1)
      const result = readPsbt(answered.signature)
      expect(result?.extract().length, kind).toBeGreaterThan(100)
      // Nor would it take the answer: an input of this kind is one it builds none of.
      expect(modules().checkPsbtAnswer(built.bytes, [key.script], answered.signature), kind).toMatchObject({ ok: false, reason: 'unsupported-input' })
    }
  })

  it('leaves another party\'s input untouched in a transaction that spends it beside the person\'s own', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const theirs = keyOf(other, 'wpkh', 0)
    const built = buildPsbt([spend(key), { key: theirs, amount: 50_000n, fingerprint: other.master.fingerprint }], pays(key))
    const { run, keystone } = rig()
    const { answered, finished } = await run(built.bytes, key)
    expect(answered).toMatchObject({ ok: true })
    expect(finished.ok).toBe(true)
    // The device was never shown a key origin of the other input.
    const shown = readPsbt(keystone.psbts[0]?.psbt as Uint8Array)
    expect(shown?.getInput(1).bip32Derivation).toBeUndefined()
    expect(shown?.getInput(0).bip32Derivation?.[0]?.[1].fingerprint).toBe(device.master.fingerprint)
    // And the answer carries nothing on it: the PSBT is the browser's own, with that input as it was.
    const result = readPsbt(answered.signature)
    expect(result?.getInput(0).finalScriptWitness).toHaveLength(2)
    expect(result?.getInput(1).finalScriptWitness).toBeUndefined()
    expect(result?.getInput(1).partialSig).toBeUndefined()
    expect(result?.getInput(1).bip32Derivation?.[0]?.[1].fingerprint).toBe(other.master.fingerprint)
    // The device's fingerprint went to the device on the change output, and did not come back: the browser's own origin is the one answered.
    expect(shown?.getOutput(1).bip32Derivation?.[0]?.[1].fingerprint).toBe(device.master.fingerprint)
    expect(shown?.getOutput(0).bip32Derivation).toBeUndefined()
    expect(result?.getOutput(1).bip32Derivation?.[0]?.[1].fingerprint).toBe(0)
    expect(bytesToHex(answered.signature)).not.toContain(bytesToHex(Uint8Array.of(...new Uint8Array(new Uint32Array([device.master.fingerprint]).buffer).reverse(), 0x54, 0, 0, 0x80)))
    expect(finished.result.txHex).toBeNull()
  })

  it('signs the receive keys of the indexes the request names, and no other input of the account', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const built = buildPsbt([spend(key), spend(keyOf(device, 'wpkh', 5)), spend(keyOf(device, 'wpkh', 9))], pays(key))
    const { run, keystone } = rig({}, [5])
    const { prepared, answered } = await run(built.bytes, key)
    expect(prepared.request.ownIndexes).toEqual([5])
    expect(answered).toMatchObject({ ok: true })
    const shown = readPsbt(keystone.psbts[0]?.psbt as Uint8Array)
    expect([0, 1, 2].map((at) => shown?.getInput(at).bip32Derivation?.length)).toEqual([1, 1, undefined])
    const result = readPsbt(answered.signature)
    expect([0, 1, 2].map((at) => result?.getInput(at).finalScriptWitness?.length)).toEqual([2, 2, undefined])
  })

  describe('refuses a device that misbehaves, and gives the browser nothing of its answer', () => {
    const cases: Array<[string, Partial<Switches>, string, 'wpkh' | 'tr']> = [
      ['signs an input it was not asked to', { signUnasked: true }, 'answer-signed-unasked-input', 'wpkh'],
      ['changes an output', { changeOutput: true }, 'answer-altered', 'wpkh'],
      ['signs with SIGHASH_NONE', { sighashNone: true }, 'answer-sighash', 'wpkh'],
      ['answers a high-S signature', { highS: true }, 'answer-form', 'wpkh'],
      ['answers a signature over another digest', { badSignature: true }, 'answer-signature', 'wpkh'],
      ['signs with SIGHASH_NONE (Taproot)', { sighashNone: true }, 'answer-sighash', 'tr'],
      ['answers a signature over another digest (Taproot)', { badSignature: true }, 'answer-signature', 'tr'],
      ['leaves an input it was asked to sign unsigned', { dropSecond: true }, 'answer-input-unsigned', 'wpkh']
    ]
    for (const [name, switches, detail, kind] of cases) {
      it(`when it ${name}`, async () => {
        const key = keyOf(device, kind, 0)
        // Two inputs of the request's index, one more of the same account that the request does not name, and the device greedy enough to sign it.
        const built = buildPsbt([spend(key), spend(keyOf(device, kind, 0, 1)), spend(keyOf(device, kind, 7))], pays(key))
        const { run, notes } = rig(switches)
        const { answered, finished } = await run(built.bytes, key)
        expect(answered).toEqual({ ok: false, reason: 'failed' })
        expect(finished).toBeUndefined()
        expect(notes).toEqual([['failed', detail]])
      })
    }

    it('when the person rejects on the device, the Account says so', async () => {
      const key = keyOf(device, 'wpkh', 0)
      const { run, notes } = rig({ reject: true })
      const { answered } = await run(buildPsbt([spend(key)], pays(key)).bytes, key)
      expect(answered).toEqual({ ok: false, reason: 'rejected' })
      expect(notes).toEqual([['rejected', 'device-refused']])
    })
  })

  it('takes an answer finalized, and one under the version 2 name, as it takes the usual one', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const built = buildPsbt([spend(key)], pays(key))
    const usual = await rig().run(built.bytes, key)
    for (const switches of [{ finalize: true }, { answerType: 'psbt' }]) {
      const done = await rig(switches).run(built.bytes, key)
      expect(done.finished.ok, JSON.stringify(switches)).toBe(true)
      expect(txHexOf(done.finished)).toBe(txHexOf(usual.finished))
    }
  })

  it('asks no device when the request is one the browser\'s own signer would refuse', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const exchange = vi.fn()
    const { store, account } = pairedAccount(device)
    const { protocol } = createQrAccount({ store, operate: createOperate({ device: { exchange } }) })
    const request = (payload: Uint8Array) => ({ scheme: ECDSA, path: key.path, payloadType: 'btc-psbt', payload, context: MAINNET })
    expect(await protocol.accountOperate({ depth: 0 }, account.id, request(buildPsbt([spend(key, { sighashType: 2 })], pays(key)).bytes))).toEqual({ ok: false, reason: 'unsupported' })
    expect(await protocol.accountOperate({ depth: 0 }, account.id, request(buildPsbt([spend(key, { noProof: true })], pays(key)).bytes))).toEqual({ ok: false, reason: 'failed' })
    expect(await protocol.accountOperate({ depth: 0 }, account.id, request(new Uint8Array(40)))).toEqual({ ok: false, reason: 'failed' })
    expect(exchange).not.toHaveBeenCalled()
  })

  it('refuses a request too large to show as a code before it asks the device', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const inputs = Array.from({ length: 80 }, () => spend(key))
    const built = buildPsbt(inputs, pays(key))
    const { run, notes, keystone } = rig()
    const { answered } = await run(built.bytes, key)
    expect(answered).toEqual({ ok: false, reason: 'payload-too-large' })
    expect(notes).toEqual([['payload-too-large', 'request-size']])
    expect(keystone.psbts).toHaveLength(0)
  })

  it('has no time limit: it waits as long as the person takes, and answers when the device does', async () => {
    vi.useFakeTimers()
    try {
      const key = keyOf(device, 'wpkh', 0)
      const built = buildPsbt([spend(key)], pays(key))
      const keystone = new SoftKeystone(ABANDON_SEED)
      let release: () => void = () => {}
      const waiting = new Promise<void>((resolve) => { release = resolve })
      const slow = { exchange: async (shown: Parameters<typeof keystone.exchange>[0]) => { await waiting; return await keystone.exchange(shown) } }
      const { store, account } = pairedAccount(device)
      const { protocol } = createQrAccount({ store, operate: createOperate({ device: slow }) })
      let settled = false
      const pending = protocol.accountOperate({ depth: 0 }, account.id, { scheme: ECDSA, path: key.path, payloadType: 'btc-psbt', payload: built.bytes, context: MAINNET }).then((result: unknown) => { settled = true; return result })
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      expect(settled).toBe(false)
      release()
      expect(await pending).toMatchObject({ ok: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes the one slot every request takes: a second request while one is open is failed, and the first still finishes', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const built = buildPsbt([spend(key)], pays(key))
    let release: () => void = () => {}
    const { run, keystone } = rig({ wait: new Promise<void>((resolve) => { release = resolve }) })
    const first = run(built.bytes, key)
    await vi.waitFor(() => expect(keystone.psbts).toHaveLength(1))
    const second = await run(built.bytes, key)
    expect(second.answered).toEqual({ ok: false, reason: 'failed' })
    release()
    expect((await first).answered).toMatchObject({ ok: true })
  })

  it('hands the browser\'s signal to the device, and asks nothing once the call is over', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const built = buildPsbt([spend(key)], pays(key))
    const seen: unknown[] = []
    const keystone = new SoftKeystone(ABANDON_SEED)
    const spy = { exchange: async (shown: Parameters<typeof keystone.exchange>[0], options?: { signal?: AbortSignal }) => { seen.push(options?.signal); return await keystone.exchange(shown) } }
    const { store, account } = pairedAccount(device)
    const operate = createOperate({ device: spy })
    const request = { scheme: ECDSA, path: key.path, payloadType: 'btc-psbt', payload: built.bytes, context: MAINNET }
    const controller = new AbortController()
    expect(await operate({ signal: controller.signal }, store.account(account.id) as object, request)).toMatchObject({ ok: true })
    expect(seen).toEqual([controller.signal])
    controller.abort()
    expect(await operate({ signal: controller.signal }, store.account(account.id) as object, request)).toEqual({ ok: false, reason: 'failed' })
    expect(seen).toHaveLength(1)
  })

  it('shows the firmware\'s refusal as a no, and records its word: an origin that names its fingerprint at a key it cannot derive', async () => {
    const key = keyOf(device, 'wpkh', 0)
    const lying = buildPsbt([spend(key, { fingerprint: device.master.fingerprint as number })], pays(key))
    const keystone = new SoftKeystone(ABANDON_SEED)
    const wrong = keyOf(other, 'wpkh', 0)
    const tx = lying.tx
    tx.updateInput(0, { bip32Derivation: undefined }, true)
    tx.updateInput(0, { bip32Derivation: [[wrong.publicKey, { fingerprint: device.master.fingerprint, path: [0x80000054, 0x80000000, 0x80000000, 0, 0] }]] }, true)
    expect(await keystone.exchange(shownCbor('crypto-psbt', encode(tx.toPSBT(0))))).toEqual({ ok: false, reason: 'rejected' })
    expect(keystone.refusals).toEqual(['CannotDeriveAssociatedPublicKey'])
  })
})
