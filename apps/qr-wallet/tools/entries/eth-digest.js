// The Ethereum digests: Keccak-256 of a transaction's bytes and of an EIP-191 message, and the EIP-712 typed-data hash.
export { keccak_256 } from '@noble/hashes/sha3.js'
export { hashTypedData } from 'viem/utils'
