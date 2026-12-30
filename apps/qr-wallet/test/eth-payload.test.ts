import { beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, DataType, isEthPayloadType, personalMessageDigest, readEthPayload } from '../site/account/eth-payload.js'
import { browserAvailable, NEEDS_BROWSER } from './support/browser.ts'
import { browser, cryptoOn, hex } from './support/eth-rig.ts'
import { eip1559Transaction, legacyTransaction } from './soft-keystone/rlp.ts'

// What the host reads of an Ethereum payload, held to the browser's own reading of the same bytes: the digest an answer is checked
// against, the chain the device is told, and the typed data it is shown.

const text = (value: string): Uint8Array => new TextEncoder().encode(value)
const unhex = (value: string): Uint8Array => Uint8Array.from(value.match(/../g) ?? [], (pair) => parseInt(pair, 16))
const tagged = (tag: number, body: Uint8Array): Uint8Array => Uint8Array.from([tag, ...body])
const TO = '0x3535353535353535353535353535353535353535'
const FROM = { accountId: 'x', path: "m/44'/60'/0'/0/0", scheme: 'secp256k1-ecdsa', address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94' }

const MAIL = {
  types: { Person: [{ name: 'name', type: 'string' }, { name: 'wallet', type: 'address' }], Mail: [{ name: 'from', type: 'Person' }, { name: 'to', type: 'Person' }, { name: 'contents', type: 'string' }] },
  primaryType: 'Mail',
  domain: { name: 'Ether Mail', version: '1', chainId: 1, verifyingContract: '0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC' },
  message: { from: { name: 'Cow', wallet: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826' }, to: { name: 'Bob', wallet: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB' }, contents: 'Hello, Bob!' }
}
const PERMIT_TYPES = { Permit: [{ name: 'owner', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'ok', type: 'bool' }, { name: 'delta', type: 'int64' }, { name: 'blob', type: 'bytes' }, { name: 'tag', type: 'bytes32' }, { name: 'list', type: 'uint8[]' }] }
const PERMIT = { owner: '0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC', value: '1000000000000000000000', nonce: 3, ok: true, delta: '-5', blob: '0x0102', tag: `0x${'ab'.repeat(32)}`, list: [1, 2, 3] }
const withDomainType = (fields: Array<{ name: string, type: string }>): Record<string, unknown> => ({ EIP712Domain: fields, ...PERMIT_TYPES })

const TYPED: Array<[string, unknown]> = [
  ['the EIP-712 specification example, domain type written by the page', { ...MAIL, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], ...MAIL.types } }],
  ['the same, domain type left out', MAIL],
  ['a permit with decimal strings and a chain id as a number', { types: PERMIT_TYPES, primaryType: 'Permit', domain: { name: 'Token', version: '2', chainId: 137, verifyingContract: MAIL.domain.verifyingContract }, message: PERMIT }],
  ['a permit with a chain id as a hexadecimal string', { types: PERMIT_TYPES, primaryType: 'Permit', domain: { name: 'Token', version: '2', chainId: '0x89', verifyingContract: MAIL.domain.verifyingContract }, message: PERMIT }],
  ['a permit with a chain id as a decimal string', { types: PERMIT_TYPES, primaryType: 'Permit', domain: { name: 'Token', version: '2', chainId: '137', verifyingContract: MAIL.domain.verifyingContract }, message: PERMIT }],
  ['a domain of a name and a salt only', { types: PERMIT_TYPES, primaryType: 'Permit', domain: { name: 'Token', salt: `0x${'11'.repeat(32)}` }, message: PERMIT }],
  ['a domain with no chain id', { types: PERMIT_TYPES, primaryType: 'Permit', domain: { name: 'Token', verifyingContract: MAIL.domain.verifyingContract }, message: PERMIT }],
  ['a domain type with a field out of the standard order', { types: withDomainType([{ name: 'version', type: 'string' }, { name: 'name', type: 'string' }]), primaryType: 'Permit', domain: { name: 'Token', version: '2' }, message: PERMIT }],
  ['nested structs and arrays of structs', {
    types: { Item: [{ name: 'id', type: 'uint32' }, { name: 'tags', type: 'string[]' }], Order: [{ name: 'items', type: 'Item[]' }, { name: 'pair', type: 'Item[2]' }, { name: 'maker', type: 'address' }] },
    primaryType: 'Order',
    domain: { name: 'Orders', chainId: 10 },
    message: { items: [{ id: 1, tags: ['a', 'b'] }, { id: 2, tags: [] }], pair: [{ id: 3, tags: ['x'] }, { id: 4, tags: ['y', 'z'] }], maker: MAIL.domain.verifyingContract }
  }]
]

const REFUSED_TYPED: Array<[string, unknown]> = [
  ['a domain key no field names', { ...MAIL, domain: { ...MAIL.domain, extra: 'x' } }],
  ['an empty domain', { ...MAIL, domain: {} }],
  ['a message that lacks a field', { ...MAIL, message: { from: MAIL.message.from, to: MAIL.message.to } }],
  ['a primary type that is not declared', { ...MAIL, primaryType: 'Letter' }],
  ['the domain as the primary type', { ...MAIL, primaryType: 'EIP712Domain' }],
  ['a number that does not fit its type', { types: PERMIT_TYPES, primaryType: 'Permit', domain: { name: 'Token' }, message: { ...PERMIT, list: [300] } }],
  ['a chain id that is a flag', { ...MAIL, domain: { ...MAIL.domain, chainId: true } }],
  ['a page that is not an object', [1, 2]]
]

describe('the chain and the digest of a payload', () => {
  it('knows the three Ethereum payload types, and a body only under its own tag', () => {
    for (const type of ['eth-transaction', 'eth-personal-message', 'eth-typed-data']) expect(isEthPayloadType(type), type).toBe(true)
    for (const type of ['btc-psbt', 'constructor', '', 7, undefined, null]) expect(isEthPayloadType(type), String(type)).toBe(false)
    expect(bodyOf('eth-personal-message', tagged(2, text('hi')))).toEqual(text('hi'))
    for (const other of ['eth-transaction', 'eth-typed-data']) expect(bodyOf(other, tagged(2, text('hi'))), other).toBeNull()
    expect(bodyOf('eth-personal-message', new Uint8Array())).toBeNull()
    expect(readEthPayload('btc-psbt', tagged(1, text('x')))).toEqual({ ok: false, reason: 'unsupported' })
    expect(readEthPayload('eth-personal-message', tagged(1, text('x')))).toEqual({ ok: false, reason: 'failed' })
  })

  it('shows a personal message as it is, with no chain, and hashes it under the EIP-191 prefix', () => {
    const read = readEthPayload('eth-personal-message', tagged(2, text('hello world')))
    expect(read).toMatchObject({ ok: true, dataType: DataType.personalMessage, chainId: undefined })
    expect(read).toHaveProperty('signData', text('hello world'))
    // The published digest of `hello world` under the personal-message prefix (ethers' documentation, viem's tests).
    expect(hex(personalMessageDigest(text('hello world')))).toBe('d9eba16ed0ecae432b71fe008c98cc872bb4cc214d3220a36f365326cf807d68')
    expect(hex((read as { digest: Uint8Array }).digest)).toBe('d9eba16ed0ecae432b71fe008c98cc872bb4cc214d3220a36f365326cf807d68')
    expect(readEthPayload('eth-personal-message', tagged(2, new Uint8Array(65_537)))).toEqual({ ok: false, reason: 'failed' })
    expect(readEthPayload('eth-personal-message', tagged(2, new Uint8Array(65_536)))).toMatchObject({ ok: true })
  })

  it('gives a transaction\'s call data: the sixth field of a legacy one, the eighth of a typed one, and nothing for a message', () => {
    const data = Uint8Array.from({ length: 70 }, (_, at) => at + 1)
    for (const body of [legacyTransaction({ chain: 1, data }), eip1559Transaction({ chain: 1, data })]) {
      expect(readEthPayload('eth-transaction', tagged(1, body))).toHaveProperty('data', data)
      expect(readEthPayload('eth-transaction', tagged(1, body))).toMatchObject({ ok: true })
    }
    for (const body of [legacyTransaction({ chain: 1 }), eip1559Transaction({ chain: 1 })]) expect((readEthPayload('eth-transaction', tagged(1, body)) as { data: Uint8Array }).data).toEqual(new Uint8Array())
    expect(readEthPayload('eth-personal-message', tagged(2, text('hi')))).not.toHaveProperty('data')
  })

  it('refuses a typed transaction the firmware does not take, before the device is asked, and bytes that are no transaction', () => {
    const type = (first: string): Uint8Array => tagged(1, unhex(`${first}c0`))
    for (const first of ['01', '03', '04', '05', '7f']) expect(readEthPayload('eth-transaction', type(first)), first).toEqual({ ok: false, reason: 'unsupported' })
    for (const bytes of ['', '00c0', '80', 'bf', 'c0', 'c3010203', '02c0', '02']) expect(readEthPayload('eth-transaction', tagged(1, unhex(bytes))), bytes).toEqual({ ok: false, reason: 'failed' })
    // A legacy transaction with no chain id (six fields, nothing to replay-protect it) is a payload the browser itself refuses.
    expect(readEthPayload('eth-transaction', tagged(1, unhex('e6098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a764000080')))).toEqual({ ok: false, reason: 'failed' })
  })

  it.each(TYPED)('reads typed data: %s', (_name, data) => {
    const read = readEthPayload('eth-typed-data', tagged(3, text(JSON.stringify(data))))
    expect(read).toMatchObject({ ok: true, dataType: DataType.typedData })
    const shown = JSON.parse(new TextDecoder().decode((read as { signData: Uint8Array }).signData))
    // What the device is shown holds its domain type, and no other part of what the page sent is changed.
    expect(Object.keys(shown)).toEqual(['types', 'primaryType', 'domain', 'message'])
    expect(shown.types.EIP712Domain).toBeInstanceOf(Array)
    expect(shown.domain).toEqual((data as { domain: unknown }).domain)
    expect(shown.message).toEqual((data as { message: unknown }).message)
  })

  it.each(REFUSED_TYPED)('refuses typed data with %s', (_name, data) => {
    expect(readEthPayload('eth-typed-data', tagged(3, text(JSON.stringify(data))))).toEqual({ ok: false, reason: 'failed' })
  })

  it('refuses typed data that is no JSON, and a chain id no CBOR number holds', () => {
    expect(readEthPayload('eth-typed-data', tagged(3, text('{not json')))).toEqual({ ok: false, reason: 'failed' })
    expect(readEthPayload('eth-typed-data', tagged(3, Uint8Array.of(0xff, 0xfe)))).toEqual({ ok: false, reason: 'failed' })
    expect(readEthPayload('eth-typed-data', tagged(3, text(JSON.stringify({ ...MAIL, domain: { ...MAIL.domain, chainId: '9007199254740993' } }))))).toEqual({ ok: false, reason: 'unsupported' })
  })
})

describe('the same payloads as the browser reads them', () => {
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  async function transaction (chain: number, fields: Record<string, unknown>): Promise<Uint8Array> {
    const prepared = await cryptoOn(chain).prepare({ name: 'signTransaction', args: [{ to: TO, nonce: 3, gas: 21000, value: '0x7', ...fields }] }, FROM)
    if (!prepared.ok) throw new Error(`the browser did not build the transaction: ${String(prepared.reason)}`)
    return prepared.request.payload
  }

  it('gives the digest and the chain id of a legacy and a 1559 transaction on each chain a request can name', async () => {
    const chains = [1, 5, 137, 10, 42161, 8453, 56, 4_294_967_295, 4_294_967_296, 4_294_967_301, 1_000_000_007_000]
    for (const chain of chains) {
      for (const fees of [{ gasPrice: '0x9' }, { maxFeePerGas: '0x9', maxPriorityFeePerGas: '0x5', data: Uint8Array.of(0x12, 0x34) }]) {
        const payload = await transaction(chain, fees)
        const read = readEthPayload('eth-transaction', payload)
        expect(read, `chain ${String(chain)}`).toMatchObject({ ok: true, chainId: chain, dataType: 'gasPrice' in fees ? DataType.transaction : DataType.typedTransaction })
        expect(hex((read as { digest: Uint8Array }).digest), `chain ${String(chain)}`).toBe(hex(browser?.ethDigest('eth-transaction', payload) as Uint8Array))
        expect((read as { signData: Uint8Array }).signData).toEqual(payload.subarray(1))
        expect(browser?.parseUnsignedTransaction(payload.subarray(1))?.chainId).toBe(BigInt(chain))
      }
    }
  })

  it('refuses a chain id above 2^53, which no CBOR number the registry writes holds exactly, and says so as unsupported', async () => {
    const payload = await transaction(Number.MAX_SAFE_INTEGER, { gasPrice: '0x9' })
    expect(readEthPayload('eth-transaction', payload)).toMatchObject({ ok: true, chainId: Number.MAX_SAFE_INTEGER })
    // 2^53 + 2 in the chain field of a hand-written 1559 transaction: [chain, nonce, tip, cap, gas, to, value, data, accessList].
    const items = ['8720000000000002', '03', '05', '09', '825208', `94${TO.slice(2)}`, '07', '80', 'c0'].join('')
    const big = unhex(`02${(0xc0 + items.length / 2).toString(16)}${items}`)
    expect(browser?.parseUnsignedTransaction(big)).toMatchObject({ chainId: 9007199254740994n })
    expect(readEthPayload('eth-transaction', tagged(1, big))).toEqual({ ok: false, reason: 'unsupported' })
  })

  it('gives the digest of every personal message the browser signs, empty or large', () => {
    for (const message of [new Uint8Array(), text('hello world'), text('é世界'), Uint8Array.from({ length: 1000 }, (_, at) => at % 251), new Uint8Array(65_536).fill(7)]) {
      const payload = tagged(2, message)
      expect(hex((readEthPayload('eth-personal-message', payload) as { digest: Uint8Array }).digest)).toBe(hex(browser?.ethDigest('eth-personal-message', payload) as Uint8Array))
    }
  })

  it.each(TYPED)('gives the browser\'s digest and domain type for typed data: %s', (_name, data) => {
    const body = text(JSON.stringify(data))
    const theirs = browser?.readTypedData(body)
    expect(theirs).not.toBeNull()
    const read = readEthPayload('eth-typed-data', tagged(3, body)) as { ok: boolean, digest: Uint8Array, signData: Uint8Array }
    expect(read.ok).toBe(true)
    expect(hex(read.digest)).toBe(hex(theirs?.digest as Uint8Array))
    // The device hashes the domain the browser hashed: its domain type is the one the browser derived, field for field.
    const shown = JSON.parse(new TextDecoder().decode(read.signData))
    expect(shown.types.EIP712Domain).toEqual(theirs?.data.types.get('EIP712Domain'))
    // And what it is shown reads, for the browser, as the same typed data.
    expect(hex(browser?.readTypedData(read.signData)?.digest as Uint8Array)).toBe(hex(theirs?.digest as Uint8Array))
  })

  it.each(REFUSED_TYPED)('refuses what the browser refuses: typed data with %s', (_name, data) => {
    expect(browser?.readTypedData(text(JSON.stringify(data)))).toBeNull()
  })

  it('agrees with the browser on typed data written as the page wrote it: a field named like a prototype, keys twice, unicode, a message with more than its type names', () => {
    const header = '"primaryType":"Mail","domain":{"name":"x","chainId":1}'
    const raws = [
      `{"types":{"Mail":[{"name":"__proto__","type":"string"}]},${header},"message":{"__proto__":"hello"}}`,
      `{"types":{"Mail":[{"name":"constructor","type":"string"}]},${header},"message":{"constructor":"hello"}}`,
      `{"types":{"Mail":[{"name":"contents","type":"string"}]},${header},"message":{"contents":"first","contents":"last"}}`,
      `{"types":{"Mail":[{"name":"contents","type":"string"}]},${header},"message":{"contents":"\u00e9\ud83d\ude00 \u0000"}}`,
      `{"types":{"Mail":[{"name":"contents","type":"string"}]},${header},"message":{"contents":"x","extra":{"deep":[1,2,3]}}}`,
      `{"types":{"Mail":[{"name":"to","type":"address"}]},${header},"message":{"to":"0XCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC"}}`,
      `{"types":{"Mail":[{"name":"to","type":"address"}]},${header},"message":{"to":"0xCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"}}`,
      `{"types":{"Mail":[{"name":"to","type":"address"}]},${header},"message":{"to":"0xcccccccccccccccccccccccccccccccccccccccc"}}`,
      `{"types":{"Mail":[{"name":"to","type":"address"}]},${header},"message":{"to":"0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccD"}}`,
      `{"types":{"Mail":[{"name":"n","type":"uint256"}]},"primaryType":"Mail","domain":{"name":"x","chainId":"0x1"},"message":{"n":"0xFF"}}`,
      `{"types":{"Mail":[{"name":"n","type":"int8"}]},${header},"message":{"n":"0xFF"}}`
    ]
    for (const raw of raws) {
      const body = text(raw)
      const theirs = browser?.readTypedData(body)
      const read = readEthPayload('eth-typed-data', tagged(3, body))
      if (theirs === null) expect(read.ok, raw).toBe(false)
      else {
        expect(read.ok, raw).toBe(true)
        expect(hex((read as { digest: Uint8Array }).digest), raw).toBe(hex(theirs?.digest as Uint8Array))
      }
    }
  })

  it('agrees with the browser on every value of a field, the ones it takes and the ones it refuses: it refuses nothing the browser takes, and signs nothing the browser would not hash', () => {
    const MAX = (2n ** 256n - 1n).toString()
    const cases: Record<string, unknown[]> = {
      value: [1, '1', '0x1', '0xff', -1, 1.5, 1e21, '1e3', true, null, [], {}, '', '0x', ' 1', 2 ** 53, 9007199254740991, '-0', '00', MAX, (2n ** 256n).toString(), '0x' + 'f'.repeat(64), '0x' + 'f'.repeat(65), 'abc'],
      delta: [0, -5, '-5', '5', '-9223372036854775808', '-9223372036854775809', '9223372036854775807', '9223372036854775808', '0x5', 5.5],
      ok: [true, false, 'true', 1, 0, null],
      tag: [`0x${'ab'.repeat(32)}`, `0x${'AB'.repeat(32)}`, `0x${'ab'.repeat(31)}`, `0x${'ab'.repeat(33)}`, 'ab'.repeat(32), '0x', `0x${'a'.repeat(63)}`, `0x${'zz'.repeat(32)}`, 7],
      blob: ['0x', '0x01', '0x1', '0X01', '01', 5, null],
      owner: [PERMIT.owner, PERMIT.owner.toLowerCase(), PERMIT.owner.toUpperCase().replace('0X', '0x'), `${PERMIT.owner.slice(0, -1)}d`, '0x1234', 'owner', `0x${'1'.repeat(41)}`, 7, null],
      list: [[1, 2, 3], [], [256], [-1], ['1', '2'], [1.5], 'x', [[1]], Array.from({ length: 70 }, () => 1)],
      nonce: [0, 3, '3', '0x03', '0x0', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, undefined]
    }
    let accepted = 0
    let refused = 0
    for (const [field, values] of Object.entries(cases)) {
      for (const value of values) {
        const message: Record<string, unknown> = { ...PERMIT }
        if (value === undefined) delete message[field]
        else message[field] = value
        const body = text(JSON.stringify({ types: PERMIT_TYPES, primaryType: 'Permit', domain: { name: 'Token', chainId: 1 }, message }))
        const theirs = browser?.readTypedData(body)
        const read = readEthPayload('eth-typed-data', tagged(3, body))
        const label = `${field} = ${JSON.stringify(value)?.slice(0, 40)}`
        if (theirs === null) {
          expect(read.ok, label).toBe(false)
          refused += 1
        } else {
          expect(read.ok, label).toBe(true)
          expect(hex((read as { digest: Uint8Array }).digest), label).toBe(hex(theirs?.digest as Uint8Array))
          accepted += 1
        }
      }
    }
    expect(accepted).toBeGreaterThan(30)
    expect(refused).toBeGreaterThan(30)
  })
})
