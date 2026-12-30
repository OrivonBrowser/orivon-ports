// The browser's wallet signing a site's series over the installed Account of an `ethRig`: the Ethereum Crypto's rules behind the checked
// client the wallet asks them through, and `signMany`, which prepares each step, puts them to the person in one sheet (here one that says
// Confirm), has the Account sign them and the Crypto finish every answer, and keeps all or none.
import { ECDSA } from '../../site/account/key-list.js'
import { browserAvailable, browserModule } from './browser.ts'
import type { ethRig } from './eth-rig.ts'
import { PATH } from './eth-series.ts'

const SITE = 'https://shop.example'
const CODE = 'ETH_0_1'

export interface SeriesStepAsk { readonly to: string, readonly data: Uint8Array, readonly value: string, readonly gas: number }

/** What the wallet ends a series with: the signed transactions, or the Account's refusal in the word the sheet put to the person. */
export type SeriesEnd = { readonly ok: true, readonly value: Uint8Array[] } | { readonly ok: false, readonly reason: string }

interface Member { readonly operation: { name: string, args: unknown[] }, readonly carry?: string, readonly request: { payload: Uint8Array } }
interface Client {
  prepare: (operation: { name: string, args: unknown[] }, from: unknown, keys: unknown[] | null, about: unknown) => Promise<any>
  finish: (operation: { name: string, args: unknown[] }, carry: string | undefined, signature: Uint8Array, keys: unknown[]) => Promise<any>
  read: (request: unknown, keys: unknown[], about: unknown, told: null) => Promise<any>
}

const modules = browserAvailable
  ? {
      ...(await browserModule<{ signMany: (deps: unknown, job: unknown, place: (operation: unknown, given?: number) => Promise<unknown>, chain: () => Promise<number>) => Promise<{ bytes: Uint8Array[] }> }>('main/wallet/sign-many.ts')),
      ...(await browserModule<{ createCryptoClient: (deps: Record<string, unknown>) => Client }>('main/wallet/crypto-client.ts')),
      ...(await browserModule<{ pinningKeys: (read: unknown, seed: unknown) => Record<string, unknown>, keyReaderOf: (account: unknown, id: string) => unknown }>('main/wallet/wallet-session.ts')),
      ...(await browserModule<{ coinRequires: (code: string) => unknown }>('wallet/crypto.ts')),
      ...(await browserModule<{ rulesOver: (read: (fn: string, args: readonly unknown[]) => unknown) => (fn: string, ...args: unknown[]) => Promise<unknown> }>('packages/wallet/eth/tests/read-support.ts'))
    }
  : undefined

/** The network the Crypto reads while it prepares: the chain, and the fees of a transaction whose steps name none. */
function answer (fn: string): unknown {
  if (fn === 'chainId') return 1
  if (fn === 'gasPrice') return '0x9'
  if (fn === 'maxPriorityFeePerGas') return '0x5'
  if (fn === 'getBlock') return { baseFeePerGas: '0x3', gasLimit: '0x1c9c380' }
  if (fn === 'feeHistory') return { baseFeePerGas: ['0x3', '0x3'], reward: [['0x5']] }
  throw new Error(`the test net answers no ${fn}`)
}

export async function signedByTheWallet (rig: ReturnType<typeof ethRig>, steps: readonly SeriesStepAsk[], signal = new AbortController().signal) {
  const wallet = modules as NonNullable<typeof modules>
  const provider = rig.provider as NonNullable<typeof rig.provider>
  const key = (await provider.accountGetKey(rig.id, { scheme: ECDSA, path: PATH })).publicKey as Uint8Array
  const rules = wallet.rulesOver(answer)
  const client = wallet.createCryptoClient({ code: CODE, by: { id: 'fixture-crypto', name: 'Fixture coin' }, requires: wallet.coinRequires(CODE), call: async (fn: string, args: unknown[]) => await rules(fn, ...args), strike: (reason: string) => { throw new Error(`the wallet struck the Crypto: ${reason}`) } })
  const { addressFromKey } = await browserModule<{ ethAddressFromKey: (key: Uint8Array) => string | null }>('packages/coin-lib/eth/eth-code.ts').then((code) => ({ addressFromKey: code.ethAddressFromKey }))
  const text = addressFromKey(key) as string
  const source = { accountId: rig.id, path: PATH, scheme: ECDSA, address: text }

  /** Every request the Crypto prepared, with the operation and the carry its `finish` is given. */
  const members: Member[] = []
  const crypto = {
    ...client,
    prepare: async (operation: { name: string, args: unknown[] }, from: unknown, keys: unknown[] | null, about: unknown) => {
      const made = await client.prepare(operation, from, keys, about)
      if (made.ok === true && made.kind === 'sign') members.push({ operation, request: made.request, ...(made.carry === undefined ? {} : { carry: made.carry }) })
      return made
    }
  }

  const strike = rig.strike
  /** The words the sheet was left showing when the series failed. */
  const failures: string[] = []
  const sheet = { answer: Promise.resolve('confirm'), finish: () => {}, failed: async (words: string) => { failures.push(words) }, interrupted: new Promise<never>(() => {}), note: () => {} }
  const session = { parties: { caller: SITE, sender: 1, page: { contents: () => ({}), stillOn: () => true } }, principal: SITE, root: SITE, address: { accountId: rig.id, accountEntryId: 'qr-wallet', scheme: ECDSA, path: PATH }, account: provider, publicKey: key, text, source, ...wallet.pinningKeys(wallet.keyReaderOf(provider, rig.id), { scheme: ECDSA, path: PATH, key }) }
  const flow = { places: { contentsById: () => undefined, stillOnContents: () => true }, openForContents: () => sheet, askAnchored: () => { throw new Error('a site is asked on its tab') }, siteScore: async () => ({ level: null }), entryOf: () => undefined, log: { append: () => true }, strike, say: () => {}, now: Date.now }
  const deps = {
    flow,
    readStep: async (job: { request: unknown, keys: unknown[], about: unknown }) => {
      const reading = await client.read(job.request, job.keys, job.about, null)
      return { reading: { facts: { headline: reading.facts.headline, rows: reading.facts.rows, chips: [] }, risk: 'low', score: 'not rated', conditions: reading.conditions } }
    },
    rate: async () => 'not rated'
  }
  const context = { depth: 1, deadlineAt: Date.now() + 60_000, signal }
  const asked = await client.prepare({ name: 'sendSeries', args: [{ chainId: 1, steps }] }, source, null, { origin: SITE })
  if (asked.ok !== true || asked.kind !== 'many') throw new Error(`the browser's Crypto did not take the series: ${JSON.stringify(asked)}`)
  const job = { session, context, parties: session.parties, crypto, about: { origin: SITE }, many: asked.many, checks: asked.checks ?? [], group: 'series' }

  /** What became of each step's place among the address's transactions. */
  const places = { signed: 0, unsigned: 0 }
  const place = async (_operation: unknown, given?: number): Promise<unknown> => ({ place: given ?? 7, rows: [], replaces: false, confirmed: () => {}, signed: () => { places.signed += 1 }, unsigned: () => { places.unsigned += 1 } })

  let done: SeriesEnd
  try {
    done = { ok: true, value: (await wallet.signMany(deps, job, place, async () => 1)).bytes }
  } catch (error) {
    const reason = /\((\w[\w-]*)\)\.$/.exec(failures.at(-1) ?? '')?.[1]
    if (reason === undefined) throw error
    done = { ok: false, reason }
  }
  return { done, members, places, client, keys: [{ scheme: ECDSA, path: PATH, publicKey: key }] }
}
