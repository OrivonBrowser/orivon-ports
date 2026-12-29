// The program's state, sealed: AES-GCM under a random key, that key sealed by `orivonIntegration.secrets`, both kept in one
// record. With no `secrets` it stays in memory and the person signs in again next time. It is never written in the clear.

import { failure } from './pipe.js'

const RECORD = 'state'

export function createVault ({ store, secrets, crypto = globalThis.crypto }) {
  let memory = null
  let key
  let sealedKey
  // False once something is stored that this session could not open: it is left as it is, never written over.
  let writable = true
  // True while a record that this session can open is on disk: an update that does not reach it is an error, since the next
  // session would read it and spend again what this one spent.
  let stored = false
  let persistent = false

  const canSeal = async () => {
    try {
      return secrets !== undefined && await secrets.available()
    } catch {
      return false
    }
  }

  const importKey = (bytes) => crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])

  async function newKey () {
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    const sealed = await secrets.encrypt(bytes)
    key = await importKey(bytes)
    sealedKey = sealed
    bytes.fill(0)
  }

  return {
    get persistent () { return persistent },

    /** The last saved text, or null. */
    async load () {
      persistent = await canSeal()
      // A private window reads what the profile sealed and seals nothing, so it is tried whatever `available` says.
      let record
      try {
        record = await store.get(RECORD)
      } catch {
        writable = false
        persistent = false
        return memory
      }
      if (record === undefined || secrets === undefined) return memory
      stored = true
      try {
        const bytes = await secrets.decrypt(record.key)
        key = await importKey(bytes)
        bytes.fill(0)
        sealedKey = record.key
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv }, key, record.data)
        memory = new TextDecoder().decode(plain)
      } catch (error) {
        // 'invalid' is another identity's ciphertext: nothing here can ever open it. Anything else may pass.
        if (error?.code !== 'invalid' && error?.name !== 'OperationError') {
          writable = false
          persistent = false
        } else {
          stored = false
        }
        key = undefined
      }
      return memory
    },

    async save (text) {
      memory = text
      // With the key in hand nothing has to be sealed by `secrets`, so it is written whatever `available` says.
      if (!writable || (key === undefined && !await canSeal())) {
        persistent = false
        if (stored) throw failure('failed', 'the sign-in could not be kept on this computer')
        return
      }
      try {
        if (key === undefined) await newKey()
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)))
        await store.put(RECORD, { key: sealedKey, iv, data })
        stored = true
        persistent = true
      } catch (error) {
        persistent = false
        // The program must not count on what was not kept, unless keeping was never possible.
        if (stored || (error?.code !== 'unavailable' && error?.code !== 'denied')) throw error
      }
    }
  }
}

export function idbStore (indexedDB, name = 'nymvpn') {
  let opened

  const open = () => {
    opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => { request.result.createObjectStore('vault') }
      request.onsuccess = () => { resolve(request.result) }
      request.onerror = () => {
        opened = undefined
        reject(request.error)
      }
    })
    return opened
  }

  const run = async (mode, operation) => {
    const database = await open()
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction('vault', mode)
      const request = operation(transaction.objectStore('vault'))
      transaction.oncomplete = () => { resolve(request.result) }
      transaction.onabort = () => { reject(transaction.error) }
    })
  }

  return {
    get: (key) => run('readonly', (objects) => objects.get(key)),
    put: async (key, value) => { await run('readwrite', (objects) => objects.put(value, key)) }
  }
}
