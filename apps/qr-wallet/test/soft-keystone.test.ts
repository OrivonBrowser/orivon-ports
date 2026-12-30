import { describe, expect, it } from 'vitest'
import { Buffer, CryptoKeypath, EthSignRequest, PathComponent, UR, UREncoder, URDecoder } from '../site/vendor/ur.js'
import { ABANDON_SEED, seedOf } from './support/software-device.ts'
import { decode, encode, Tagged } from './soft-keystone/cbor.ts'
import { checkRequest, LIMITS, readCode, readRequest, Refusal } from './soft-keystone/firmware.ts'
import { SoftKeystone } from './soft-keystone/index.ts'
import { legacyTransaction } from './soft-keystone/rlp.ts'
import { keccak_256, secp256k1 } from './support/vendored.ts'

// The software Keystone against what is published of the registry and of the firmware: it reads the registry's own request, writes the
// registry's own signature, and refuses what the firmware refuses, for the reasons it gives. Every later package signs on it.

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const unhex = (value: string): Uint8Array => Uint8Array.from(Buffer.from(value, 'hex'))
const keystone = (): SoftKeystone => new SoftKeystone(ABANDON_SEED)

// `ur-registry`'s EthSignRequest and EthSignature tests (Apache-2.0), as the Keystone SDK publishes them.
const REQUEST_UR = 'ur:eth-sign-request/oladtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaohdgryagalalnascsgljpnbaelfdibemwaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaelaoxlbjyihjkjyeyaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaehnaehglalalaaxadaaadahtaaddyoeadlecsdwykadykadykaewkadwkaocybgeehfksatisjnihjyhsjnhsjkjetlnndant'
const TX = 'f849808609184e72a00082271094000000000000000000000000000000000000000080a47f7465737432000000000000000000000000000000000000000000000000000000600057808080'
const REQUEST_ID = '9b1deb4d3b7d4bad9bdd2b0d7b3dcb6d'
const SIGNATURE = 'd4f0a7bcd95bba1fbb1051885054730e3f47064288575aacc102fbbf6a9a14daa066991e360d3e3406c20c00a40973eff37c7d641e5b351ec4a99bfe86f335f713'
const SIGNATURE_UR = 'ur:eth-signature/otadtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaohdfptywtosrftahprdctrkbegylogdghjkbafhflamfwlohghtpsseaozorsimnybbtnnbiynlckenbtfmeeamsabnaeoxasjkwswfkekiieckhpecckssptndzelnwfecylbwaxisjeihkkjkjyjljtihdwlkamiy'

const PATH = "m/44'/60'/0'/0/0"
const path = (text: string): InstanceType<typeof CryptoKeypath>['components'] => text.slice(2).split('/').map((part) => new PathComponent({ index: parseInt(part, 10), hardened: part.endsWith("'") }))

interface Fields {
  signData?: Uint8Array
  dataType?: number
  path?: string
  fingerprint?: string | null
  chainId?: number
  address?: Uint8Array
}

/** A request as the registry writes it, with the fields a test bends. */
function registryRequest (fields: Fields = {}): { cbor: Uint8Array } {
  const device = keystone()
  const fingerprint = fields.fingerprint === undefined ? device.fingerprint : fields.fingerprint
  const item = new EthSignRequest({
    requestId: Buffer.from(REQUEST_ID, 'hex'),
    signData: Buffer.from(fields.signData ?? Buffer.from('hello world')),
    dataType: fields.dataType ?? 3,
    chainId: fields.chainId,
    derivationPath: new CryptoKeypath(path(fields.path ?? PATH), fingerprint === null ? undefined : Buffer.from(fingerprint, 'hex')),
    address: fields.address === undefined ? undefined : Buffer.from(fields.address),
    origin: 'test'
  })
  return { cbor: Uint8Array.from(item.toCBOR()) }
}

const partsOf = (cbor: Uint8Array, fragment = 200, type = 'eth-sign-request'): string[] => new UREncoder(new UR(Buffer.from(cbor), type), fragment).encodeWhole()

async function word (parts: string[], keys = keystone()): Promise<string> {
  const answered = await keys.exchange({ parts })
  expect(answered).toEqual({ ok: false, reason: 'rejected' })
  return keys.refusals.at(-1) as string
}

describe('the CBOR of the test folder', () => {
  it('reads the registry\'s own request, field by field, and writes it back to the same bytes', () => {
    const decoder = new URDecoder()
    decoder.receivePart(REQUEST_UR)
    const cbor = Uint8Array.from(decoder.resultUR().cbor)
    const request = readRequest(cbor)
    expect(hex(request.requestId as Uint8Array)).toBe(REQUEST_ID)
    expect(hex(request.signData)).toBe(TX)
    expect(request).toMatchObject({ dataType: 1, chainId: 1, path: "m/44'/1'/1'/0/1", fingerprint: 0x12345678, origin: 'metamask' })
    expect(hex(encode(decode(cbor)))).toBe(hex(cbor))
  })

  it('writes the registry\'s own signature: the same UR text as the Keystone SDK publishes', () => {
    const cbor = encode(new Map<never, never>([[1, new Tagged(37, unhex(REQUEST_ID))], [2, unhex(SIGNATURE)], [3, 'keystone']] as never))
    expect(new UREncoder(new UR(Buffer.from(cbor), 'eth-signature'), 1000).nextPart()).toBe(SIGNATURE_UR)
  })

  it('reads and writes the integers, strings, containers and tags a request is made of, in their shortest form, and refuses what it does not take', () => {
    const cases: Array<[Parameters<typeof encode>[0], string]> = [
      [0, '00'], [23, '17'], [24, '1818'], [255, '18ff'], [256, '190100'], [65_535, '19ffff'], [65_536, '1a00010000'], [4_294_967_295, '1affffffff'], [4_294_967_296, '1b0000000100000000'],
      [-1, '20'], [-25, '3818'], [true, 'f5'], [false, 'f4'], [null, 'f6'], ['a', '6161'], [new Uint8Array([1, 2]), '420102'], [[], '80'], [[1, [2]], '82018102'],
      [new Tagged(37, new Uint8Array(1)), 'd82541' + '00']
    ]
    for (const [value, expected] of cases) {
      expect(hex(encode(value)), String(value)).toBe(expected)
      expect(decode(unhex(expected)), String(value)).toEqual(value)
    }
    for (const bad of ['', '18', '1a0001', '5f', '9f01ff', 'f90000', '0000', 'a201010102', '62ff']) expect(() => decode(unhex(bad)), bad).toThrow()
  })
})

describe('a request the firmware reads, and what it refuses before showing anything', () => {
  it('reads the registry\'s published request but, as it is another device\'s, refuses it by its fingerprint before its path', () => {
    const decoder = new URDecoder()
    decoder.receivePart(REQUEST_UR)
    const request = readRequest(Uint8Array.from(decoder.resultUR().cbor))
    expect(() => checkRequest(request, { fingerprint: keystone().master.fingerprint })).toThrow(new Refusal('MasterFingerprintMismatch'))
    expect(() => checkRequest(request, { fingerprint: 0x12345678 })).toThrow(new Refusal('InvalidHDPath'))
  })

  it('signs what it is asked, and the registry\'s class reads the answer', async () => {
    const device = keystone()
    const { cbor } = registryRequest()
    const answered = await device.exchange({ parts: partsOf(cbor) })
    expect(answered).toMatchObject({ ok: true })
    expect(device.refusals).toEqual([])
    expect(device.seen[0]).toMatchObject({ dataType: 3, path: PATH, origin: 'test' })
    const digest = keccak_256(new TextEncoder().encode('\x19Ethereum Signed Message:\n11hello world'))
    const signature = device.answers[0] as Uint8Array
    expect(signature).toHaveLength(65)
    expect(secp256k1.verify(signature.slice(0, 64), digest, device.node(PATH).publicKey, { prehash: false, lowS: true })).toBe(true)
    expect([27, 28]).toContain(signature[64])
  })

  const REFUSED: Array<[string, Fields, string]> = [
    ['a data type that is none of 1 to 4', { dataType: 5 }, 'UnsupportedDataType'],
    ['a data type of 0', { dataType: 0 }, 'UnsupportedDataType'],
    ['a typed transaction of type 1 (EIP-2930)', { dataType: 4, signData: Uint8Array.of(0x01, 0xc0) }, 'UnsupportedTransaction'],
    ['a typed transaction of type 3 (blobs)', { dataType: 4, signData: Uint8Array.of(0x03, 0xc0) }, 'UnsupportedTransaction'],
    ['a typed transaction of type 4 (a set of code)', { dataType: 4, signData: Uint8Array.of(0x04, 0xc0) }, 'UnsupportedTransaction'],
    ['a legacy transaction that opens as a typed one', { dataType: 1, signData: Uint8Array.of(0x02, 0xc0) }, 'UnsupportedTransaction'],
    ['another device\'s fingerprint', { fingerprint: 'deadbeef' }, 'MasterFingerprintMismatch'],
    ['no fingerprint at all', { fingerprint: null }, 'InvalidMasterFingerprint'],
    ['a Bitcoin path', { path: "m/84'/0'/0'/0/0" }, 'InvalidHDPath'],
    ['another Ethereum purpose', { path: "m/49'/60'/0'/0/0" }, 'InvalidHDPath'],
    ['an address the path does not give', { address: new Uint8Array(20).fill(1) }, 'AddressMismatch'],
    ['typed data with no domain type', { dataType: 2, signData: new TextEncoder().encode(JSON.stringify({ types: { Mail: [{ name: 'contents', type: 'string' }] }, primaryType: 'Mail', domain: { name: 'x' }, message: { contents: 'y' } })) }, 'InvalidTypedData'],
    ['a legacy transaction that is not nine fields', { dataType: 1, signData: Uint8Array.of(0xc2, 0x01, 0x02) }, 'InvalidTransaction']
  ]
  it.each(REFUSED)('refuses %s with the firmware\'s word, and signs nothing', async (_name, fields, expected) => {
    const device = keystone()
    expect(await word(partsOf(registryRequest(fields).cbor), device)).toBe(expected)
    expect(device.answers).toEqual([])
  })

  it('takes a legacy transaction, an EIP-1559 one, typed data and a message of its own account, with the address of the path', async () => {
    const device = keystone()
    const address = keccak_256(secp256k1.ProjectivePoint.fromHex(device.node(PATH).publicKey).toRawBytes(false).subarray(1)).subarray(12)
    const typed = new TextEncoder().encode(JSON.stringify({ types: { EIP712Domain: [{ name: 'name', type: 'string' }], Mail: [{ name: 'contents', type: 'string' }] }, primaryType: 'Mail', domain: { name: 'x' }, message: { contents: 'y' } }))
    for (const fields of [{ dataType: 1, signData: legacyTransaction({ chain: 1 }) }, { dataType: 4, signData: Uint8Array.of(0x02, 0xc0) }, { dataType: 2, signData: typed }, { dataType: 3 }]) {
      expect(await device.exchange({ parts: partsOf(registryRequest({ ...fields, address }).cbor) }), JSON.stringify(fields)).toMatchObject({ ok: true })
    }
    expect(device.refusals).toEqual([])
  })
})

describe('the limits of a code the firmware reads', () => {
  const big = (length: number): Uint8Array => registryRequest({ signData: new Uint8Array(length).fill(0x61) }).cbor

  it('holds the numbers the firmware\'s budget names', () => {
    expect(LIMITS).toEqual({ cborBytes: 14_336, parts: 256, partChars: 1536 })
  })

  it('takes 14 KiB of CBOR to the byte, and refuses one byte more', async () => {
    const overhead = big(14_000).length - 14_000
    const device = keystone()
    expect(await device.exchange({ parts: partsOf(big(14_336 - overhead), 400) })).toMatchObject({ ok: true })
    expect(await word(partsOf(big(14_337 - overhead), 400))).toBe('TooLarge')
  })

  it('takes 256 parts, and refuses 257', async () => {
    // At fragments of 10 bytes a code of 2560 bytes is 256 parts and one of 2561 is 257.
    const overhead = big(2500).length - 2500
    const of = (length: number): string[] => partsOf(big(length - overhead), 10)
    expect(of(2560)).toHaveLength(256)
    expect(await keystone().exchange({ parts: of(2560) })).toMatchObject({ ok: true })
    expect(of(2561)).toHaveLength(257)
    expect(await word(of(2561))).toBe('TooManyParts')
  })

  it('takes a part of 1536 characters, and refuses one of more', async () => {
    const parts = partsOf(big(3000), 600)
    expect(Math.max(...parts.map((part) => part.length))).toBeLessThanOrEqual(1536)
    expect(await keystone().exchange({ parts })).toMatchObject({ ok: true })
    const long = partsOf(big(3000), 800)
    expect(Math.max(...long.map((part) => part.length))).toBeGreaterThan(1536)
    expect(await word(long)).toBe('PartTooLong')
  })

  it('refuses a session whose fragments change in the middle: another count of parts, another size of part', async () => {
    const a = partsOf(big(2000), 200)
    const b = partsOf(big(2000), 300)
    expect(await word([...a.slice(0, 3), ...b.slice(3)])).toBe('FragmentMetadataChanged')
    expect(await word([a[0] as string, (a[1] as string).slice(0, -8), ...a.slice(2)])).toBe('FragmentSizeChanged')
  })

  it('refuses what is not a whole code of this request: a part missing, text that is no code, another type, damage', async () => {
    const parts = partsOf(big(2000), 200)
    expect(await word(parts.slice(1))).toBe('Incomplete')
    expect(await word([])).toBe('NothingScanned')
    expect(await word(['hello'])).toBe('NotAUr')
    expect(await word(partsOf(unhex('a1010a'), 200, 'eth-signature'))).toBe('UnsupportedType')
    expect(await word([...parts.slice(0, -1), `${(parts.at(-1) as string).slice(0, -4)}aaaa`])).toBe('CorruptCode')
    expect(() => readCode(parts)).not.toThrow()
  })

  it('reads a code in the upper case a QR code shows it in', async () => {
    expect(await keystone().exchange({ parts: partsOf(big(1000), 200).map((part) => part.toUpperCase()) })).toMatchObject({ ok: true })
  })
})

describe('what the device does with a signed request, and the switches', () => {
  it('writes the firmware\'s v: 27 and 28 for a message, and answers a request id it was given', async () => {
    const device = keystone()
    const { cbor } = registryRequest()
    const answered = await device.exchange({ parts: partsOf(cbor) }) as unknown as { parts: string[] }
    const read = new URDecoder()
    for (const part of answered.parts) read.receivePart(part.toLowerCase())
    const map = decode(Uint8Array.from(read.resultUR().cbor)) as Map<number, unknown>
    expect((map.get(1) as Tagged).tag).toBe(37)
    expect(hex((map.get(1) as Tagged).value as Uint8Array)).toBe(REQUEST_ID)
    expect([27, 28]).toContain((map.get(2) as Uint8Array)[64])
  })

  it('does not sign for a device it was not made from: another seed, another fingerprint', async () => {
    const other = new SoftKeystone(seedOf('another device'))
    expect(other.fingerprint).not.toBe(keystone().fingerprint)
    expect(await word(partsOf(registryRequest().cbor), other)).toBe('MasterFingerprintMismatch')
  })

  it('pairs as a Keystone does: the codes of a software device, under the name of the model', () => {
    const device = keystone()
    expect(device.name).toBe('Keystone 3 Pro')
    expect(device.multiAccountsCode(["m/44'/60'/0'"], { device: device.name, firmware: device.firmware })).toMatch(/^ur:crypto-multi-accounts\//)
  })
})
