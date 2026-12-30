import { describe, expect, it } from 'vitest'
import { MAX_ANSWER_PARTS, MAX_PART_CHARS, readAnswer, shownCbor, shownCode } from '../site/account/device.js'
import { createDecoder, MAX_SHOWN_CBOR, MAX_SHOWN_PARTS, UrError } from '../site/account/ur-codec.js'
import { Buffer, EthSignRequest, ETHSignature } from '../site/vendor/ur.js'
import { SoftwareDevice, ABANDON_SEED } from './support/software-device.ts'

const { EthDataType } = await import('../site/vendor/ur.js') as unknown as { EthDataType: { personalMessage: number } }

// The device as the host sees it: the code shown to it, and the parts it shows back.

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const request = (length: number): InstanceType<typeof EthSignRequest> => EthSignRequest.constructETHRequest(Buffer.alloc(length, 0x61), EthDataType.personalMessage, "M/44'/60'/0'/0/0", '12345678', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', undefined, undefined, 'Orivon')
const signature = (): InstanceType<typeof ETHSignature> => new ETHSignature(Buffer.alloc(65, 7), Buffer.from('9b1deb4d3b7d4bad9bdd2b0d7b3dcb6d', 'hex'))

describe('the code shown to the device', () => {
  it('is the parts that carry the request, at the fragment size asked, with the request\'s own CBOR and type', () => {
    const item = request(1000)
    const shown = shownCode(item, { fragmentSize: 100 })
    expect(shown).toMatchObject({ type: 'eth-sign-request', fragmentSize: 100 })
    expect(shown.partCount).toBe(Math.ceil(item.toCBOR().length / 100))
    expect(shown.parts).toHaveLength(shown.partCount)
    expect(hex(shown.cbor)).toBe(hex(item.toCBOR()))
    expect(shown.parts[0]).toMatch(new RegExp(`^ur:eth-sign-request/1-${String(shown.partCount)}/`))
    const decoder = createDecoder()
    for (const part of shown.parts) decoder.receive(part)
    expect(decoder.state().complete).toBe(false)
  })

  it('is a single part, as it is, when the request fits one fragment', () => {
    const shown = shownCode(request(20), { fragmentSize: 200 })
    expect(shown.partCount).toBe(1)
    expect(shown.parts[0]).toMatch(/^ur:eth-sign-request\/[a-z]+$/)
  })

  it('is the same code from the registry item and from its CBOR, so that a page across the bridge can show it at another size', () => {
    const item = request(900)
    for (const fragmentSize of [50, 200, 700]) {
      const a = shownCode(item, { fragmentSize })
      const b = shownCbor('eth-sign-request', item.toCBOR(), { fragmentSize })
      expect(b.parts).toEqual(a.parts)
      expect(hex(b.cbor)).toBe(hex(a.cbor))
    }
  })

  it('goes on after its last part with mixed parts, starting again for each stream, and leaves the parts alone', () => {
    const shown = shownCode(request(500), { fragmentSize: 100 })
    const stream = Array.from({ length: shown.partCount + 3 }, () => shown.nextPart())
    expect(stream.slice(0, shown.partCount)).toEqual(shown.parts)
    expect(stream.slice(shown.partCount).map((part) => Number(/\/(\d+)-\d+\//.exec(part)?.[1]))).toEqual([shown.partCount + 1, shown.partCount + 2, shown.partCount + 3])
    expect(shown.parts).toHaveLength(shown.partCount)
    // The first part of any new code is the first part again.
    expect(shownCode(request(500), { fragmentSize: 100 }).nextPart()).toBe(shown.parts[0])
  })

  it('cannot be changed by the one it is given to', () => {
    const shown = shownCode(request(500), { fragmentSize: 100 })
    expect(Object.isFrozen(shown)).toBe(true)
    expect(Object.isFrozen(shown.parts)).toBe(true)
  })

  it('is refused past what the device reads: more than 14 KiB of CBOR, more than 256 parts, and a part of more than 1536 characters', () => {
    const overhead = request(1000).toCBOR().length - 1000
    expect(() => shownCode(request(MAX_SHOWN_CBOR - overhead))).not.toThrow()
    expect(() => shownCode(request(MAX_SHOWN_CBOR - overhead + 1))).toThrow(UrError)
    expect(() => shownCode(request(MAX_SHOWN_PARTS * 10 - overhead), { fragmentSize: 10 })).not.toThrow()
    try {
      shownCode(request(MAX_SHOWN_PARTS * 10 - overhead + 1), { fragmentSize: 10 })
      expect.unreachable()
    } catch (error) {
      expect(error).toMatchObject({ name: 'UrError', code: 'too-large' })
    }
    expect(MAX_PART_CHARS).toBe(1536)
    expect(() => shownCode(request(3000), { fragmentSize: 700 })).not.toThrow()
    expect(() => shownCode(request(3000), { fragmentSize: 800 })).toThrow(RangeError)
    for (const fragmentSize of [9, 4001, 1.5, Number.NaN]) expect(() => shownCode(request(100), { fragmentSize }), String(fragmentSize)).toThrow(RangeError)
  })
})

describe('the code the device shows back', () => {
  const parts = (item: any, size = 20): string[] => item.toUREncoder(size).encodeWhole()

  it('is read from its parts in any order, repeated, with frames between them that are not parts', () => {
    const whole = parts(signature())
    expect(whole.length).toBeGreaterThan(3)
    const read = readAnswer(['junk', ...[...whole].reverse(), whole[0], '', whole[1]], ['eth-signature'])
    expect(read?.type).toBe('eth-signature')
    expect(hex(read?.cbor as Uint8Array)).toBe(hex(signature().toCBOR()))
    expect(readAnswer(whole.map((part) => part.toUpperCase()), ['eth-signature'])?.type).toBe('eth-signature')
  })

  it('is no answer when it is not whole, not of the type the step takes, or not parts at all', () => {
    const whole = parts(signature())
    expect(readAnswer(whole.slice(1), ['eth-signature'])).toBeNull()
    expect(readAnswer(whole, ['btc-signature'])).toBeNull()
    expect(readAnswer(new SoftwareDevice(ABANDON_SEED).hdkeyCode("m/44'/60'/0'"), ['eth-signature'])).toBeNull()
    for (const nothing of [undefined, null, 'ur:eth-signature/x', {}, [], [7], [undefined]]) expect(readAnswer(nothing, ['eth-signature'])).toBeNull()
    expect(readAnswer(Array.from({ length: MAX_ANSWER_PARTS + 1 }, () => whole[0]), ['eth-signature'])).toBeNull()
  })

  it('is the first whole code, and what comes after it is no part of the answer', () => {
    const first = parts(signature())
    const later = parts(new ETHSignature(Buffer.alloc(65, 9), Buffer.from('9b1deb4d3b7d4bad9bdd2b0d7b3dcb6d', 'hex')))
    expect(hex(readAnswer([...first, ...later], ['eth-signature'])?.cbor as Uint8Array)).toBe(hex(signature().toCBOR()))
  })
})
