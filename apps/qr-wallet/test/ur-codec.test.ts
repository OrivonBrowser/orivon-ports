import { describe, expect, it } from 'vitest'
import { Buffer, CryptoPSBT, EthSignRequest } from '../site/vendor/ur.js'
import { createDecoder, encodeUR, MAX_PARTS, NOT_READ, NOT_THIS_STEP, READ_TYPES, TOO_LARGE, UNREADABLE } from '../site/account/ur-codec.js'
import { BCR_HDKEY_TESTNET, KEYSTONE_ACCOUNT, KEYSTONE_3_PRO_MULTI_ACCOUNTS } from './support/ur-vectors.ts'
import { ABANDON_SEED, SoftwareDevice } from './support/software-device.ts'

// BCR-2020-005 (Blockchain Commons Research, BSD-2-Clause-Patent): a `seed` UR, whole and as the first part of a multipart, which no
// QR Wallet step reads.
const SEED_UR = 'ur:seed/oyadgdstaslplabghydrpfmkbggufgludprfgmamdpwmox'
const SEED_PART = 'ur:seed/1-3/lpadaxcsencylobemohsgmoyadhdeynteelblrcygldwvarflojtcywyjydmylgdsa'

const { EthDataType } = await import('../site/vendor/ur.js') as unknown as { EthDataType: { transaction: number } }
const device = new SoftwareDevice(ABANDON_SEED)
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const psbtBytes = Uint8Array.from({ length: 700 }, (_x, at) => (at * 7 + 3) & 0xff)

/** A deterministic shuffle, so that a failure is the same failure next time. */
function shuffled<T> (items: T[], seed = 12345): T[] {
  const copy = [...items]
  let state = seed
  for (let at = copy.length - 1; at > 0; at -= 1) {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    const to = state % (at + 1)
    ;[copy[at], copy[to]] = [copy[to] as T, copy[at] as T]
  }
  return copy
}

describe('showing a registry item as a code', () => {
  it('shows an item that fits one fragment as the one part the registry publishes', () => {
    const request = encodeUR(new CryptoPSBT(Buffer.from('70736274ff', 'hex')))
    expect(request).toMatchObject({ type: 'crypto-psbt', partCount: 1, single: true })
    expect(request.nextPart()).toBe(request.nextPart())
    expect(request.nextPart()).toMatch(/^ur:crypto-psbt\/[a-z]+$/)
  })

  it('cuts a larger one into parts of one fragment size, and goes on past the last with the fountain code\'s mixed parts', () => {
    const request = encodeUR(new CryptoPSBT(Buffer.from(psbtBytes)), { fragmentSize: 100 })
    expect(request).toMatchObject({ type: 'crypto-psbt', single: false })
    expect(request.partCount).toBeGreaterThanOrEqual(7)
    const parts = Array.from({ length: request.partCount + 5 }, () => request.nextPart())
    expect(new Set(parts).size).toBe(parts.length)
    for (const [at, part] of parts.entries()) expect(part.startsWith(`ur:crypto-psbt/${String(at + 1)}-${String(request.partCount)}/`), part).toBe(true)
  })

  it('refuses what the device cannot take: more than 14 KiB of CBOR, more than 256 parts, a fragment that is no size', () => {
    const big = new CryptoPSBT(Buffer.from(new Uint8Array(14_400)))
    expect(() => encodeUR(big)).toThrowError(expect.objectContaining({ code: 'too-large', message: TOO_LARGE }))
    const long = new CryptoPSBT(Buffer.from(new Uint8Array(3000).fill(9)))
    expect(() => encodeUR(long, { fragmentSize: 10 })).toThrowError(expect.objectContaining({ code: 'too-large' }))
    expect(() => encodeUR(new CryptoPSBT(Buffer.from(psbtBytes)), { fragmentSize: 9 })).toThrowError(RangeError)
    expect(() => encodeUR(new CryptoPSBT(Buffer.from(psbtBytes)), { fragmentSize: 100.5 })).toThrowError(RangeError)
    expect(encodeUR(long, { fragmentSize: 10, maxParts: 1000 }).partCount).toBeGreaterThan(256)
  })

  it('writes a request of the Ethereum registry, which the same decoder reads', () => {
    const request = EthSignRequest.constructETHRequest(Buffer.from('f8', 'hex'), EthDataType.transaction, "M/44'/60'/0'/0/0", device.fingerprint, '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', 1)
    expect(encodeUR(request)).toMatchObject({ type: 'eth-sign-request', single: true })
  })
})

describe('reading the parts of a code', () => {
  const account = device.accountCode([["m/84'/0'/0'", ['wpkh']], ["m/44'/0'/0'", ['pkh']], ["m/86'/0'/0'", ['tr']]])
  const item = new CryptoPSBT(Buffer.from(psbtBytes))

  it('finishes a code whose parts come in any order, with repeats, and reports progress that only grows', () => {
    const request = encodeUR(item, { fragmentSize: 80 })
    const parts = Array.from({ length: request.partCount }, () => request.nextPart())
    const decoder = createDecoder()
    expect(decoder.state()).toEqual({ progress: 0, complete: false })
    let last = 0
    for (const part of shuffled([...parts, parts[0] as string, parts[2] as string])) {
      const state = decoder.receive(part)
      expect(state.error).toBeUndefined()
      expect(state.progress).toBeGreaterThanOrEqual(last)
      last = state.progress
      if (state.complete) break
    }
    const done = decoder.state()
    expect(done).toMatchObject({ complete: true, progress: 1, type: 'crypto-psbt', wireType: 'crypto-psbt' })
    expect(hex(done.cbor as Uint8Array)).toBe(hex(item.toCBOR()))
    expect(last).toBe(1)
  })

  it('finishes from the fountain code\'s mixed parts when the pure ones were missed', () => {
    const request = encodeUR(item, { fragmentSize: 80 })
    const parts = Array.from({ length: request.partCount * 4 }, () => request.nextPart())
    const decoder = createDecoder()
    for (const part of parts.slice(2)) {
      if (parts.indexOf(part) % 3 === 0) continue
      if (decoder.receive(part).complete) break
    }
    expect(hex(decoder.state().cbor as Uint8Array)).toBe(hex(item.toCBOR()))
  })

  it('reads the upper case a QR code is drawn in, and a part with spaces around it', () => {
    const decoder = createDecoder()
    expect(decoder.receive(`  ${KEYSTONE_3_PRO_MULTI_ACCOUNTS}\n`)).toMatchObject({ complete: true, type: 'crypto-multi-accounts' })
    expect(createDecoder().receive(account.toUpperCase())).toMatchObject({ complete: true, type: 'crypto-account' })
  })

  it('reads the version 2 names of a key and a PSBT as the version 1 types, and says which name it saw', () => {
    expect(createDecoder().receive(BCR_HDKEY_TESTNET)).toMatchObject({ complete: true, type: 'crypto-hdkey', wireType: 'hdkey' })
    const psbt = encodeUR(new CryptoPSBT(Buffer.from('70736274ff', 'hex'))).nextPart().replace('ur:crypto-psbt/', 'ur:psbt/')
    expect(createDecoder().receive(psbt)).toMatchObject({ complete: true, type: 'crypto-psbt', wireType: 'psbt' })
    expect(READ_TYPES).toMatchObject({ hdkey: 'crypto-hdkey', psbt: 'crypto-psbt' })
    expect(Object.isFrozen(READ_TYPES)).toBe(true)
  })

  it('reads the Ethereum and Bitcoin signatures a device answers with, and no request: those the device is given are not read back', () => {
    for (const type of ['eth-signature', 'eth-batch-signature', 'btc-signature']) expect(READ_TYPES, type).toHaveProperty([type], type)
    expect(Object.keys(READ_TYPES)).not.toContain('eth-sign-request')
    expect(createDecoder().receive(encodeUR(EthSignRequest.constructETHRequest(Buffer.from('f8', 'hex'), EthDataType.transaction, "M/44'/60'/0'/0/0", device.fingerprint, '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', 1)).nextPart()).error).toMatchObject({ code: 'not-read', message: NOT_READ })
  })
})

describe('refusing what the QR Wallet does not read', () => {
  it.each([
    ['a UR type no step reads', SEED_UR],
    ['a part of one', SEED_PART],
    ['a web address', 'https://example.com/?ur=crypto-psbt'],
    ['text that looks like a type but is a property of every object', 'ur:constructor/oyadgdstaslplabghydrpfmkbggufgludprfgmamdpwmox'],
    ['a type with a part count of nothing', 'ur:crypto-psbt/1-0/lpadaxcsencylobemohsgmoyadhdeynteelblrcygldwvarflojtcywyjydmylgdsa'],
    ['a part of a code that claims more parts than a QR code has ever carried', `ur:crypto-psbt/1-${String(MAX_PARTS + 1)}/lpadaxcsencylobemohsgmoyadhdeynteelblrcygldwvarflojtcywyjydmylgdsa`],
    ['a part with no Bytewords', 'ur:crypto-psbt/1-3/'],
    ['nothing', '']
  ])('says so, in the words a panel shows, for %s', (_name, text) => {
    const decoder = createDecoder()
    const state = decoder.receive(text)
    expect(state.error).toEqual({ code: 'not-read', message: NOT_READ })
    expect(state).toMatchObject({ complete: false, progress: 0 })
  })

  it('says so for a value that is no text at all', () => {
    expect(createDecoder().receive(undefined as unknown as string).error).toMatchObject({ code: 'not-read' })
    expect(createDecoder().receive({} as unknown as string).error).toMatchObject({ code: 'not-read' })
    expect(createDecoder().receive('ur:crypto-psbt/' + 'a'.repeat(9000)).error).toMatchObject({ code: 'not-read' })
  })

  it('tells a code of a type another step reads from one nothing reads, when the step names what it needs', () => {
    const decoder = createDecoder({ accept: ['crypto-psbt'] })
    expect(decoder.receive(KEYSTONE_ACCOUNT).error).toEqual({ code: 'wrong-type', message: NOT_THIS_STEP })
    expect(decoder.receive(SEED_UR).error).toEqual({ code: 'not-read', message: NOT_READ })
    expect(createDecoder({ accept: ['crypto-hdkey'] }).receive(BCR_HDKEY_TESTNET).complete).toBe(true)
  })

  it('keeps the code in progress when a part of another arrives, and starts over when told to', () => {
    const request = encodeUR(new CryptoPSBT(Buffer.from(psbtBytes)), { fragmentSize: 80 })
    const decoder = createDecoder()
    const first = decoder.receive(request.nextPart())
    expect(first.progress).toBeGreaterThan(0)
    const stray = decoder.receive(KEYSTONE_ACCOUNT)
    expect(stray).toMatchObject({ ignored: true, error: { code: 'other-code' } })
    expect(stray.progress).toBe(first.progress)
    decoder.reset()
    expect(decoder.state().progress).toBe(0)
    expect(decoder.receive(KEYSTONE_ACCOUNT).complete).toBe(true)
  })

  it('keeps going past a part whose Bytewords or checksum are wrong, and says the code could not be read', () => {
    const request = encodeUR(new CryptoPSBT(Buffer.from(psbtBytes)), { fragmentSize: 80 })
    const parts = Array.from({ length: request.partCount }, () => request.nextPart())
    const decoder = createDecoder()
    decoder.receive(parts[0] as string)
    const damaged = (parts[1] as string).slice(0, -6) + 'aaaaaa'
    expect(decoder.receive(damaged).error).toEqual({ code: 'unreadable', message: UNREADABLE })
    for (const part of parts.slice(1)) decoder.receive(part)
    expect(decoder.state().complete).toBe(true)
  })

  it('finishes a code once and then ignores every part of it', () => {
    const decoder = createDecoder()
    expect(decoder.receive(KEYSTONE_ACCOUNT).complete).toBe(true)
    expect(decoder.receive(KEYSTONE_ACCOUNT)).toMatchObject({ complete: true, ignored: true })
    expect(decoder.receive(SEED_UR)).toMatchObject({ complete: true, ignored: true })
  })
})
