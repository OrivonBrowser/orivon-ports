import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { browserAvailable, browserModule, NEEDS_BROWSER } from './support/browser.ts'

const manifest = JSON.parse(readFileSync(new URL('../orivon.json', import.meta.url), 'utf8'))
const account = manifest.integrations[0]

interface Loaded {
  parseManifest: (input: unknown) => { ok: boolean, reason?: string, manifest?: { integrations?: any[] }, ignoredFields: string[], ignoredIntegrations: string[] }
}

describe('the manifest as written', () => {
  it('declares one integration, an Account hosted as a page, with a panel and the camera', () => {
    expect(manifest.integrations).toHaveLength(1)
    expect(account).toMatchObject({ type: 'account', id: 'qr-wallet', name: 'QR Wallet', hosting: 'page', entry: 'host.html', panel: 'panel.html', capabilities: { media: { camera: true } } })
    expect(account.camera).toBeUndefined()
  })

  it('asks for nothing else: the camera alone among the Account\'s grants, no USB device, no standard code, no capability of the site', () => {
    expect(account.capabilities).toEqual({ media: { camera: true } })
    expect(account.hid).toBeUndefined()
    expect(account.uses).toBeUndefined()
    expect(manifest.capabilities).toEqual({})
  })

  it('holds every key on a device, for no chain and no network, with one payload size', () => {
    for (const descriptor of account.descriptors) {
      expect(descriptor.key.held).toBe('device')
      expect(descriptor.key.transport).toBeUndefined()
      expect(descriptor.context).toEqual({ maxPayloadSize: 12288 })
    }
  })

  it('lists ECDSA with `sign` and `sign-many` and Schnorr with `sign`, Schnorr over the Taproot subtree only', () => {
    expect(account.descriptors.map((descriptor: any) => [descriptor.algorithm.scheme, descriptor.algorithm.capabilities])).toEqual([
      ['secp256k1-ecdsa', ['sign', 'sign-many']],
      ['secp256k1-schnorr', ['sign']]
    ])
    expect(account.descriptors[1].key.keyList).toEqual(['m/86\'/{0-1}\'/0\'/{0-1}/{0-*}'])
  })

  it('names the Ethereum and Bitcoin subtrees it derives, below the first hardened account, and no swap-refund chain', () => {
    const ecdsa: string[] = account.descriptors[0].key.keyList
    expect(ecdsa).toEqual([
      'm/44\'/60\'/0\'/0/{0-*}', 'm/44\'/60\'/0\'/{0-*}',
      'm/84\'/{0-1}\'/0\'/{0-1}/{0-*}', 'm/49\'/{0-1}\'/0\'/{0-1}/{0-*}', 'm/44\'/{0-1}\'/0\'/{0-1}/{0-*}', 'm/86\'/{0-1}\'/0\'/{0-1}/{0-*}'
    ])
  })
})

describe('the manifest, read by the browser\'s own loader', () => {
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  it('is accepted whole: nothing ignored, the integration read as declared', async () => {
    const { parseManifest } = await browserModule<Loaded>('loader/manifest/manifest.ts')
    const result = parseManifest(manifest)
    expect(result.ok, result.reason).toBe(true)
    expect(result.ignoredFields).toEqual([])
    expect(result.ignoredIntegrations).toEqual([])
    expect(result.manifest?.integrations).toHaveLength(1)
    expect(result.manifest?.integrations?.[0]).toMatchObject({ type: 'account', id: 'qr-wallet', capabilities: { media: { camera: true } }, descriptors: account.descriptors })
  })

  it('has descriptors the wallet\'s own check finds well-formed, every key pattern in the key-list grammar', async () => {
    const { descriptorProblem } = await browserModule<{ descriptorProblem: (descriptor: unknown, kindOf: () => undefined) => string | null }>('wallet/descriptor.ts')
    const { parseKeyPattern } = await browserModule<{ parseKeyPattern: (text: string) => unknown }>('wallet/key-list.ts')
    for (const descriptor of account.descriptors) {
      expect(descriptorProblem(descriptor, () => undefined)).toBeNull()
      for (const pattern of descriptor.key.keyList) expect(parseKeyPattern(pattern), pattern).not.toBeNull()
    }
  })
})
