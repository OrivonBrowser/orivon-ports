import { describe, expect, it } from 'vitest'
import { createVault } from '../page/src/vault.js'

const STATE = JSON.stringify({ passphrase: 'very secret words', deviceKey: 'k' })

function store () {
  const records = new Map<string, any>()
  return { records, get: async (key: string) => records.get(key), put: async (key: string, value: any) => { records.set(key, structuredClone(value)) } }
}

/** Seals by XOR with its identity, and refuses another identity's bytes, as `orivon.secrets` does. */
function secrets (identity = 7, available = true) {
  return {
    available: async () => available,
    encrypt: async (bytes: Uint8Array) => new Uint8Array([identity, ...bytes.map((byte) => byte ^ identity)]),
    decrypt: async (sealed: Uint8Array) => {
      if (sealed[0] !== identity) throw Object.assign(new Error('not yours'), { code: 'invalid' })
      return sealed.slice(1).map((byte) => byte ^ identity)
    }
  }
}

const contains = (record: any, text: string) => Buffer.from(record.data).includes(text)

describe('the vault', () => {
  it('seals the state and opens it in a later session', async () => {
    const kept = store()
    const first = createVault({ store: kept, secrets: secrets() })
    expect(await first.load()).toBeNull()
    await first.save(STATE)
    expect(first.persistent).toBe(true)
    expect(kept.records.size).toBe(1)
    const record = kept.records.get('state')
    expect(contains(record, 'secret words')).toBe(false)
    expect(record.key).toHaveLength(33)

    const later = createVault({ store: kept, secrets: secrets() })
    expect(await later.load()).toBe(STATE)
    await later.save('next')
    expect(kept.records.get('state').key).toEqual(record.key)
    expect(kept.records.get('state').iv).not.toEqual(record.iv)
  })

  for (const [name, given] of [['no secrets', undefined], ['secrets not available', secrets(7, false)]] as const) {
    it(`keeps the state in memory only with ${name}`, async () => {
      const kept = store()
      const vault = createVault({ store: kept, secrets: given })
      expect(await vault.load()).toBeNull()
      await vault.save(STATE)
      expect(kept.records.size).toBe(0)
      expect(vault.persistent).toBe(false)
      expect(await vault.load()).toBe(STATE)
    })
  }

  it('writes over what another identity sealed', async () => {
    const kept = store()
    const theirs = createVault({ store: kept, secrets: secrets(1) })
    await theirs.save(STATE)
    const mine = createVault({ store: kept, secrets: secrets(2) })
    expect(await mine.load()).toBeNull()
    await mine.save('mine')
    expect(await createVault({ store: kept, secrets: secrets(2) }).load()).toBe('mine')
  })

  it('leaves what it could not open for a passing reason', async () => {
    const kept = store()
    await createVault({ store: kept, secrets: secrets() }).save(STATE)
    const before = kept.records.get('state')
    const busy = { ...secrets(), decrypt: async () => { throw Object.assign(new Error('keyring'), { code: 'unavailable' }) } }
    const vault = createVault({ store: kept, secrets: busy })
    expect(await vault.load()).toBeNull()
    // The record stays as it is, and the program is told that nothing was kept.
    await expect(vault.save('new')).rejects.toThrow(/could not be kept/)
    expect(kept.records.get('state')).toBe(before)
    expect(vault.persistent).toBe(false)
  })

  it('reads in a private window, which seals nothing', async () => {
    const kept = store()
    await createVault({ store: kept, secrets: secrets() }).save(STATE)
    const vault = createVault({ store: kept, secrets: secrets(7, false) })
    expect(await vault.load()).toBe(STATE)
  })

  it('keeps writing with the key it holds when the keyring goes away after the first save', async () => {
    const kept = store()
    let there = true
    const vault = createVault({ store: kept, secrets: { ...secrets(), available: async () => there } })
    await vault.load()
    await vault.save(STATE)
    there = false
    await vault.save('tickets spent')
    expect(vault.persistent).toBe(true)
    expect(await createVault({ store: kept, secrets: secrets() }).load()).toBe('tickets spent')
  })

  for (const code of ['unavailable', 'denied', undefined]) {
    it(`fails when the record on disk cannot be updated (${String(code)}), so nothing is spent on it`, async () => {
      const kept = store()
      await createVault({ store: kept, secrets: secrets() }).save(STATE)
      const vault = createVault({ store: { get: kept.get, put: async () => { throw Object.assign(new Error('no write'), { code }) } }, secrets: secrets() })
      expect(await vault.load()).toBe(STATE)
      await expect(vault.save('spent')).rejects.toThrow('no write')
      expect(vault.persistent).toBe(false)
    })
  }

  it('keeps in memory what another identity sealed when no new key can be made', async () => {
    const kept = store()
    await createVault({ store: kept, secrets: secrets(1) }).save(STATE)
    const vault = createVault({ store: kept, secrets: secrets(2, false) })
    expect(await vault.load()).toBeNull()
    await vault.save('mine')
    expect(vault.persistent).toBe(false)
  })

  it('fails a save that should have been kept and was not', async () => {
    const vault = createVault({ store: { get: async () => undefined, put: async () => { throw new Error('disk full') } }, secrets: secrets() })
    await vault.load()
    await expect(vault.save(STATE)).rejects.toThrow('disk full')
  })
})
