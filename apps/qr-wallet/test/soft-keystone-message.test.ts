import { describe, expect, it } from 'vitest'
import { prepareBip322 } from '../site/account/btc-bip322.js'
import { shownCode } from '../site/account/device.js'
import { BtcSignRequest, BtcSignature, Buffer, UR, URDecoder, UREncoder } from '../site/vendor/ur.js'
import { secp256k1 } from './support/vendored.ts'
import { decode, encode, Tagged } from './soft-keystone/cbor.ts'
import { Refusal, readCode } from './soft-keystone/firmware.ts'
import { SoftKeystone } from './soft-keystone/index.ts'
import { checkMessageRequest, readMessageRequest, signedMessageDigest } from './soft-keystone/message.ts'
import { readPsbt } from '../site/account/psbt.js'
import { keyOf } from './support/psbt-builder.ts'
import { addressOf, frame, messageRequest, pairedAccount, recoveredKey, text } from './support/qr-message.ts'
import { ABANDON_SEED, SoftwareDevice, seedOf } from './support/software-device.ts'

// The software Keystone's Bitcoin message side against what is published of the registry and of the firmware: it reads the Keystone SDK's own
// request and writes a signature the registry's class reads, refuses what the firmware refuses, for the reasons it gives, and signs a
// BIP-322 `to_sign` PSBT through the branch every PSBT takes.

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const keystone = (): SoftKeystone => new SoftKeystone(ABANDON_SEED)
const device = new SoftwareDevice(ABANDON_SEED)

// `ur-registry-btc`'s BtcSignRequest test (the Keystone SDK), the request of its documentation.
const REQUEST_UR = 'ur:btc-sign-request/oladtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaogufdihjzjzjlcxiajpkkjojyjlcxktjljpjzieclaxadaalytaaddyoeadlecsdwykaeykaeykaewkaewkaocykscnayaaahlykscpehgtiminkkkpkpjoimhggrechkiheheoiyetfwfpgdkoioidkkechgfwkpgyhdkkgeksamimidjyiacxkthsjzjzihjypffpsbdy'
const REQUEST_ID = '9b1deb4d3b7d4bad9bdd2b0d7b3dcb6d'

interface Fields { signData?: Uint8Array, dataType?: number, paths?: string[], fingerprint?: string, addresses?: string[] | undefined, origin?: string }

/** A request as the registry writes it, as parts a device reads, with the fields a test bends. */
function registryRequest (fields: Fields = {}, fragment = 200): string[] {
  const fingerprint = fields.fingerprint ?? device.fingerprint
  const paths = fields.paths ?? ["m/84'/0'/0'/0/0"]
  const item = BtcSignRequest.constructBtcRequest('9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', paths.map(() => fingerprint), Buffer.from(fields.signData ?? text('Hello crypto world!')), fields.dataType ?? 1, paths, 'addresses' in fields ? fields.addresses : ['bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'], fields.origin ?? 'btc wallet')
  return new UREncoder(new UR(Buffer.from(item.toCBOR()), 'btc-sign-request'), fragment).encodeWhole()
}

async function word (parts: string[], keys = keystone()): Promise<string> {
  expect(await keys.exchange({ parts })).toEqual({ ok: false, reason: 'rejected' })
  return keys.refusals.at(-1) as string
}

describe('a Bitcoin message request, as the firmware reads it', () => {
  it('reads the Keystone SDK\'s published request field by field', () => {
    const decoder = new URDecoder()
    decoder.receivePart(REQUEST_UR)
    const request = readMessageRequest(Uint8Array.from(decoder.resultUR().cbor))
    expect(hex(request.requestId as Uint8Array)).toBe(REQUEST_ID)
    expect(new TextDecoder().decode(request.message)).toBe('Hello crypto world!')
    expect(request).toMatchObject({ dataType: 1, path: "m/44'/0'/0'/0/0", paths: 1, fingerprint: 0x78230804, addresses: ['1MjiyuupjWK5Ye13f8BAPvgby5WBuQXyJx'], origin: 'btc wallet' })
    expect(() => checkMessageRequest(request, { fingerprint: 0x12345678 })).toThrow(new Refusal('MasterFingerprintMismatch'))
    expect(() => checkMessageRequest(request, { fingerprint: 0x78230804 })).not.toThrow()
  })

  it('refuses what the firmware refuses before it shows anything, in its own words', async () => {
    const cases: Array<[string, Fields, string]> = [
      ['another data type than a message', { dataType: 2 }, 'UnsupportedDataType'],
      ['a message that is not UTF-8', { signData: Uint8Array.of(0x68, 0xff, 0x69) }, 'InvalidMessage'],
      ['a fingerprint that is another device\'s', { fingerprint: '78230804' }, 'MasterFingerprintMismatch']
    ]
    for (const [name, fields, expected] of cases) expect(await word(registryRequest(fields)), name).toBe(expected)
    const keys = keystone()
    expect(await word(['ur:btc-sign-request/oeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoeaoea'], keys)).toBe('CorruptCode')
    expect(keys.messages).toEqual([])
  })

  it('refuses a request that is not one: a part of another type, a map with no message, a path that is no path', async () => {
    const item = (...entries: Array<[number, unknown]>): string[] => new UREncoder(new UR(Buffer.from(encode(new Map<number, unknown>(entries) as never)), 'btc-sign-request'), 400).encodeWhole()
    const id = new Tagged(37, Uint8Array.from({ length: 16 }, (_, at) => at))
    const path = new Tagged(304, new Map<number, unknown>([[1, [84, true, 0, true, 0, true, 0, false, 0, false]], [2, 1]]) as never)
    expect(await word(item([1, id], [3, 1], [4, [path]]))).toBe('InvalidSignData')
    expect(await word(item([1, id], [2, Uint8Array.of(1)], [3, 1], [4, []]))).toBe('InvalidHDPath')
    expect(await word(item([1, id], [2, Uint8Array.of(1)], [3, 1], [4, [new Tagged(304, new Map([[1, [84, true]]]) as never)]]))).toBe('InvalidMasterFingerprint')
    expect(await word(item([1, new Tagged(37, Uint8Array.of(1))], [2, Uint8Array.of(1)], [3, 1], [4, [path]]))).toBe('InvalidRequestId')
    expect(() => readCode(['ur:eth-sign-request/oeaoeaoeao'], 'btc-sign-request')).toThrow(new Refusal('UnsupportedType'))
  })
})

describe('a Bitcoin message the software Keystone signs', () => {
  it('answers a btc-signature the registry reads, for the request\'s id, with the key at the path and a header of the first group', async () => {
    for (const path of ["m/44'/0'/0'/0/0", "m/49'/0'/0'/0/3", "m/84'/0'/0'/1/9", "m/86'/0'/0'/0/0"]) {
      const keys = keystone()
      const answered = await keys.exchange({ parts: registryRequest({ paths: [path] }) })
      expect(answered, path).toMatchObject({ ok: true })
      const decoder = new URDecoder()
      for (const part of keys.lastParts) decoder.receivePart(part.toLowerCase())
      const read = BtcSignature.fromCBOR(decoder.resultUR().cbor)
      expect(hex(read.getRequestId())).toBe(REQUEST_ID)
      expect(hex(read.getPublicKey())).toBe(hex(device.node(path).publicKey))
      const signature = Uint8Array.from(read.getSignature())
      // The firmware writes 27 + 4 + the recovery id for a compressed key, whatever the address: so for a BIP-84 or BIP-86 path too.
      expect(signature).toHaveLength(65)
      expect(signature[0] as number).toBeGreaterThanOrEqual(31)
      expect(signature[0] as number).toBeLessThanOrEqual(34)
      expect(hex(recoveredKey(signature, text('Hello crypto world!'), 'pkh') as Uint8Array), path).toBe(hex(device.node(path).publicKey))
      expect(secp256k1.verify(signature.subarray(1), signedMessageDigest(text('Hello crypto world!')), device.node(path).publicKey, { prehash: false, lowS: true })).toBe(true)
    }
  })

  it('signs with the key at the first path of several, shows the address it was given without checking it, and takes none', async () => {
    const keys = keystone()
    expect(await keys.exchange({ parts: registryRequest({ paths: ["m/84'/0'/0'/0/0", "m/84'/0'/0'/0/1"], addresses: ['bc1q-not-the-key'] }) })).toMatchObject({ ok: true })
    expect(await keys.exchange({ parts: registryRequest({ addresses: undefined }) })).toMatchObject({ ok: true })
    expect(keys.messages.map((request) => [request.paths, request.addresses.length])).toEqual([[2, 1], [1, 0]])
    expect(keys.messages[0]?.path).toBe("m/84'/0'/0'/0/0")
  })

  it('answers as one code of many parts, in the order a camera gives them, and its switches bend what the answer says', async () => {
    const keys = keystone()
    keys.switches.answerFragment = 50
    expect(await keys.exchange({ parts: registryRequest() })).toMatchObject({ ok: true })
    expect(keys.lastParts.length).toBeGreaterThan(1)
    expect(keys.lastParts.every((part) => part === part.toUpperCase())).toBe(true)
    const bent = keystone()
    bent.switches.header = 99
    bent.switches.noRequestId = true
    bent.switches.publicKey = Uint8Array.of(1, 2, 3)
    await bent.exchange({ parts: registryRequest() })
    const decoder = new URDecoder()
    for (const part of bent.lastParts) decoder.receivePart(part.toLowerCase())
    const map = decode(Uint8Array.from(decoder.resultUR().cbor)) as Map<number, unknown>
    expect(map.has(1)).toBe(false)
    expect((map.get(2) as Uint8Array)[0]).toBe(99)
    expect(hex(map.get(3) as Uint8Array)).toBe('010203')
  })
})

describe('a BIP-322 to_sign PSBT through the branch every PSBT takes', () => {
  const key = keyOf(device, 'wpkh', 0)
  const { account } = pairedAccount(device)
  const prepared: any = prepareBip322(account, messageRequest('btc-bip322', key.path, frame(addressOf('wpkh', key.publicKey), 'Hello World')))

  it('signs it, as the Keystone documentation says it does, and writes the signature on its one input', async () => {
    const keys = keystone()
    expect(await keys.exchange(shownCode(prepared.item))).toMatchObject({ ok: true })
    expect(keys.psbts).toHaveLength(1)
    expect(keys.refusals).toEqual([])
  })

  it('shows an input whose two statements of the output it spends agree and whose previous transaction is the outpoint\'s, which the library a device reads a PSBT with requires', async () => {
    const keys = keystone()
    expect(await keys.exchange(shownCode(prepared.item))).toMatchObject({ ok: true })
    const tx: any = readPsbt(keys.psbts[0]?.psbt as Uint8Array)
    const input = tx.getInput(0)
    const spent = input.nonWitnessUtxo.outputs[input.index]
    expect(spent.amount).toBe(input.witnessUtxo.amount)
    expect(hex(spent.script)).toBe(hex(input.witnessUtxo.script))
    expect(spent.amount).toBe(0n)
  })

  it('refuses it for a device whose fingerprint the request does not name', async () => {
    const keys = new SoftKeystone(seedOf('another party'))
    expect(await keys.exchange(shownCode(prepared.item))).toEqual({ ok: false, reason: 'rejected' })
    expect(keys.refusals).toEqual(['NoInputToSign'])
  })
})
