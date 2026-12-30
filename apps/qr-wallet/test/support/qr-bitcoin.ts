// A paired account of a software device, the way the browser reaches it: the account the store holds, and the request a Bitcoin payment
// makes of it, written as the browser's Bitcoin Crypto writes one.
import { prepareBtcPsbt } from '../../site/account/btc-request.js'
import { readPairing } from '../../site/account/pairing.js'
import { accountStore } from '../../site/account/store.js'
import { createDecoder } from '../../site/account/ur-codec.js'
import { memoryStorage } from './memory-storage.ts'
import type { SoftwareDevice } from './software-device.ts'

export const BITCOIN_ACCOUNTS = ["m/44'/0'/0'", "m/49'/0'/0'", "m/84'/0'/0'", "m/86'/0'/0'", "m/84'/1'/0'", "m/86'/1'/0'"]

export function pairedAccount (device: SoftwareDevice, paths: readonly string[] = BITCOIN_ACCOUNTS): { store: ReturnType<typeof accountStore>, account: any } {
  const decoder = createDecoder()
  decoder.receive(device.multiAccountsCode(paths, { device: 'Keystone 3 Pro' }))
  const { type, cbor } = decoder.state() as { type: string, cbor: Uint8Array }
  const store = accountStore(memoryStorage(), { now: () => 1_700_000_000_000 })
  const { account } = store.add(readPairing({ type, cbor }))
  return { store, account }
}

export const MAINNET = { chain: 'bitcoin', network: 'mainnet' }

/** The request for `payload` at `path`, as the browser sends it: Schnorr for a BIP-86 path, ECDSA for any other. */
export function psbtRequest (path: string, payload: Uint8Array, over: Record<string, unknown> = {}): any {
  return { scheme: path.startsWith("m/86'") ? 'secp256k1-schnorr' : 'secp256k1-ecdsa', path, payloadType: 'btc-psbt', payload, context: MAINNET, ...over }
}

/** The request ready for the device; throws, naming why, when the host would not send it. */
export function mustPrepare (account: any, request: unknown): Extract<ReturnType<typeof prepareBtcPsbt>, { ok: true }> {
  const prepared = prepareBtcPsbt(account, request as any)
  if (!prepared.ok) throw new Error(`the request was refused: ${prepared.reason} ${prepared.detail}`)
  return prepared
}
