import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createQrAccount, TYPE } from '../site/account/account.js'
import { ECDSA, SCHNORR } from '../site/account/key-list.js'
import { readPairing } from '../site/account/pairing.js'
import { accountStore } from '../site/account/store.js'
import { createDecoder } from '../site/account/ur-codec.js'
import { browserAvailable, browserModule, NEEDS_BROWSER } from './support/browser.ts'
import { memoryStorage } from './support/memory-storage.ts'
import { ABANDON_SEED, SoftwareDevice } from './support/software-device.ts'

// This Account behind the browser's own proxy for an installed Account (`createIntegrationAccount`, the one the wallet talks to), with
// the declaration of orivon.json read by the browser's own manifest reader. The proxy refuses a path the declaration does not list before
// the host is asked, believes no key that is not a curve point, and holds the first key it reads for a path to every later answer: nothing
// here launches Electron, and the device is a seed in software that gives only its account-level keys.

const ORIGIN = 'https://qrwallet.example'
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const ETH = "m/44'/60'/0'"
const BTC = "m/84'/0'/0'"
const TAPROOT = "m/86'/0'/0'"
const device = new SoftwareDevice(ABANDON_SEED)

interface Provider {
  accountTypes: () => Promise<string[]>
  accountList: () => Promise<Array<Record<string, unknown>>>
  getAccountDescriptor: (id: string) => Promise<unknown>
  accountGetKey: (id: string, request: { scheme: string, path: string }) => Promise<{ ok: boolean, publicKey?: Uint8Array, reason?: string }>
}
interface BrowserModules {
  createIntegrationAccount: (deps: Record<string, unknown>) => Provider
  parseManifest: (text: string) => { ok: boolean, reason?: string, manifest: { integrations?: Array<{ type: string, descriptors: unknown[] }> } }
  derivePublicKey: (seed: Uint8Array, path: string) => Uint8Array
}

const modules = browserAvailable ? {
  ...(await browserModule<Pick<BrowserModules, 'createIntegrationAccount'>>('main/wallet/integration-account.ts')),
  ...(await browserModule<Pick<BrowserModules, 'parseManifest'>>('loader/manifest/manifest.ts')),
  ...(await browserModule<Pick<BrowserModules, 'derivePublicKey'>>('packages/coin-lib/keys/hd.ts'))
} as BrowserModules : undefined

function declaration (): { type: string, descriptors: unknown[] } {
  const read = (modules as BrowserModules).parseManifest(readFileSync(new URL('../orivon.json', import.meta.url), 'utf8'))
  if (!read.ok) throw new Error(`the manifest is not accepted: ${String(read.reason)}`)
  const [first] = read.manifest.integrations ?? []
  if (first?.type !== 'account') throw new Error('the manifest does not declare an Account')
  return first
}

function pair (code: string): ReturnType<typeof readPairing> {
  const decoder = createDecoder()
  decoder.receive(code)
  const { type, cbor } = decoder.state() as { type: string, cbor: Uint8Array }
  return readPairing({ type, cbor })
}

function rig (paths: string[] = [ETH, BTC, TAPROOT]) {
  const browser = modules as BrowserModules
  const store = accountStore(memoryStorage())
  const account = createQrAccount({ store })
  const protocol = account.protocol as Record<string, (...args: unknown[]) => unknown>
  const strike = vi.fn()
  const calls: string[] = []
  const held = new Map<string, Uint8Array>()
  const entry = { id: `${ORIGIN}#qr-wallet`, principal: `integration:${ORIGIN}#qr-wallet`, type: 'account', key: 'account', origin: ORIGIN, builtIn: false, name: 'QR Wallet', scope: 'browser', state: 'on', order: 0, declaration: declaration(), installedAt: 1 }
  const provider = browser.createIntegrationAccount({
    entry: () => entry,
    call: async (fn: string, args: unknown[]) => {
      calls.push(fn)
      return await protocol[fn]?.({ depth: 0, deadlineAt: Date.now() + 60_000, signal: new AbortController().signal }, ...args)
    },
    strike,
    pins: { get: (name: string) => held.get(name), put: (name: string, key: Uint8Array) => { if (!held.has(name)) held.set(name, key); return true } }
  })
  const added = paths.length > 0 ? store.add(pair(device.multiAccountsCode(paths))).account : undefined
  return { provider, store, account, strike, calls, held, id: added?.id as string, key: (path: string): string => hex(browser.derivePublicKey(ABANDON_SEED, path)) }
}

describe('the QR Wallet behind the wallet\'s proxy', () => {
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  it('lists the paired device in the shape the proxy accepts, with the registry\'s origin, and holds the declaration\'s own descriptors for it', async () => {
    const { provider, store, strike } = rig([])
    expect(await provider.accountTypes()).toEqual([TYPE])
    expect(await provider.accountList()).toEqual([])
    const added = store.add(pair(device.multiAccountsCode([ETH]))).account
    expect(await provider.accountList()).toEqual([{ id: added.id, providerOrigin: ORIGIN, type: TYPE, label: `QR signer ${device.fingerprint}`, createdAt: added.createdAt, backedUp: true, state: 'ready' }])
    expect(await provider.getAccountDescriptor(added.id)).toEqual(declaration().descriptors)
    expect(strike).not.toHaveBeenCalled()
  })

  it('reads a key at once from the stored account-level key, holds the first answer for the path, and answers the same key again', async () => {
    const { provider, held, calls, strike, id, key } = rig()
    const path = "m/44'/60'/0'/0/0"
    const first = await provider.accountGetKey(id, { scheme: ECDSA, path })
    expect(first).toMatchObject({ ok: true })
    expect(hex(first.publicKey as Uint8Array)).toBe(key(path))
    expect(hex(held.get(`${id}\n${ECDSA}\n${path}`) as Uint8Array)).toBe(key(path))
    expect(hex((await provider.accountGetKey(id, { scheme: ECDSA, path })).publicKey as Uint8Array)).toBe(key(path))
    expect(calls).toEqual(['accountGetKey', 'accountGetKey'])
    expect(strike).not.toHaveBeenCalled()
  })

  it('serves the account\'s own key, every key below it by unhardened steps, and each Bitcoin account the device gave', async () => {
    const { provider, id, key, strike } = rig()
    for (const path of ["m/44'/60'/0'/0/0", "m/44'/60'/0'/0/19", "m/44'/60'/0'/1", "m/84'/0'/0'/0/0", "m/84'/0'/0'/1/5", "m/86'/0'/0'/0/1", "m/44'/60'/0'/0/2147483647"]) {
      const answer = await provider.accountGetKey(id, { scheme: ECDSA, path })
      expect(answer.ok, path).toBe(true)
      expect(hex(answer.publicKey as Uint8Array), path).toBe(key(path))
    }
    expect(strike).not.toHaveBeenCalled()
  })

  it('answers a Taproot path as the x-only key of the curve point, which the proxy accepts for Schnorr', async () => {
    const { provider, id, key, strike } = rig()
    const path = "m/86'/0'/0'/0/0"
    const answer = await provider.accountGetKey(id, { scheme: SCHNORR, path })
    expect(answer.ok).toBe(true)
    expect(answer.publicKey).toHaveLength(32)
    expect(hex(answer.publicKey as Uint8Array)).toBe(key(path).slice(2))
    expect(hex(answer.publicKey as Uint8Array)).toBe('cc8a4bc64d897bddc5fbc2f670f7a8ba0b386779106cf1223c6fc5d7cd6fc115')
    expect(await provider.accountGetKey(id, { scheme: SCHNORR, path: "m/84'/0'/0'/0/0" })).toEqual({ ok: false, reason: 'path-not-served' })
    expect(strike).not.toHaveBeenCalled()
  })

  it('refuses a path outside the descriptors before the host is asked, as the host would by itself', async () => {
    const { provider, account, calls, id, strike } = rig()
    const outside = ["m/44'/60'/1'/0/0", "m/84'/2'/0'/0/0", "m/44'/60'/0'/0/2147483648", "m/44'/60'/0'/0/00", "m/45'/0'/0'/0/0", "m/44'/60'/0'/0'/0", "m/44'/60'/0'/0/0/0", 'm', "m/44'/501'/0'/0/0", '']
    for (const path of outside) {
      expect(await provider.accountGetKey(id, { scheme: ECDSA, path }), path).toEqual({ ok: false, reason: 'path-not-served' })
      expect(account.protocol.accountGetKey({}, id, { scheme: ECDSA, path }), path).toEqual({ ok: false, reason: 'path-not-served' })
    }
    expect(await provider.accountGetKey(id, { scheme: 'ed25519', path: "m/44'/60'/0'/0/0" })).toEqual({ ok: false, reason: 'unsupported' })
    expect(calls).toEqual([])
    expect(strike).not.toHaveBeenCalled()
  })

  it('refuses a path of the lists whose account-level key the device did not give, with no key invented', async () => {
    const { provider, calls, id, strike } = rig([ETH])
    for (const path of ["m/84'/0'/0'/0/0", "m/49'/0'/0'/0/0", "m/86'/1'/0'/0/0", "m/44'/0'/0'/0/0"]) expect(await provider.accountGetKey(id, { scheme: ECDSA, path }), path).toEqual({ ok: false, reason: 'path-not-served' })
    expect(await provider.accountGetKey(id, { scheme: SCHNORR, path: "m/86'/0'/0'/0/0" })).toEqual({ ok: false, reason: 'path-not-served' })
    expect(calls).toHaveLength(5)
    expect(strike).not.toHaveBeenCalled()
  })

  it('answers an account that is not paired as unknown, and never asks the host about a name that is no id', async () => {
    const { provider, calls, strike } = rig()
    expect(await provider.accountGetKey('nobody-0000', { scheme: ECDSA, path: "m/44'/60'/0'/0/0" })).toEqual({ ok: false, reason: 'unknown-account' })
    expect(calls).toEqual(['accountGetKey'])
    expect(await provider.accountGetKey('../etc/passwd', { scheme: ECDSA, path: "m/44'/60'/0'/0/0" })).toEqual({ ok: false, reason: 'unknown-account' })
    expect(calls).toHaveLength(1)
    expect(strike).not.toHaveBeenCalled()
  })

  it('keeps one account, and the key already read for a path, when the same device is paired again from another code', async () => {
    const { provider, store, held, id, strike } = rig()
    const path = "m/84'/0'/0'/0/0"
    const first = (await provider.accountGetKey(id, { scheme: ECDSA, path })).publicKey as Uint8Array
    store.add(pair(device.accountCode([[BTC, ['wpkh']], ["m/49'/0'/0'", ['sh', 'wpkh']]])))
    expect(store.accounts()).toHaveLength(1)
    expect(hex((await provider.accountGetKey(id, { scheme: ECDSA, path })).publicKey as Uint8Array)).toBe(hex(first))
    expect(held.size).toBe(1)
    expect(strike).not.toHaveBeenCalled()
  })
})
