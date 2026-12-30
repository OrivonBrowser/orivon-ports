// The rig of the Ethereum signing tests: a software Keystone paired as an account, the Account behind the host's `createOperate`, and, when
// the browser is available, the browser's own proxy for an installed Account and its own Ethereum Crypto on top of it. The device is a
// seed in software; the browser's code is the checkout `ORIVON_MVP_ROOT` names.
import { readFileSync } from 'node:fs'
import { vi } from 'vitest'
import { createQrAccount } from '../../site/account/account.js'
import { createBip137Handler } from '../../site/account/btc-bip137.js'
import { createBip322Handler } from '../../site/account/btc-bip322.js'
import { createBitcoinHandler } from '../../site/account/btc-sign.js'
import { createEthBatcher } from '../../site/account/eth-batch.js'
import { createEthHandler } from '../../site/account/eth-sign.js'
import { ECDSA } from '../../site/account/key-list.js'
import { createOperate } from '../../site/account/operate.js'
import { readPairing } from '../../site/account/pairing.js'
import { accountStore } from '../../site/account/store.js'
import { createDecoder } from '../../site/account/ur-codec.js'
import { SoftKeystone } from '../soft-keystone/index.ts'
import { browserAvailable, browserModule } from './browser.ts'
import { memoryStorage } from './memory-storage.ts'
import { ABANDON_SEED } from './software-device.ts'

export const ORIGIN = 'https://qrwallet.example'
export const ETH_PATH = "m/44'/60'/0'"
export const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')

interface Provider {
  accountList: () => Promise<Array<Record<string, unknown>>>
  accountGetKey: (id: string, request: { scheme: string, path: string }) => Promise<{ ok: boolean, publicKey?: Uint8Array, reason?: string }>
  accountOperate: (id: string, request: Record<string, unknown>, scope?: unknown) => Promise<{ ok: boolean, signature?: Uint8Array, reason?: string }>
  accountOperateMany: (id: string, requests: Array<Record<string, unknown>>, scope?: unknown) => Promise<{ ok: boolean, signatures?: Uint8Array[], reason?: string }>
}

export interface BrowserCrypto {
  prepare: (operation: { name: string, args: unknown[] }, from: Record<string, string>) => Promise<{ ok: boolean, reason?: string, request: Record<string, any>, carry?: unknown }>
  finish: (operation: { name: string, args: unknown[] }, carry: unknown, signature: Uint8Array) => Promise<{ ok: boolean, reason?: string, result?: any }>
  addressFromKey: (publicKey: Uint8Array, request: { path: string }) => Promise<string | null>
}

/** The browser's modules the Ethereum tests use, or undefined when this run has no browser. */
export const browser = browserAvailable
  ? {
      ...(await browserModule<{ createIntegrationAccount: (deps: Record<string, unknown>) => Provider }>('main/wallet/integration-account.ts')),
      ...(await browserModule<{ parseManifest: (text: string) => { ok: boolean, reason?: string, manifest: { integrations?: Array<{ type: string, descriptors: unknown[] }> } } }>('loader/manifest/manifest.ts')),
      ...(await browserModule<{ createEthCrypto: (deps: { net: (fn: string, args: unknown[]) => Promise<unknown> }) => BrowserCrypto }>('packages/wallet/eth/crypto.ts')),
      ...(await browserModule<{ ethDigest: (type: string, payload: Uint8Array) => Uint8Array | null, ethPayload: (type: string, body: Uint8Array) => Uint8Array }>('packages/coin-lib/sign-payloads/eth.ts')),
      ...(await browserModule<{ signEthPayload: (type: string, payload: Uint8Array, privateKey: Uint8Array) => Uint8Array | null }>('packages/coin-lib/sign-payloads/eth-sign.ts')),
      ...(await browserModule<{ parseUnsignedTransaction: (body: Uint8Array) => { chainId: bigint } | null }>('packages/coin-lib/sign-payloads/eth-transaction.ts')),
      ...(await browserModule<{ readTypedData: (body: Uint8Array) => { digest: Uint8Array, data: { types: ReadonlyMap<string, ReadonlyArray<{ name: string, type: string }>> } } | null }>('packages/coin-lib/sign-payloads/eth-typed-data.ts'))
    }
  : undefined

function declaration (): { type: string, descriptors: unknown[] } {
  const read = browser?.parseManifest(readFileSync(new URL('../../orivon.json', import.meta.url), 'utf8'))
  const [first] = read?.manifest.integrations ?? []
  if (read?.ok !== true || first?.type !== 'account') throw new Error('the manifest is not accepted as an Account')
  return first
}

export function pair (code: string): ReturnType<typeof readPairing> {
  const decoder = createDecoder()
  decoder.receive(code)
  const { type, cbor } = decoder.state() as { type: string, cbor: Uint8Array }
  return readPairing({ type, cbor })
}

export interface RigOptions {
  readonly seed?: Uint8Array
  /** The account-level keys the device gives. */
  readonly paths?: readonly string[]
  readonly fragmentSize?: number
  /** The device the Account asks, given the Keystone, for an answer the Keystone itself cannot give (parts cut, shuffled, or of another code). */
  readonly device?: (keystone: SoftKeystone) => { exchange: (shown: never, options?: never) => Promise<unknown> }
  readonly randomBytes?: (bytes: Uint8Array) => Uint8Array
  /** What the device calls itself in the code it shows to pair, where a Keystone says Keystone 3 Pro. */
  readonly name?: string
  /** The problem-report hook every handler and the batcher are given, as the host page gives its own. */
  readonly note?: (reason: string, detail: string) => void
}

/** A Keystone, the Account over it and, with a browser, the proxy and the Ethereum Crypto the wallet asks through. */
export function ethRig (options: RigOptions = {}) {
  const keystone = new SoftKeystone(options.seed ?? ABANDON_SEED, options.name === undefined ? {} : { name: options.name })
  const store = accountStore(memoryStorage())
  const { note } = options
  const noted = note === undefined ? {} : { handlers: [createEthHandler({ note }), createBitcoinHandler({ note }), createBip322Handler({ note }), createBip137Handler({ note })], batchers: [createEthBatcher({ note })] }
  const account = createQrAccount({ store, operate: createOperate({ device: (options.device?.(keystone) ?? keystone) as never, ...noted, ...(options.fragmentSize === undefined ? {} : { fragmentSize: options.fragmentSize }), ...(options.randomBytes === undefined ? {} : { randomBytes: options.randomBytes }) }) })
  const id = store.add(pair(keystone.multiAccountsCode([...(options.paths ?? [ETH_PATH])], { device: keystone.name, firmware: keystone.firmware }))).account.id
  const protocol = account.protocol as unknown as Record<string, (...args: unknown[]) => unknown>
  /** A call as the host runtime makes it, straight into the Account (no proxy in between). */
  const call = async (fn: string, ...args: unknown[]): Promise<any> => await protocol[fn]?.({ depth: 0, signal: new AbortController().signal }, ...args)
  const strike = vi.fn()
  /** The functions of `ACCOUNT_0_1` the browser's proxy called the host with, in order. */
  const calls: string[] = []
  let provider: Provider | undefined
  if (browser !== undefined) {
    const held = new Map<string, Uint8Array>()
    const entry = { id: `${ORIGIN}#qr-wallet`, principal: `integration:${ORIGIN}#qr-wallet`, type: 'account', key: 'account', origin: ORIGIN, builtIn: false, name: 'QR Wallet', scope: 'browser', state: 'on', order: 0, declaration: declaration(), installedAt: 1 }
    provider = browser.createIntegrationAccount({
      entry: () => entry,
      call: async (fn: string, args: unknown[], scope?: { signal?: AbortSignal }) => {
        calls.push(fn)
        return await protocol[fn]?.({ depth: 0, deadlineAt: Date.now() + 60_000, signal: scope?.signal ?? new AbortController().signal }, ...args)
      },
      strike,
      pins: { get: (name: string) => held.get(name), put: (name: string, key: Uint8Array) => { if (!held.has(name)) held.set(name, key); return true } }
    })
  }
  return { keystone, store, id, call, calls, strike, provider, account }
}

/** The browser's Ethereum Crypto for a chain, which reads nothing else from the network. */
export function cryptoOn (chain: number): BrowserCrypto {
  if (browser === undefined) throw new Error('no browser in this run')
  return browser.createEthCrypto({ net: async (fn) => { if (fn === 'chainId') return chain; throw new Error(`the test net answers no ${fn}`) } })
}

export { ECDSA }
