import { describe, expect, it } from 'vitest'
import { ethereumAddress, firstAddresses, keyAddresses } from '../site/account/addresses.js'
import { KEY_LISTS, servedUnder, ECDSA } from '../site/account/key-list.js'
import { readPairing } from '../site/account/pairing.js'
import { createDecoder } from '../site/account/ur-codec.js'
import { ABANDON_SEED, seedOf, SoftwareDevice } from './support/software-device.ts'
import { KEYSTONE_ACCOUNT, KEYSTONE_3_PRO_MULTI_ACCOUNTS } from './support/ur-vectors.ts'

// The addresses the setup page shows for the person to check against the device's own screen. Every expected text is a published
// vector (BIPs 44, 49, 84 and 86 for the "abandon ... about" seed, EIP-55 and the well-known addresses of the private keys 1 and 2), so
// a wrong derivation, script or checksum shows here and not only on a person's screen.

const A = new SoftwareDevice(ABANDON_SEED)
const code = (text: string) => {
  const decoder = createDecoder()
  decoder.receive(text)
  const { type, cbor } = decoder.state() as { type: string, cbor: Uint8Array }
  return readPairing({ type, cbor })
}
const keysOf = (paths: string[]) => code(A.multiAccountsCode(paths)).keys
const rowsOf = (paths: string[]) => firstAddresses(keysOf(paths)) as Array<{ chain: string, label: string, path: string, address: string }>
const addressAt = (rows: ReturnType<typeof rowsOf>, path: string): string | undefined => rows.find((row) => row.path === path)?.address

describe('Ethereum', () => {
  it('checksums an address as EIP-55 does, for the keys of the private keys 1 and 2', () => {
    expect(ethereumAddress('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798')).toBe('0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf')
    expect(ethereumAddress('02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5')).toBe('0x2B5AD5c4795c026514f8317c7a215E218DcCD6cF')
  })

  it('gives the first address of the seed\'s first account, as every wallet derives it', () => {
    const rows = rowsOf(["m/44'/60'/0'"])
    expect(rows).toEqual([{ chain: 'ethereum', label: 'Ethereum', path: "m/44'/60'/0'/0/0", address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94' }])
  })

  it('gives the address a Keystone 3 Pro\'s own code asks for', () => {
    const rows = firstAddresses(code(KEYSTONE_3_PRO_MULTI_ACCOUNTS).keys) as Array<{ chain: string, address: string }>
    expect(rows).toHaveLength(1)
    expect(rows[0]?.chain).toBe('ethereum')
    expect(rows[0]?.address).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(rows[0]?.address).not.toBe('0x9858EfFD232B4033E47d90003D41EC34EcaEda94')
  })
})

describe('Bitcoin', () => {
  it('gives each kind\'s first address from the published vectors of its BIP, in the order they are shown', () => {
    const rows = rowsOf(["m/84'/0'/0'", "m/86'/0'/0'", "m/49'/0'/0'", "m/44'/0'/0'"])
    expect(rows.map((row) => [row.label, row.path])).toEqual([
      ['Bitcoin, native SegWit', "m/84'/0'/0'/0/0"],
      ['Bitcoin, Taproot', "m/86'/0'/0'/0/0"],
      ['Bitcoin, SegWit', "m/49'/0'/0'/0/0"],
      ['Bitcoin, legacy', "m/44'/0'/0'/0/0"]
    ])
    expect(addressAt(rows, "m/84'/0'/0'/0/0")).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')
    expect(addressAt(rows, "m/86'/0'/0'/0/0")).toBe('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr')
    expect(addressAt(rows, "m/49'/0'/0'/0/0")).toBe('37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf')
    expect(addressAt(rows, "m/44'/0'/0'/0/0")).toBe('1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA')
  })

  it('gives an address for the kinds a device shared and none for the others', () => {
    expect(rowsOf(["m/84'/0'/0'"]).map((row) => row.path)).toEqual(["m/84'/0'/0'/0/0"])
    expect(rowsOf(["m/86'/0'/0'"]).map((row) => row.label)).toEqual(['Bitcoin, Taproot'])
    expect(rowsOf(["m/44'/60'/0'", "m/49'/0'/0'"]).map((row) => row.chain)).toEqual(['ethereum', 'bitcoin'])
  })

  it('gives testnet addresses to the keys of coin 1, with the testnet prefixes', () => {
    const rows = rowsOf(["m/84'/1'/0'", "m/86'/1'/0'", "m/49'/1'/0'", "m/44'/1'/0'"])
    expect(rows.map((row) => row.label)).toEqual(['Bitcoin testnet, native SegWit', 'Bitcoin testnet, Taproot', 'Bitcoin testnet, SegWit', 'Bitcoin testnet, legacy'])
    expect(addressAt(rows, "m/84'/1'/0'/0/0")).toMatch(/^tb1q[0-9a-z]{38}$/)
    expect(addressAt(rows, "m/86'/1'/0'/0/0")).toMatch(/^tb1p[0-9a-z]{58}$/)
    expect(addressAt(rows, "m/49'/1'/0'/0/0")).toMatch(/^2[1-9A-HJ-NP-Za-km-z]{34}$/)
    expect(addressAt(rows, "m/44'/1'/0'/0/0")).toMatch(/^[mn][1-9A-HJ-NP-Za-km-z]{33}$/)
    expect(new Set(rows.map((row) => row.address)).size).toBe(4)
  })

  it('differs from one seed to another', () => {
    const other = firstAddresses(code(new SoftwareDevice(seedOf('another seed')).multiAccountsCode(["m/84'/0'/0'"])).keys) as Array<{ address: string }>
    expect(other[0]?.address).toMatch(/^bc1q/)
    expect(other[0]?.address).not.toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')
  })

  it('reads the registry\'s own account code: the three Bitcoin kinds it holds, and nothing of Ethereum', () => {
    const rows = firstAddresses(code(KEYSTONE_ACCOUNT).keys) as Array<{ chain: string, label: string }>
    expect(rows.map((row) => row.label)).toEqual(['Bitcoin, native SegWit', 'Bitcoin, SegWit', 'Bitcoin, legacy'])
  })

  it('has nothing to show for no keys', () => {
    expect(firstAddresses([])).toEqual([])
  })
})

describe('an address for every key kept', () => {
  type Row = { chain: string, label: string, path: string, address: string }
  const each = (paths: string[]) => keyAddresses(keysOf(paths)) as Row[]

  it('has one row for each key, whatever other key of its kind the code holds', () => {
    const rows = each(["m/44'/60'/0'/3", "m/44'/60'/0'/7", "m/84'/0'/0'/0/4", "m/84'/0'/0'/1", "m/86'/1'/0'"])
    expect(rows.map((row) => [row.label, row.path])).toEqual([
      ["Ethereum, m/44'/60'/0'/3", "m/44'/60'/0'/3"],
      ["Ethereum, m/44'/60'/0'/7", "m/44'/60'/0'/7"],
      ["Bitcoin, native SegWit, m/84'/0'/0'/0/4", "m/84'/0'/0'/0/4"],
      ["Bitcoin, native SegWit, m/84'/0'/0'/1/0", "m/84'/0'/0'/1/0"],
      ["Bitcoin testnet, Taproot, m/86'/1'/0'/0/0", "m/86'/1'/0'/0/0"]
    ])
    expect(new Set(rows.map((row) => row.address)).size).toBe(5)
  })

  it('gives the address a wallet would derive at the row\'s path', () => {
    const rows = each(["m/44'/60'/0'", "m/84'/0'/0'"])
    expect(rows.map((row) => row.address)).toEqual(['0x9858EfFD232B4033E47d90003D41EC34EcaEda94', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'])
  })

  it('has a row for a key at every depth a key list lets one be kept', () => {
    const concrete = [...new Set(Object.values(KEY_LISTS).flat())].map((pattern) => pattern.replace(/\{(\d+)-[^}]*\}/g, '$1'))
    const kept = concrete.flatMap((path) => path.split('/').map((_, at, parts) => parts.slice(0, at + 1).join('/'))).filter((path) => servedUnder(ECDSA, path))
    expect(kept.length).toBeGreaterThan(concrete.length)
    for (const path of new Set(kept)) expect(each([path]), path).toHaveLength(1)
  })
})
