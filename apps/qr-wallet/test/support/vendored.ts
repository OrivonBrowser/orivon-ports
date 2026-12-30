// The two vendored bundles the tests take hashes and the curve from, typed at the one place that says what they give (a bundle's own
// inferred types are unusable here): Keccak-256 and EIP-712 hashing, and secp256k1.
export interface CurveSignature {
  readonly r: bigint
  readonly s: bigint
  readonly recovery?: number
  toCompactRawBytes: () => Uint8Array
}

export interface Curve {
  sign: (digest: Uint8Array, privateKey: Uint8Array) => CurveSignature
  verify: (signature: Uint8Array, digest: Uint8Array, publicKey: Uint8Array, options?: { prehash?: boolean, lowS?: boolean }) => boolean
  readonly CURVE: { readonly n: bigint }
  readonly ProjectivePoint: { fromHex: (key: Uint8Array) => { toRawBytes: (compressed?: boolean) => Uint8Array } }
}

export const { keccak_256, hashTypedData } = await import('../../site/vendor/eth-digest.js') as unknown as {
  keccak_256: (bytes: Uint8Array) => Uint8Array
  hashTypedData: (typed: { domain: unknown, types: unknown, primaryType: string, message: unknown }) => string
}
export const { secp256k1 } = await import('../../site/vendor/bitcoin.js') as unknown as { secp256k1: Curve }
