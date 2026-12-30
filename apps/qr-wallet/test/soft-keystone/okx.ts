// The code a Keystone 3 Pro shows for "OKX Wallet", written as the firmware writes it: `generate_crypto_multi_accounts` in
// `rust/apps/wallets/src/okx.rs` of KeystoneHQ's keystone3-firmware (MIT), over the keys `GuiGetOkxWalletData` in
// `src/ui/gui_wallet/multi/web3/gui_wallet.c` hands it. What a person pairs through is this shape, and it is not tidy:
//
//   - `m/44'/60'/0'` gives two keys: the account key (note `account.standard`, with its chain code) and a leaf key, the same account
//     derived at `/0/0` (note `account.ledger_live`), whose origin path is `m/44'/60'/0'/0/0` and whose origin `depth` is still the
//     account's 3, and which carries no chain code. Any other `m/44'/60'/N'` gives the leaf key only, at `m/44'/60'/N'/0/0`.
//   - every other key (`m/44'/0'/0'`, `49'/0'/0'`, `84'/0'/0'`, `86'/0'/0'`, TRX, LTC, DASH, BCH) is the account's xpub as it is, with
//     a chain code, an origin of as many steps as its depth, and the name `Keystone`.
//   - the code also names the device (`Keystone 3 Pro`), a device id derived from the serial number, and the firmware version.
import { Buffer, CryptoHDKey, CryptoKeypath, CryptoMultiAccounts, PathComponent } from '../../site/vendor/ur.js'
import { sha256 } from '../../site/vendor/bitcoin.js'
import { fingerprintBuffer, seedOf, SoftwareDevice, stepsOf, urText } from '../support/software-device.ts'

const ETH_STANDARD = "m/44'/60'/0'"
const ETH_LEDGER_LIVE = "m/44'/60'"
/** `k1_keys` of okx.rs: the keys that are written as they are. */
const K1_KEYS = ["m/44'/0'/0'", "m/49'/0'/0'", "m/84'/0'/0'", "m/86'/0'/0'", "m/44'/195'/0'", "m/49'/2'/0'", "m/44'/145'/0'", "m/44'/5'/0'"]

/** The paths `GuiGetOkxWalletData` collects, in its order: ten Ethereum accounts, three Bitcoin kinds, TRX, LTC, DASH, BCH, then Taproot. */
export const OKX_PATHS: readonly string[] = [
  ...Array.from({ length: 10 }, (_, account) => `m/44'/60'/${String(account)}'`),
  "m/84'/0'/0'", "m/49'/0'/0'", "m/44'/0'/0'", "m/44'/195'/0'", "m/49'/2'/0'", "m/44'/5'/0'", "m/44'/145'/0'", "m/86'/0'/0'"
]

export interface OkxOptions {
  /** The firmware's serial number, from which the device id is derived. */
  readonly serial?: string
  readonly device?: string
  readonly firmware?: string
  /** Break the code the way a device that is not the firmware would: the leaf key of `m/44'/60'/0'` is another key's (it is no child of the account). */
  readonly leaf?: 'as-firmware' | 'of-another-index' | 'of-another-seed'
  /** The origin depth a leaf key declares, in place of the account's (the firmware writes the account's). */
  readonly leafDepth?: number
}

function origin (path: string, fingerprint: number, depth: number): InstanceType<typeof CryptoKeypath> {
  return new CryptoKeypath(stepsOf(path).map(({ index, hardened }) => new PathComponent({ index, hardened })), fingerprintBuffer(fingerprint), depth)
}

/** `generate_k1_normal_key`: the account's extended key as it is. */
function normalKey (device: SoftwareDevice, path: string, text: string | undefined): any {
  const node = device.node(path)
  return new CryptoHDKey({
    isMaster: false,
    isPrivateKey: false,
    key: Buffer.from(node.publicKey),
    chainCode: Buffer.from(node.chainCode),
    origin: origin(path, device.master.fingerprint, node.depth),
    parentFingerprint: fingerprintBuffer(node.parentFingerprint),
    name: 'Keystone',
    note: text
  })
}

/** `generate_eth_ledger_live_key`: the account derived at `/0/0`, named by its whole path, declaring the account's depth, with no chain code. */
function ledgerLiveKey (device: SoftwareDevice, path: string, options: OkxOptions): any {
  const account = device.node(path)
  const leafPath = `${path}/0/0`
  const leaf = options.leaf === 'of-another-index' ? device.node(`${path}/0/1`) : options.leaf === 'of-another-seed' ? new SoftwareDevice(seedOf('another seed')).node(leafPath) : device.node(leafPath)
  return new CryptoHDKey({
    isMaster: false,
    isPrivateKey: false,
    key: Buffer.from(leaf.publicKey),
    chainCode: undefined,
    origin: origin(leafPath, device.master.fingerprint, options.leafDepth ?? account.depth),
    parentFingerprint: fingerprintBuffer(leaf.parentFingerprint),
    name: 'Keystone',
    note: 'account.ledger_live'
  })
}

/** `generate_crypto_multi_accounts`: the keys of one path, as the firmware chooses them, and an error for a path it does not know. */
export function okxKeys (device: SoftwareDevice, path: string, options: OkxOptions = {}): any[] {
  if (K1_KEYS.includes(path)) return [normalKey(device, path, undefined)]
  if (path === ETH_STANDARD) return [normalKey(device, path, 'account.standard'), ledgerLiveKey(device, path, options)]
  if (path.startsWith(ETH_LEDGER_LIVE)) return [ledgerLiveKey(device, path, options)]
  throw new Error(`Unknown key path: ${path}`)
}

/** The `crypto-multi-accounts` of the OKX Wallet connection, as UR text. */
export function okxCode (device: SoftwareDevice, paths: readonly string[] = OKX_PATHS, options: OkxOptions = {}): string {
  const deviceId = Buffer.from(sha256(sha256(new TextEncoder().encode(options.serial ?? '123456'))).slice(0, 20)).toString('hex')
  const keys = paths.flatMap((path) => okxKeys(device, path, options))
  return urText(new CryptoMultiAccounts(fingerprintBuffer(device.master.fingerprint), keys, options.device ?? 'Keystone 3 Pro', deviceId, options.firmware ?? '1.1.0'))
}
