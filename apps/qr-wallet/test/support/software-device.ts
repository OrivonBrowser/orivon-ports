// A signing device in software: from a seed it shows what a Keystone, a Jade or a SeedSigner shows to connect, written with the vendored
// registry (the pairing codes) and the vendored BIP-32 (the keys), as UR text. It is the device side of the pairing tests, and what later
// signing tests build their signers on. The device holds the seed; nothing under `site/` ever does.
import { HDKey, sha256 } from '../../site/vendor/bitcoin.js'
import { Buffer, CryptoHDKey, CryptoKeypath, CryptoMultiAccounts, DataItem, extend, PathComponent, UR, UREncoder } from '../../site/vendor/ur.js'

/** The BIP-39 seed of "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about", no passphrase. */
export const ABANDON_SEED = hexSeed('5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4')

function hexSeed (hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16))
}

/** A seed for a device told apart by a label: 32 bytes of the label's SHA-256. */
export const seedOf = (label: string): Uint8Array => sha256(new TextEncoder().encode(label))

/** The script names of the output descriptors a signer writes around a key, outermost first. */
export type Script = 'pkh' | 'sh' | 'wpkh' | 'tr' | 'wsh'
const SCRIPT_TAGS: Record<Script, number> = { sh: 400, wsh: 401, pkh: 403, wpkh: 404, tr: 409 }

export interface KeyOptions {
  /** Leave the device's fingerprint out of the key's origin (a crypto-account names it once, for all its keys). */
  readonly noFingerprint?: boolean
  /** The keypath's own `depth`, when it is not the number of its steps. */
  readonly depth?: number
  readonly name?: string
  /** Make the key a master key flagged as such, or a private key. */
  readonly master?: boolean
  readonly privateKey?: boolean
  /** Leave the chain code out. */
  readonly noChainCode?: boolean
}

export const fingerprintBuffer = (fingerprint: number): Buffer => {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(fingerprint, 0)
  return bytes
}

export const stepsOf = (path: string): Array<{ index: number, hardened: boolean }> =>
  path === 'm' ? [] : path.slice(2).split('/').map((part) => ({ index: parseInt(part, 10), hardened: part.endsWith("'") }))

/** The text of a UR as one part, or as the first `count` parts of a fountain. */
export function urText (item: { toUREncoder: (fragment: number) => { nextPart: () => string } }, fragment = 100_000): string {
  return item.toUREncoder(fragment).nextPart()
}

export function urParts (item: { toUREncoder: (fragment: number) => { encodeWhole: () => string[] } }, fragment: number): string[] {
  return item.toUREncoder(fragment).encodeWhole()
}

export class SoftwareDevice {
  readonly master: any

  constructor (readonly seed: Uint8Array) {
    this.master = HDKey.fromMasterSeed(seed)
  }

  /** The device's master fingerprint as eight hex digits. */
  get fingerprint (): string {
    return (this.master.fingerprint as number).toString(16).padStart(8, '0')
  }

  /** The node at a path of this seed, with its private key (the device keeps it; tests that sign use it). */
  node (path: string): any {
    return this.master.derive(path)
  }

  /** The key at `path` as the registry holds it. */
  key (path: string, options: KeyOptions = {}): any {
    const node = this.node(path)
    const origin = new CryptoKeypath(
      stepsOf(path).map(({ index, hardened }) => new PathComponent({ index, hardened })),
      options.noFingerprint === true ? undefined : fingerprintBuffer(this.master.fingerprint),
      options.depth
    )
    if (options.master === true) return new CryptoHDKey({ isMaster: true, key: Buffer.from(Uint8Array.from([0, ...node.privateKey])), chainCode: Buffer.from(node.chainCode) })
    return new CryptoHDKey({
      isMaster: false,
      isPrivateKey: options.privateKey === true ? true : undefined,
      key: Buffer.from(options.privateKey === true ? Uint8Array.from([0, ...node.privateKey]) : node.publicKey),
      chainCode: options.noChainCode === true ? undefined : Buffer.from(node.chainCode),
      origin,
      name: options.name
    })
  }

  /** What a device in a "one key" mode shows: a `crypto-hdkey`. */
  hdkeyCode (path: string, options: KeyOptions = {}): string {
    return urText(this.key(path, options))
  }

  /** A `crypto-account`: the master fingerprint, then one output descriptor per key, each a key wrapped in its scripts. */
  accountCode (outputs: ReadonlyArray<readonly [string, ReadonlyArray<Script>]>, options: { fingerprint?: number | null, tagOutputs?: boolean } & KeyOptions = {}): string {
    extend.cbor.patchTags([409])
    const items = outputs.map(([path, scripts]) => {
      let item = this.key(path, { noFingerprint: true, ...options }).toDataItem()
      item.setTag(303)
      for (const script of [...scripts].reverse()) item = new DataItem(item, SCRIPT_TAGS[script])
      return options.tagOutputs === true ? new DataItem(item, 308) : item
    })
    const fingerprint = options.fingerprint === undefined ? this.master.fingerprint : options.fingerprint
    const map: Record<number, unknown> = { 2: items }
    if (fingerprint !== null) map[1] = fingerprint
    return new UREncoder(new UR(extend.encodeDataItem(new DataItem(map)), 'crypto-account'), 100_000).nextPart()
  }

  /** A `crypto-multi-accounts`, which Keystone shows for several chains at once. */
  multiAccountsCode (paths: readonly string[], options: { device?: string, firmware?: string, fingerprint?: number } & KeyOptions = {}): string {
    const keys = paths.map((path) => this.key(path, { noFingerprint: true, ...options }))
    return urText(new CryptoMultiAccounts(fingerprintBuffer(options.fingerprint ?? this.master.fingerprint), keys, options.device, undefined, options.firmware))
  }
}
