import { describe, expect, it } from 'vitest'
import { base58check, bytesToHex, sha256 } from '../site/vendor/bitcoin.js'
import { createDecoder } from '../site/account/ur-codec.js'
import { PairingError, readPairing } from '../site/account/pairing.js'
import {
  BCR_HDKEY_MASTER_PRIVATE, BCR_HDKEY_TESTNET, KEYSTONE_3_PRO_ETHEREUM, KEYSTONE_3_PRO_MULTI_ACCOUNTS, KEYSTONE_ACCOUNT, KEYSTONE_ACCOUNT_CBOR, KEYSTONE_ACCOUNT_XPUBS,
  KEYSTONE_HDKEY_MASTER_PRIVATE, KEYSTONE_HDKEY_TESTNET, KEYSTONE_MULTI_ACCOUNTS_CBOR, KEYSTONE_SOLANA_MULTI_ACCOUNTS
} from './support/ur-vectors.ts'
import { ABANDON_SEED, seedOf, SoftwareDevice } from './support/software-device.ts'
import { Buffer, CryptoHDKey, CryptoKeypath, CryptoMultiAccounts, PathComponent } from '../site/vendor/ur.js'

/** What a camera does with a code shown whole: every part given, the finished type and CBOR out. */
function scan (...parts: string[]): { type: string, cbor: Uint8Array } {
  const decoder = createDecoder()
  for (const part of parts) decoder.receive(part)
  const state = decoder.state()
  if (!state.complete) throw new Error('the code did not finish')
  return { type: state.type as string, cbor: state.cbor as Uint8Array }
}

const read = (text: string): ReturnType<typeof readPairing> => readPairing(scan(text))
const refusal = (text: string): string => {
  try {
    read(text)
  } catch (error) {
    if (error instanceof PairingError) return error.code
    throw error
  }
  throw new Error('the code was read')
}

/** The chain code and public key an extended key's Base58Check text holds (BIP-32: 4 version, 1 depth, 4 parent, 4 index, 32 chain code, 33 key). */
function xpubParts (xpub: string): { chainCode: string, publicKey: string } {
  const node: Uint8Array = base58check(sha256).decode(xpub)
  expect(node).toHaveLength(78)
  return { chainCode: bytesToHex(node.subarray(13, 45)), publicKey: bytesToHex(node.subarray(45, 78)) }
}

describe('the published codes', () => {
  it('reads the registry\'s own crypto-account: three keys it can use, each equal to the xpub the registry prints, three it leaves out', () => {
    const paired = read(KEYSTONE_ACCOUNT)
    expect(paired.fingerprint).toBe('37b5eed4')
    expect(paired.device).toEqual({ name: 'QR signer' })
    expect(paired.keys.map((key) => [key.path, key.kind])).toEqual([["m/44'/0'/0'", 'pkh'], ["m/49'/0'/0'", 'sh(wpkh)'], ["m/84'/0'/0'", 'wpkh']])
    for (const key of paired.keys) expect({ chainCode: key.chainCode, publicKey: key.publicKey }, key.path).toEqual(xpubParts(KEYSTONE_ACCOUNT_XPUBS[key.path] as string))
    expect(paired.skipped).toEqual([
      { path: "m/45'", reason: 'path-not-served' },
      { path: "m/48'/0'/0'/1'", reason: 'path-not-served' },
      { path: "m/48'/0'/0'/2'", reason: 'path-not-served' }
    ])
  })

  it('reads the same account from its CBOR, and a Keystone 3 Pro\'s multi-account code in the upper case a QR code shows it', () => {
    const hex = KEYSTONE_ACCOUNT_CBOR.toLowerCase()
    expect(readPairing({ type: 'crypto-account', cbor: Buffer.from(hex, 'hex') }).keys).toHaveLength(3)
    const paired = read(KEYSTONE_3_PRO_MULTI_ACCOUNTS)
    expect(paired.fingerprint).toBe('eb16731f')
    expect(paired.device).toEqual({ name: 'Keystone 3 Pro', firmware: '1.1.0' })
    expect(paired.keys).toEqual([{ ...KEYSTONE_3_PRO_ETHEREUM, kind: 'ethereum' }])
    expect(paired.skipped).toEqual([{ path: "m/44'/501'/0'", reason: 'path-not-served' }])
  })

  it('refuses a code whose keys it cannot use, whatever else it holds: Solana keys alone, whatever depth they declare', () => {
    expect(refusal(KEYSTONE_SOLANA_MULTI_ACCOUNTS)).toBe('no-usable-keys')
    const multi = readPairingError(() => readPairing({ type: 'crypto-multi-accounts', cbor: Buffer.from(KEYSTONE_MULTI_ACCOUNTS_CBOR, 'hex') }))
    expect(multi).toBe('no-usable-keys')
  })

  it('refuses the keys whose origin names no fingerprint of their device, in version 1 and version 2 names', () => {
    expect(refusal(KEYSTONE_HDKEY_TESTNET)).toBe('no-fingerprint')
    expect(refusal(BCR_HDKEY_TESTNET)).toBe('no-fingerprint')
  })

  it('refuses a master private key, in version 1 and version 2 names', () => {
    expect(refusal(KEYSTONE_HDKEY_MASTER_PRIVATE)).toBe('private-key')
    expect(refusal(BCR_HDKEY_MASTER_PRIVATE)).toBe('private-key')
  })
})

function readPairingError (run: () => unknown): string {
  try {
    run()
  } catch (error) {
    if (error instanceof PairingError) return error.code
    throw error
  }
  throw new Error('the code was read')
}

describe('a device in software, from the seed of the BIP-84 and BIP-86 vectors', () => {
  const device = new SoftwareDevice(ABANDON_SEED)

  it('pairs through crypto-hdkey (Keystone\'s MetaMask mode, Jade): one Ethereum key, with the name the key carries', () => {
    const paired = read(device.hdkeyCode("m/44'/60'/0'", { name: 'Keystone' }))
    expect(paired).toMatchObject({ fingerprint: device.fingerprint, device: { name: 'Keystone' }, skipped: [] })
    expect(paired.keys).toEqual([{ path: "m/44'/60'/0'", kind: 'ethereum', publicKey: bytesToHex(device.node("m/44'/60'/0'").publicKey), chainCode: bytesToHex(device.node("m/44'/60'/0'").chainCode) }])
    expect(read(device.hdkeyCode("m/84'/0'/0'")).keys.map((key) => key.kind)).toEqual(['wpkh'])
  })

  it.each([false, true])('pairs through crypto-account (Keystone\'s Bitcoin mode, SeedSigner, Passport): the four script kinds, Taproot too, outputs tagged: %s', (tagOutputs) => {
    const code = device.accountCode([
      ["m/44'/0'/0'", ['pkh']], ["m/49'/0'/0'", ['sh', 'wpkh']], ["m/84'/0'/0'", ['wpkh']], ["m/86'/0'/0'", ['tr']], ["m/84'/1'/0'", ['wpkh']]
    ], { tagOutputs })
    const paired = read(code)
    expect(paired.fingerprint).toBe(device.fingerprint)
    expect(paired.keys.map((key) => [key.path, key.kind])).toEqual([
      ["m/44'/0'/0'", 'pkh'], ["m/49'/0'/0'", 'sh(wpkh)'], ["m/84'/0'/0'", 'wpkh'], ["m/84'/1'/0'", 'wpkh'], ["m/86'/0'/0'", 'tr']
    ])
    for (const key of paired.keys) expect(key.publicKey).toBe(bytesToHex(device.node(key.path).publicKey))
  })

  it('pairs through crypto-multi-accounts (Keystone): Ethereum and Bitcoin in one code, with the device\'s own name and firmware', () => {
    const paired = read(device.multiAccountsCode(["m/44'/60'/0'", "m/84'/0'/0'", "m/86'/0'/0'", "m/44'/501'/0'"], { device: 'Keystone 3 Pro', firmware: '1.1.0' }))
    expect(paired.device).toEqual({ name: 'Keystone 3 Pro', firmware: '1.1.0' })
    expect(paired.keys.map((key) => key.kind)).toEqual(['ethereum', 'wpkh', 'tr'])
    expect(paired.skipped).toEqual([{ path: "m/44'/501'/0'", reason: 'path-not-served' }])
  })

  it('leaves out a key whose script is not its path\'s, and a multisig output, and still pairs the rest', () => {
    const paired = read(device.accountCode([["m/84'/0'/0'", ['wpkh']], ["m/84'/1'/0'", ['pkh']], ["m/48'/0'/0'/2'", ['wsh']]]))
    expect(paired.keys.map((key) => key.path)).toEqual(["m/84'/0'/0'"])
    expect(paired.skipped).toEqual([{ path: "m/84'/1'/0'", reason: 'script-not-served' }, { path: "m/48'/0'/0'/2'", reason: 'path-not-served' }])
  })

  it('refuses a key that carries a private key, or is a master key', () => {
    for (const options of [{ privateKey: true }, { master: true }]) expect(refusal(device.hdkeyCode("m/84'/0'/0'", options)), JSON.stringify(options)).toBe('private-key')
    expect(refusal(device.multiAccountsCode(["m/84'/0'/0'", "m/44'/60'/0'"], { privateKey: true }))).toBe('private-key')
  })

  it('refuses a key with no origin fingerprint, or fingerprint zero, and keys of two devices', () => {
    expect(refusal(device.hdkeyCode("m/84'/0'/0'", { noFingerprint: true }))).toBe('no-fingerprint')
    expect(refusal(device.accountCode([["m/84'/0'/0'", ['wpkh']]], { fingerprint: null }))).toBe('no-fingerprint')
    expect(refusal(device.accountCode([["m/84'/0'/0'", ['wpkh']]], { fingerprint: 0 }))).toBe('no-fingerprint')
    expect(refusal(device.multiAccountsCode(["m/84'/0'/0'"], { fingerprint: 0x01020304, noFingerprint: false }))).toBe('fingerprint-mismatch')
  })

  it('refuses a key whose depth is not its path\'s, and takes one whose depth is', () => {
    expect(refusal(device.hdkeyCode("m/84'/0'/0'", { depth: 4 }))).toBe('depth-mismatch')
    expect(refusal(device.hdkeyCode("m/84'/0'/0'", { depth: 2 }))).toBe('depth-mismatch')
    expect(read(device.hdkeyCode("m/84'/0'/0'", { depth: 3 })).keys).toHaveLength(1)
  })

  it('refuses a key that is not a point, a key with no chain code, and two different keys for one path', () => {
    const origin = new CryptoKeypath([84, 0, 0].map((index) => new PathComponent({ index, hardened: true })), Buffer.from(device.fingerprint, 'hex'))
    const hd = (key: Uint8Array, chainCode: Uint8Array | undefined): string => new CryptoHDKey({ isMaster: false, key: Buffer.from(key), chainCode: chainCode === undefined ? undefined : Buffer.from(chainCode), origin }).toUREncoder(100000).nextPart()
    expect(refusal(hd(Uint8Array.from([2, ...new Uint8Array(32).fill(255)]), new Uint8Array(32).fill(1)))).toBe('bad-key')
    expect(refusal(hd(device.node("m/84'/0'/0'").publicKey, undefined))).toBe('no-chain-code')
    expect(refusal(device.hdkeyCode("m/84'/0'/0'", { noChainCode: true }))).toBe('no-chain-code')
    const strange = new SoftwareDevice(seedOf('another')).key("m/84'/0'/0'", { noFingerprint: true })
    const ours = device.key("m/84'/0'/0'", { noFingerprint: true })
    const twice = (keys: unknown[]): string => new CryptoMultiAccounts(Buffer.from(device.fingerprint, 'hex'), keys, 'Keystone', undefined, undefined).toUREncoder(100000).nextPart()
    expect(refusal(twice([ours, strange]))).toBe('conflict')
    expect(read(twice([ours, ours])).keys).toHaveLength(1)
  })

  it('refuses a code that is no pairing, and one that is not what it says', () => {
    expect(() => readPairing({ type: 'crypto-psbt', cbor: Buffer.from('00', 'hex') })).toThrowError(expect.objectContaining({ code: 'not-pairing' }))
    expect(() => readPairing({ type: 'constructor', cbor: Buffer.from('00', 'hex') })).toThrowError(expect.objectContaining({ code: 'not-pairing' }))
    for (const type of ['crypto-hdkey', 'crypto-account', 'crypto-multi-accounts']) {
      expect(() => readPairing({ type, cbor: Buffer.from('ff00ff', 'hex') }), type).toThrowError(expect.objectContaining({ code: 'unreadable' }))
    }
  })

  it('shows the person a device name with no control or direction characters, bounded', () => {
    const paired = read(device.multiAccountsCode(["m/84'/0'/0'"], { device: `Key‮stone\n3\u0000 ${'x'.repeat(100)}` }))
    expect(paired.device.name).toBe(`Key stone 3 ${'x'.repeat(100)}`.slice(0, 40))
    expect(read(device.multiAccountsCode(["m/84'/0'/0'"], { device: ' \n ' })).device.name).toBe('QR signer')
  })
})
