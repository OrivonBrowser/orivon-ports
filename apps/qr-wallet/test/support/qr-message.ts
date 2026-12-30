// What the tests of Bitcoin message signing share: the browser's frame of a request, the address a key has in each form on each network, an
// account that holds single keys (to sign with a key a published vector names), a software Keystone that signs with such a key, and an
// independent recovery of the key from a BIP-137 signature.
import { secp256k1, p2pkh, p2sh, p2tr, p2wpkh, NETWORK, TEST_NETWORK, bytesToHex } from '../../site/vendor/bitcoin.js'
import { SoftKeystone } from '../soft-keystone/index.ts'
import { signedMessageDigest } from '../soft-keystone/message.ts'
import { pairedAccount } from './qr-bitcoin.ts'
import type { SoftwareDevice } from './software-device.ts'

export type Kind = 'pkh' | 'sh(wpkh)' | 'wpkh' | 'tr'
export const PURPOSE: Record<Kind, number> = { pkh: 44, 'sh(wpkh)': 49, wpkh: 84, tr: 86 }
export const text = (value: string): Uint8Array => new TextEncoder().encode(value)

/** The address of a compressed key in one of the four forms, on the main network or the test network. */
export function addressOf (kind: Kind, publicKey: Uint8Array, network: 'main' | 'test' = 'main'): string {
  const net = network === 'main' ? NETWORK : TEST_NETWORK
  switch (kind) {
    case 'pkh': return p2pkh(publicKey, net).address as string
    case 'sh(wpkh)': return p2sh(p2wpkh(publicKey, net), net).address as string
    case 'wpkh': return p2wpkh(publicKey, net).address as string
    default: return p2tr(publicKey.subarray(1), undefined, net).address as string
  }
}

/** The browser's frame of a message request: the address, a line feed, the message. */
export function frame (address: string, message: Uint8Array | string): Uint8Array {
  const body = typeof message === 'string' ? text(message) : message
  return Uint8Array.from([...text(address), 0x0a, ...body])
}

/** The request the browser sends for a Bitcoin message: Schnorr for a BIP-86 path, ECDSA for any other. */
export function messageRequest (payloadType: string, path: string, payload: Uint8Array, over: Record<string, unknown> = {}): any {
  return { scheme: path.startsWith("m/86'") ? 'secp256k1-schnorr' : 'secp256k1-ecdsa', path, payloadType, payload, context: { chain: 'bitcoin', network: 'mainnet' }, ...over }
}

/** An account that holds the public key at each leaf path, as a store would hold an account-level key: enough for a key a vector names. */
export function leafAccount (device: SoftwareDevice, leaves: ReadonlyArray<{ path: string, publicKey: Uint8Array }>): any {
  const kinds: Record<string, Kind> = { 44: 'pkh', 49: 'sh(wpkh)', 84: 'wpkh', 86: 'tr' }
  return {
    id: `${device.fingerprint}-0000000000000000`,
    fingerprint: device.fingerprint,
    device: { name: 'Keystone 3 Pro' },
    label: 'a key from a vector',
    createdAt: 1,
    keys: leaves.map(({ path, publicKey }) => ({ path, publicKey: bytesToHex(publicKey), chainCode: '00'.repeat(32), kind: kinds[/^m\/(\d+)'/.exec(path)?.[1] as string] }))
  }
}

/** A software Keystone whose keys at the given paths are not the seed's: the private key a published vector names. */
export class VectorKeystone extends SoftKeystone {
  constructor (seed: Uint8Array, private readonly vector: { privateKey: Uint8Array, publicKey: Uint8Array }, private readonly paths: readonly string[]) {
    super(seed)
  }

  override node (path: string): any {
    return this.paths.includes(path) ? { privateKey: this.vector.privateKey, publicKey: this.vector.publicKey } : super.node(path)
  }
}

/**
 * The key a BIP-137 signature of 65 bytes names for `message`, by recovery from the digest: the header's recovery id is read against the
 * group of headers the kind of address has, so a header of another group recovers nothing. Written here so that a fault in the host's
 * reading of the signature cannot hide in the same code.
 */
export function recoveredKey (signature: Uint8Array, message: Uint8Array, kind: Exclude<Kind, 'tr'>): Uint8Array | null {
  const base = { pkh: 31, 'sh(wpkh)': 35, wpkh: 39 }[kind]
  const id = (signature[0] as number) - base
  if (signature.length !== 65 || id < 0 || id > 3) return null
  try {
    return secp256k1.Signature.fromCompact(signature.subarray(1)).addRecoveryBit(id).recoverPublicKey(signedMessageDigest(message)).toRawBytes(true) as Uint8Array
  } catch {
    return null
  }
}

export { pairedAccount }
