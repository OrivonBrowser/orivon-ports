import { describe, expect, it } from 'vitest'
import { Buffer, CryptoKeypath, ETHBatchSignRequest, EthSignRequest, PathComponent, UR, UREncoder, URDecoder } from '../site/vendor/ur.js'
import { ABANDON_SEED } from './support/software-device.ts'
import { checkBatch, readBatchRequests } from './soft-keystone/batch.ts'
import { decode, Tagged } from './soft-keystone/cbor.ts'
import type { Cbor } from './soft-keystone/cbor.ts'
import { readCode, Refusal } from './soft-keystone/firmware.ts'
import type { DeviceRequest } from './soft-keystone/firmware.ts'
import { SoftKeystone } from './soft-keystone/index.ts'
import { eip1559Transaction, legacyTransaction } from './soft-keystone/rlp.ts'
import { keccak_256, secp256k1 } from './support/vendored.ts'

// The software Keystone's batch side against what is published of the registry and of the firmware: it reads the registry's own batch
// request, applies `rule_swap` as `batch_tx_rules.rs` states it (and as its own unit tests do), refuses what `eth_check_batch_tx` refuses,
// and answers an `eth-batch-signature` of one signature for each request, in order, each with its own request id.

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const unhex = (value: string): Uint8Array => Uint8Array.from(Buffer.from(value, 'hex'))
const keystone = (): SoftKeystone => new SoftKeystone(ABANDON_SEED)

// `ur-registry`'s EthBatchSignRequest tests (MIT): a batch of one legacy transaction, and of one EIP-1559 transaction.
const LEGACY_UR = 'ur:eth-batch-sign-request/oyadlytaadmeoladtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaohdgryagalalnascsgljpnbaelfdibemwaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaelaoxlbjyihjkjyeyaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaehnaehglalalaaxadaaadahtaaddyoeadlecsdwykadykadykaewkadwkaocybgeehfksatisjnihjyhsjnhsjkjekoamykvw'
const TYPED_UR = 'ur:eth-batch-sign-request/oyadlytaadmeoladtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaohdktaoyajylfpdinadlrcasnihaelrmdaoytaelfgmaymwfgpdenoltllabttepynyjemegsmhglyaadkgfdsplobtsgsrguwpcpknaelartadnbfnwmswgrgrtllpiorlcxhdmswnynldcpsrwnfwenjeeyenzooyinrnonpyltgmlrnbgmmetnwlcwbehtsartuoghkkwpwnweksmhtafndrpavydsmdwnvswprfmooxdmhtaxaaaacfpdinahtaaddyoeadlecsdwykcsfnykaeykaewkaewkaocygmjyflaxatjeiajljpihcxkthsjzjzihjyfsbswdvd'

// The call data of `rule_swap`'s own unit tests, 136 hex characters each (an approval of 0 and of 1, and a transfer, which is no approval).
const ZEROS = '0'.repeat(128)
const APPROVE_0 = `095ea7b3${ZEROS}`
const APPROVE_1 = `095ea7b3${ZEROS.slice(0, -1)}1`
const TRANSFER_1 = `a9059cbb${ZEROS.slice(0, -1)}1`

const PATH = "m/44'/60'/0'/0/0"
const path = (text: string): Array<InstanceType<typeof PathComponent>> => text.slice(2).split('/').map((part) => new PathComponent({ index: parseInt(part, 10), hardened: part.endsWith("'") }))
const request = (id: number): Uint8Array => Uint8Array.from({ length: 16 }, (_, at) => id + at)

interface Element {
  readonly data?: string
  readonly typed?: boolean
  readonly dataType?: number
  readonly path?: string
  readonly fingerprint?: string | null
  readonly signData?: Uint8Array
}

/** One element of a batch as the registry writes it, with what a test bends. */
function element (at: number, fields: Element = {}): InstanceType<typeof EthSignRequest> {
  const fingerprint = fields.fingerprint === undefined ? keystone().fingerprint : fields.fingerprint
  const typed = fields.typed ?? true
  const data = unhex(fields.data ?? '')
  return new EthSignRequest({
    requestId: Buffer.from(request(at * 16)),
    signData: Buffer.from(fields.signData ?? (typed ? eip1559Transaction({ chain: 1, nonce: at, data }) : legacyTransaction({ chain: 1, nonce: at, data }))),
    dataType: fields.dataType ?? (typed ? 4 : 1),
    chainId: 1,
    derivationPath: new CryptoKeypath(path(fields.path ?? PATH), fingerprint === null ? undefined : Buffer.from(fingerprint, 'hex')),
    origin: 'test'
  })
}

const batchCbor = (elements: Element[]): Uint8Array => Uint8Array.from(new ETHBatchSignRequest(elements.map((fields, at) => element(at, fields))).toCBOR())
const partsOf = (cbor: Uint8Array, fragment = 200, type = 'eth-batch-sign-request'): string[] => new UREncoder(new UR(Buffer.from(cbor), type), fragment).encodeWhole()
const requestsOf = (elements: Element[]): DeviceRequest[] => readBatchRequests(batchCbor(elements))
const SWAP: Element = { data: 'deadbeef' }

/** The word the firmware refuses a batch with, or null when it takes it. */
function refusal (elements: Element[], own = keystone().master): string | null {
  try {
    checkBatch(requestsOf(elements), own)
    return null
  } catch (error) {
    if (error instanceof Refusal) return error.word
    throw error
  }
}

describe('the batch the registry publishes', () => {
  it.each([['a legacy transaction', LEGACY_UR, 1, 0x12345678, 'metamask'], ['an EIP-1559 transaction', TYPED_UR, 4, 0x52744703, 'core wallet']] as const)('reads a batch of %s, request by request, as the registry wrote it', (_name, text, dataType, fingerprint, origin) => {
    const decoder = new URDecoder()
    decoder.receivePart(text)
    const read = readBatchRequests(Uint8Array.from(decoder.resultUR().cbor))
    expect(read).toHaveLength(1)
    expect(read[0]).toMatchObject({ dataType, fingerprint, origin })
    expect(hex(read[0]?.requestId as Uint8Array)).toBe('9b1deb4d3b7d4bad9bdd2b0d7b3dcb6d')
  })

  it('reads the code under the firmware\'s limits, as a code of its own type', () => {
    expect(hex(readCode(partsOf(batchCbor([SWAP]), 200), 'eth-batch-sign-request'))).toBe(hex(batchCbor([SWAP])))
    expect(() => readCode(partsOf(batchCbor([SWAP])), 'eth-sign-request')).toThrow(Refusal)
  })
})

describe('the firmware\'s rule for a batch', () => {
  it('takes one transaction of any call, and the shapes `batch_tx_rules.rs` tests: three that revoke, approve and swap', () => {
    expect(refusal([SWAP])).toBeNull()
    expect(refusal([{ data: APPROVE_0 }, { data: APPROVE_1 }, { data: TRANSFER_1 }])).toBeNull()
    expect(refusal([{ data: APPROVE_1 }, SWAP])).toBeNull()
  })

  it('refuses none, four, two whose first is a transfer, and three whose first approves 1, each as an invalid swap transaction', () => {
    expect(refusal([])).toBe('InvalidHDPath')
    expect(refusal(Array.from({ length: 4 }, () => ({ data: '' })))).toBe('InvalidSwapTransaction')
    expect(refusal([{ data: TRANSFER_1 }, { data: TRANSFER_1 }])).toBe('InvalidSwapTransaction')
    expect(refusal([{ data: APPROVE_1 }, { data: APPROVE_1 }, { data: TRANSFER_1 }])).toBe('InvalidSwapTransaction')
  })

  it('refuses a second of three that is no approval, and a first that is an approval one byte too long or short', () => {
    expect(refusal([{ data: APPROVE_0 }, { data: TRANSFER_1 }, SWAP])).toBe('InvalidSwapTransaction')
    expect(refusal([{ data: `${APPROVE_1}00` }, SWAP])).toBe('InvalidSwapTransaction')
    expect(refusal([{ data: APPROVE_1.slice(0, -2) }, SWAP])).toBe('InvalidSwapTransaction')
  })

  it('refuses a request that is not for this device, another path or no path, a message, and a typed transaction of another type', () => {
    expect(refusal([SWAP], { fingerprint: 1 })).toBe('MasterFingerprintMismatch')
    expect(refusal([{ ...SWAP, fingerprint: null }])).toBe('InvalidMasterFingerprint')
    expect(refusal([{ data: APPROVE_1 }, { ...SWAP, path: "m/44'/60'/0'/0/1" }])).toBe('InvalidHDPath')
    expect(refusal([{ ...SWAP, path: "m/84'/0'/0'/0/0" }])).toBe('InvalidHDPath')
    expect(refusal([{ ...SWAP, dataType: 3, signData: new TextEncoder().encode('hello') }])).toBe('UnsupportedTransaction')
    expect(refusal([{ ...SWAP, dataType: 2, signData: new TextEncoder().encode('{}') }])).toBe('UnsupportedTransaction')
    expect(refusal([{ ...SWAP, signData: Uint8Array.from([0x01, ...eip1559Transaction({ chain: 1 }).subarray(1)]) }])).toBe('UnsupportedTransaction')
    expect(refusal([{ ...SWAP, typed: false, dataType: 4 }])).toBe('UnsupportedTransaction')
  })
})

describe('what the device shows back', () => {
  const asked = async (keys: SoftKeystone, elements: Element[], fragment = 200) => await keys.exchange({ parts: partsOf(batchCbor(elements), fragment) })
  const SERIES: Element[] = [{ data: APPROVE_0 }, { data: APPROVE_1, typed: false }, SWAP]
  /** The answer's elements as the test's own reader sees them: each an `eth-signature` with its request id and signature bytes. */
  const read = (answered: { ok: boolean, parts?: readonly string[] }): Array<{ id: string, signature: Uint8Array }> => {
    const decoder = new URDecoder()
    for (const part of answered.parts ?? []) decoder.receivePart(part.toLowerCase())
    expect(decoder.resultUR().type).toBe('eth-batch-signature')
    const map = decode(Uint8Array.from(decoder.resultUR().cbor)) as Map<Cbor, Cbor>
    return (map.get(1) as Cbor[]).map((tagged) => {
      expect(tagged).toBeInstanceOf(Tagged)
      expect((tagged as Tagged).tag).toBe(402)
      const own = (tagged as Tagged).value as Map<Cbor, Cbor>
      return { id: hex(((own.get(1) as Tagged).value as Uint8Array)), signature: own.get(2) as Uint8Array }
    })
  }

  it('is one eth-signature for each request in the order asked, each with the id of its own request and the key\'s signature of its own transaction', async () => {
    const keys = keystone()
    const answered = await asked(keys, SERIES)
    expect(answered.ok).toBe(true)
    const items = read(answered)
    expect(items.map((item) => item.id)).toEqual([0, 1, 2].map((at) => hex(request(at * 16))))
    SERIES.forEach((fields, at) => {
      const body = fields.typed === false ? legacyTransaction({ chain: 1, nonce: at, data: unhex(fields.data ?? '') }) : eip1559Transaction({ chain: 1, nonce: at, data: unhex(fields.data ?? '') })
      const signature = items[at]?.signature as Uint8Array
      expect(secp256k1.verify(signature.slice(0, 64), keccak_256(body), keys.node(PATH).publicKey, { prehash: false, lowS: true }), String(at)).toBe(true)
    })
    expect(keys.batches).toHaveLength(1)
    expect(keys.refusals).toEqual([])
  })

  it('is the firmware\'s refusal, shown on its screen with nothing signed, for a batch outside the rule', async () => {
    const keys = keystone()
    expect(await asked(keys, [{ data: TRANSFER_1 }, SWAP])).toEqual({ ok: false, reason: 'rejected' })
    expect(await asked(keys, [{ data: APPROVE_0 }, { data: APPROVE_1 }, SWAP, SWAP])).toEqual({ ok: false, reason: 'rejected' })
    expect(keys.refusals).toEqual(['InvalidSwapTransaction', 'InvalidSwapTransaction'])
    expect(keys.answers).toEqual([])
    expect(keys.batches).toEqual([])
  })

  it('is refused for the limits of any code: more than 14 KiB, a fragment size that changes, an order of the parts that leaves one out', async () => {
    const keys = keystone()
    expect(await asked(keys, [{ data: APPROVE_1 }, { data: 'ab'.repeat(14_500) }])).toEqual({ ok: false, reason: 'rejected' })
    expect(keys.refusals).toEqual(['TooLarge'])
    const parts = partsOf(batchCbor(SERIES), 100)
    expect(parts.length).toBeGreaterThan(3)
    expect(await keys.exchange({ parts: parts.slice(0, -1) })).toEqual({ ok: false, reason: 'rejected' })
    expect(keys.refusals.at(-1)).toBe('Incomplete')
  })

  it('misbehaves as its switches say, for the host to refuse: another order, a signature over something else, another id, one left out, one repeated, one more', async () => {
    const order = async (set: (keys: SoftKeystone) => void): Promise<string[]> => {
      const keys = keystone()
      set(keys)
      return read(await asked(keys, SERIES)).map((item) => item.id)
    }
    const ids = [0, 1, 2].map((at) => hex(request(at * 16)))
    expect(await order((keys) => { keys.switches.batch.reverse = true })).toEqual([...ids].reverse())
    expect(await order((keys) => { keys.switches.batch.dropLast = true })).toEqual(ids.slice(0, 2))
    expect(await order((keys) => { keys.switches.batch.repeatFirst = true })).toEqual([ids[0], ids[1], ids[0]])
    expect(await order((keys) => { keys.switches.batch.extra = true })).toHaveLength(4)
    expect((await order((keys) => { keys.switches.batch.otherIdAt = 1 }))[1]).not.toBe(ids[1])
    const wrong = keystone()
    wrong.switches.batch.wrongAt = 2
    const items = read(await asked(wrong, SERIES))
    expect(secp256k1.verify((items[2]?.signature as Uint8Array).slice(0, 64), keccak_256(eip1559Transaction({ chain: 1, nonce: 2, data: unhex('deadbeef') })), wrong.node(PATH).publicKey, { prehash: false, lowS: true })).toBe(false)
    expect(secp256k1.verify((items[1]?.signature as Uint8Array).slice(0, 64), keccak_256(legacyTransaction({ chain: 1, nonce: 1, data: unhex(APPROVE_1) })), wrong.node(PATH).publicKey, { prehash: false, lowS: true })).toBe(true)
  })
})
