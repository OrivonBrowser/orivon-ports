import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { browserAvailable, browserModule, NEEDS_BROWSER } from './support/browser.ts'

// The declared Account against the browser's own triage and compatibility code, with the Ethereum and Bitcoin Cryptos and the
// address lists as the browser ships them. Nothing here restates a path: a list is accepted or refused by the browser's reading.

const manifest = JSON.parse(readFileSync(new URL('../orivon.json', import.meta.url), 'utf8'))
const descriptors: any[] = manifest.integrations[0].descriptors

interface List { id: string, code: string, label: string, kind: 'derivation', pathTemplate: string, format?: string }
interface Modules {
  compat: { descriptorServes: (descriptor: any, requires: any, kindOf: (code: string) => undefined) => string | null, listFits: (list: List, requires: any, account?: any) => { ok: boolean, reason?: string } }
  triage: { accountVerdicts: (sources: any, code: string) => any[], compatibleAccounts: (sources: any, code: string) => any[], listVerdicts: (sources: any, code: string, account?: any) => any[] }
  registry: { add: (entries: readonly any[], row: any) => { ok: boolean, entries: any[], reason?: string } }
  eth: { ETH_REQUIRES: any }
  btc: { BTC_REQUIRES: any }
  /** The wallet package's lists as the browser reads them from their declarations, by coin. */
  ethLists: List[]
  btcLists: List[]
  refundLists: List[]
}

const kindOf = (): undefined => undefined

/** Each list the wallet package declares for `code`, read as the browser reads an installed list: its declaration, held to the same checks as an answer of one. */
async function listsOf (code: string): Promise<List[]> {
  const { WALLET_LISTS, listDeclaration } = await browserModule<any>('packages/wallet/integration/lists.ts')
  const { declaredListCall, createIntegrationAddressList } = await browserModule<any>('main/wallet/integration-address-list.ts')
  const formats = WALLET_LISTS.flatMap((list: any) => list.format === undefined ? [] : [list.format])
  return await Promise.all(WALLET_LISTS.filter((list: any) => list.code === code).map(async (list: any) => {
    const read = await createIntegrationAddressList({ id: `builtin:${String(list.id)}`, code, label: list.name, formats, call: declaredListCall(listDeclaration(list)), strike: (reason: string) => { throw new Error(`the browser refused the list ${String(list.id)}: ${reason}`) } }).describe()
    if (read === undefined) throw new Error(`the browser read no list from ${String(list.id)}`)
    return read as List
  }))
}

async function load (): Promise<Modules> {
  return {
    compat: await browserModule('wallet/compatibility.ts'),
    triage: await browserModule('wallet/triage.ts'),
    registry: await browserModule('integrations/registry-edit.ts'),
    eth: await browserModule('packages/coin-lib/eth/eth-code.ts'),
    btc: await browserModule('packages/coin-lib/btc/btc-code.ts'),
    ethLists: await listsOf('ETH_0_1'),
    btcLists: await listsOf('BTC_0_1'),
    refundLists: (await browserModule<{ BTC_SWAP_REFUND_LISTS: List[] }>('packages/coin-lib/btc/btc-format.ts')).BTC_SWAP_REFUND_LISTS
  } as Modules
}

/** The registry of a profile with the two Cryptos, every built-in list of both codes (the first of each the default), and this Account. */
function sourcesOf (m: Modules): any {
  const lists = [...m.ethLists, ...m.btcLists]
  const row = (name: string, type: string, key: string): any => ({ builtIn: true, id: `builtin:${name}`, type, key, name, installedAt: 1 })
  let entries: any[] = []
  for (const next of [row('eth', 'crypto', 'ETH_0_1'), row('btc', 'crypto', 'BTC_0_1'), row('qr-wallet', 'account', 'account'), ...lists.map((list) => row(list.id.replace('builtin:', ''), 'address-list', list.code))]) {
    const edit = m.registry.add(entries, next)
    if (!edit.ok) throw new Error(`refused: ${String(edit.reason)}`)
    entries = edit.entries
  }
  return {
    entries,
    cryptos: [{ id: 'builtin:eth', code: 'ETH_0_1', requires: m.eth.ETH_REQUIRES }, { id: 'builtin:btc', code: 'BTC_0_1', requires: m.btc.BTC_REQUIRES }],
    lists,
    accounts: [{ entryId: 'builtin:qr-wallet', summary: { id: 'device', providerOrigin: 'builtin', type: 'qr', label: 'QR Wallet', createdAt: 1, backedUp: true, state: 'ready' }, descriptors }],
    kinds: {}
  }
}

describe('the Account against the browser\'s triage and compatibility code', () => {
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  it('serves the Ethereum Crypto and the Bitcoin Crypto, with its ECDSA descriptor', async () => {
    const m = await load()
    expect(m.compat.descriptorServes(descriptors[0], m.eth.ETH_REQUIRES, kindOf)).toBeNull()
    expect(m.compat.descriptorServes(descriptors[0], m.btc.BTC_REQUIRES, kindOf)).toBeNull()
    for (const code of ['ETH_0_1', 'BTC_0_1']) {
      const verdicts = m.triage.accountVerdicts(sourcesOf(m), code)
      expect(verdicts.map((verdict) => verdict.ok), code).toEqual([true])
      expect(verdicts[0].descriptor.algorithm.scheme).toBe('secp256k1-ecdsa')
    }
  })

  it('fits every built-in Ethereum list but the one that gives each address its own hardened account', async () => {
    const m = await load()
    const fits = Object.fromEntries(m.ethLists.map((list) => [list.id, m.compat.listFits(list, m.eth.ETH_REQUIRES, descriptors[0])]))
    expect(fits).toEqual({
      'builtin:eth-metamask': expect.objectContaining({ ok: true }),
      'builtin:eth-ledger-live': { ok: false, reason: 'account-cannot-derive' },
      'builtin:eth-legacy': expect.objectContaining({ ok: true })
    })
  })

  it('fits every built-in Bitcoin list, on every network, whose key is derived below a hardened account', async () => {
    const m = await load()
    expect(m.btcLists).toHaveLength(6)
    for (const list of m.btcLists) {
      expect(m.compat.listFits(list, m.btc.BTC_REQUIRES, descriptors[0]), list.id).toMatchObject({ ok: true })
    }
  })

  it('reads a Taproot list\'s address with the ECDSA descriptor, whose key is the 33-byte one, and signs it with the Schnorr one', async () => {
    const m = await load()
    const taproot = m.btcLists.filter((list) => list.format?.startsWith('p2tr'))
    expect(taproot).toHaveLength(3)
    for (const list of taproot) {
      expect(m.compat.listFits(list, m.btc.BTC_REQUIRES, descriptors[0]), list.id).toMatchObject({ ok: true })
      expect(m.compat.listFits(list, m.btc.BTC_REQUIRES, descriptors[1]), list.id).toMatchObject({ ok: true })
    }
  })

  it('serves no key of the swap-refund chain, on any network', async () => {
    const m = await load()
    expect(m.refundLists).toHaveLength(3)
    for (const list of m.refundLists) {
      expect(m.compat.listFits(list, m.btc.BTC_REQUIRES, descriptors[0]), list.id).toEqual({ ok: false, reason: 'account-cannot-derive' })
    }
  })

  it('is offered by the triage for the lists it can derive, and refused for the Ledger Live list', async () => {
    const m = await load()
    const sources = sourcesOf(m)
    const eth = m.triage.compatibleAccounts(sources, 'ETH_0_1')[0]
    const ethVerdicts = Object.fromEntries(m.triage.listVerdicts(sources, 'ETH_0_1', eth).map((verdict) => [verdict.list.id.replace('builtin:', ''), verdict.ok ? 'ok' : verdict.reason]))
    expect(ethVerdicts).toEqual({ 'eth-metamask': 'ok', 'eth-ledger-live': 'account-cannot-derive', 'eth-legacy': 'ok' })
    const btc = m.triage.compatibleAccounts(sources, 'BTC_0_1')[0]
    const btcVerdicts = m.triage.listVerdicts(sources, 'BTC_0_1', btc)
    expect(btcVerdicts).toHaveLength(6)
    expect(btcVerdicts.every((verdict) => verdict.ok)).toBe(true)
  })
})
