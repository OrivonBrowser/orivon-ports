import { describe, expect, it } from 'vitest'
import { firstAddresses } from '../site/account/addresses.js'
import { readPairing } from '../site/account/pairing.js'
import { accountStore, MAX_ACCOUNTS } from '../site/account/store.js'
import { createDecoder } from '../site/account/ur-codec.js'
import { DEVICES, deviceById, isTestedName } from '../site/devices.js'
import { CHECK_WORDS, createSetupFlow, NOT_TESTED } from '../site/setup-model.js'
import { memoryStorage } from './support/memory-storage.ts'
import { ABANDON_SEED, seedOf, SoftwareDevice } from './support/software-device.ts'
import { KEYSTONE_3_PRO_MULTI_ACCOUNTS, KEYSTONE_ACCOUNT, KEYSTONE_HDKEY_MASTER_PRIVATE } from './support/ur-vectors.ts'

// The Account's setup with no page: the list of paired devices, and the steps that add one (choose, scan, check, Add). What Add keeps is
// what the store keeps; the preview is the store's own answer on a copy, so nothing is written until the person presses Add.

const A = new SoftwareDevice(ABANDON_SEED)
const ETH = "m/44'/60'/0'"
const BTC = ["m/84'/0'/0'", "m/86'/0'/0'"]
const PSBT = 'ur:crypto-psbt/hdcxlkahssqzwfvslofzoxwkrewngotktbmwjkwdcmnefsaaehrlolkskncnktlbaypkpnmnkpfwnshwf'

function rig (storage = memoryStorage()) {
  const notes: string[] = []
  const flow = createSetupFlow({ storage, note: (reason: string, detail: string) => notes.push(`${reason}|${detail}`) })
  const events: string[] = []
  flow.subscribe((state: { view: string, step: string }, kind: string) => events.push(`${state.view}/${state.step}:${kind}`))
  return { flow, storage, notes, events }
}

/** A flow that has pressed Add a device, chosen Keystone and pressed Scan its code. */
function scanningFlow (storage = memoryStorage()) {
  const made = rig(storage)
  made.flow.startAdding()
  made.flow.startScan()
  made.flow.cameraChanged('on')
  return made
}

type Flow = ReturnType<typeof createSetupFlow>
/** What the check step shows: it is there once a code was read. */
const previewOf = (flow: Flow): NonNullable<ReturnType<Flow['state']>['preview']> => {
  const { preview } = flow.state()
  if (preview === null) throw new Error('the flow has no preview')
  return preview
}

const pairedWith = (storage: ReturnType<typeof memoryStorage>, text: string) => {
  const decoder = createDecoder()
  decoder.receive(text)
  const { type, cbor } = decoder.state() as { type: string, cbor: Uint8Array }
  return accountStore(storage).add(readPairing({ type, cbor }))
}

describe('the list', () => {
  it('is empty before a device is paired, and shows each paired device with its fingerprint and first addresses', () => {
    expect(rig().flow.state()).toMatchObject({ view: 'list', accounts: [], armed: null, status: null })
    const storage = memoryStorage()
    const { account } = pairedWith(storage, A.multiAccountsCode([ETH, ...BTC], { device: 'Keystone 3 Pro' }))
    const { flow } = rig(storage)
    const row = flow.state().accounts[0]
    expect(row).toMatchObject({ id: account.id, name: 'Keystone 3 Pro', fingerprint: A.fingerprint, label: account.label, tested: true })
    expect(row?.addresses).toEqual(firstAddresses(account.keys))
    expect(row?.addresses.map((address) => address.chain)).toContain('ethereum')
  })

  it('says a device that is not a Keystone has not been tried', () => {
    expect(isTestedName('Keystone 3 Pro')).toBe(true)
    expect(isTestedName('QR signer')).toBe(false)
    const storage = memoryStorage()
    pairedWith(storage, A.accountCode([["m/84'/0'/0'", ['wpkh']]]))
    expect(rig(storage).flow.state().accounts[0]).toMatchObject({ name: 'QR signer', tested: false })
    expect(NOT_TESTED).toBe('not tested by Orivon')
  })

  it('removes a device on the second press only, and says which one it removed', () => {
    const storage = memoryStorage()
    const { account } = pairedWith(storage, A.multiAccountsCode([ETH], { device: 'Keystone 3 Pro' }))
    const { flow } = rig(storage)
    expect(flow.remove(account.id)).toBe(false)
    expect(flow.armRemove('nobody')).toBe(false)
    expect(flow.armRemove(account.id)).toBe(true)
    expect(flow.state().armed).toBe(account.id)
    flow.disarm()
    expect(flow.state().armed).toBeNull()
    expect(accountStore(storage).accounts()).toHaveLength(1)
    flow.armRemove(account.id)
    expect(flow.remove(account.id)).toBe(true)
    expect(flow.state()).toMatchObject({ accounts: [], armed: null, status: `Removed ${account.label}.` })
    expect(accountStore(storage).accounts()).toEqual([])
    expect(flow.remove(account.id)).toBe(false)
  })

  it('reads the storage again on refresh, as the host page may have changed it', () => {
    const storage = memoryStorage()
    const { flow } = rig(storage)
    pairedWith(storage, A.multiAccountsCode([ETH]))
    expect(flow.state().accounts).toHaveLength(0)
    flow.refresh()
    expect(flow.state().accounts).toHaveLength(1)
  })
})

describe('the devices to choose from', () => {
  it('start with the Keystone 3 Pro, the one that was tried, and say for each what to do on it', () => {
    expect(DEVICES[0]).toMatchObject({ id: 'keystone', name: 'Keystone 3 Pro', tested: true })
    expect(DEVICES.slice(1).every((device) => !device.tested)).toBe(true)
    expect(DEVICES.every((device) => device.steps.length >= 2)).toBe(true)
    expect(new Set(DEVICES.map((device) => device.id)).size).toBe(DEVICES.length)
    expect(deviceById('nothing')?.id).toBe('keystone')
  })
})

describe('adding a device', () => {
  it('goes from the list to the choice, then to the camera, and back', () => {
    const { flow } = rig()
    expect(flow.startScan()).toBe(false)
    flow.startAdding()
    expect(flow.state()).toMatchObject({ view: 'add', step: 'choose', device: 'keystone', camera: 'off' })
    flow.chooseDevice('jade')
    expect(flow.state().device).toBe('jade')
    expect(flow.startScan()).toBe(true)
    expect(flow.state()).toMatchObject({ step: 'scan', camera: 'starting', progress: 0 })
    flow.chooseDevice('krux')
    expect(flow.state().device).toBe('jade')
    expect(flow.back()).toBe(true)
    expect(flow.state()).toMatchObject({ step: 'choose', camera: 'off' })
    expect(flow.back()).toBe(false)
    flow.leaveAdding()
    expect(flow.state()).toMatchObject({ view: 'list', camera: 'off' })
  })

  it('asks for the camera at the scan step only, and follows what it does', () => {
    const { flow, notes } = rig()
    flow.startAdding()
    flow.cameraChanged('starting')
    expect(flow.state().camera).toBe('off')
    flow.startScan()
    flow.cameraChanged('on')
    expect(flow.state().camera).toBe('on')
    flow.cameraChanged('problem', { kind: 'missing', text: 'No camera was found', detail: 'NotFoundError' })
    expect(flow.state()).toMatchObject({ camera: 'problem', problem: { kind: 'missing' } })
    expect(notes).toEqual(['camera-missing|NotFoundError'])
    expect(flow.retryCamera()).toBe(true)
    expect(flow.state()).toMatchObject({ camera: 'starting', problem: null })
    expect(flow.retryCamera()).toBe(false)
  })

  it('shows a new device\'s addresses to check, and keeps nothing until Add', () => {
    const storage = memoryStorage()
    const { flow, events } = scanningFlow(storage)
    const before = new Map(storage.values)
    flow.scanned(KEYSTONE_3_PRO_MULTI_ACCOUNTS)
    const { step, camera, progress } = flow.state()
    const preview = previewOf(flow)
    expect({ step, camera, progress }).toEqual({ step: 'check', camera: 'off', progress: 1 })
    expect(preview).toMatchObject({ kind: 'new', fingerprint: 'eb16731f', name: 'Keystone 3 Pro', tested: true })
    expect(preview.rows).toHaveLength(1)
    expect(preview.rows[0]).toMatchObject({ chain: 'ethereum', path: "m/44'/60'/0'/0/0" })
    expect(preview.rows[0]?.address).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(preview.skipped).toBe(1)
    expect(storage.values).toEqual(before)
    expect(events.at(-1)).toBe('add/check:structure')
    expect(flow.add()).toBe(true)
    const [stored] = accountStore(storage).accounts()
    expect(stored).toMatchObject({ fingerprint: 'eb16731f', device: { name: 'Keystone 3 Pro' } })
    expect(flow.state()).toMatchObject({ view: 'list', accounts: [{ id: stored?.id }], status: `Added ${stored?.label ?? ''}.`, preview: null })
    expect(CHECK_WORDS).toBe('Check these addresses on your device')
  })

  it('shows an address for every key it will keep, so a code cannot bring one the person never saw', () => {
    const storage = memoryStorage()
    const { flow } = scanningFlow(storage)
    flow.scanned(A.multiAccountsCode(["m/44'/60'/0'/3", "m/44'/60'/0'/7", BTC[0] as string], { device: 'Keystone 3 Pro' }))
    const shown = previewOf(flow).rows.length
    flow.add()
    expect(shown).toBe(3)
    expect(accountStore(storage).accounts()[0]?.keys).toHaveLength(shown)
  })

  it('shows an address for every key a code adds to a device already paired', () => {
    const storage = memoryStorage()
    pairedWith(storage, A.multiAccountsCode([BTC[0] as string], { device: 'Keystone 3 Pro' }))
    const { flow } = scanningFlow(storage)
    flow.scanned(A.multiAccountsCode([BTC[0] as string, "m/44'/60'/0'/3", "m/44'/60'/0'/7"], { device: 'Keystone 3 Pro' }))
    expect(previewOf(flow).rows.map((row) => row.path)).toEqual(["m/44'/60'/0'/3", "m/44'/60'/0'/7"])
  })

  it('names a device by the choice made when its code does not name it', () => {
    const { flow } = rig()
    flow.startAdding()
    flow.chooseDevice('passport')
    flow.startScan()
    flow.scanned(KEYSTONE_ACCOUNT)
    expect(previewOf(flow)).toMatchObject({ kind: 'new', name: 'Passport', tested: false })
    expect(previewOf(flow).rows.map((row) => row.chain)).toEqual(['bitcoin', 'bitcoin', 'bitcoin'])
    flow.add()
    expect(flow.state().accounts[0]).toMatchObject({ name: 'Passport', tested: false })
  })

  it('keeps the name a code gives itself over the choice', () => {
    const { flow } = rig()
    flow.startAdding()
    flow.chooseDevice('jade')
    flow.startScan()
    flow.scanned(A.multiAccountsCode([ETH], { device: 'Keystone 3 Pro' }))
    expect(flow.state().preview).toMatchObject({ name: 'Keystone 3 Pro', tested: true })
  })

  it('shows only what a code adds to a device already paired', () => {
    const storage = memoryStorage()
    pairedWith(storage, A.multiAccountsCode([ETH, BTC[0] as string], { device: 'Keystone 3 Pro' }))
    const { flow } = scanningFlow(storage)
    flow.scanned(A.multiAccountsCode([BTC[0] as string, BTC[1] as string], { device: 'Keystone 3 Pro' }))
    const preview = previewOf(flow)
    expect(preview).toMatchObject({ kind: 'joins' })
    expect(preview.rows.map((row) => row.path)).toEqual(["m/86'/0'/0'/0/0"])
    expect(accountStore(storage).accounts()[0]?.keys).toHaveLength(2)
    expect(flow.add()).toBe(true)
    expect(accountStore(storage).accounts()).toHaveLength(1)
    expect(accountStore(storage).accounts()[0]?.keys).toHaveLength(3)
    expect(flow.state().status).toMatch(/^Added 1 key to /)
  })

  it('says a device already paired is, and offers no Add for it', () => {
    const storage = memoryStorage()
    pairedWith(storage, A.multiAccountsCode([ETH], { device: 'Keystone 3 Pro' }))
    const { flow } = scanningFlow(storage)
    flow.scanned(A.multiAccountsCode([ETH], { device: 'Keystone 3 Pro' }))
    expect(flow.state().preview).toMatchObject({ kind: 'known', rows: [] })
    expect(flow.add()).toBe(false)
    expect(flow.state().step).toBe('check')
  })

  it('goes back from the check to the camera for another code, and reads it from the start', () => {
    const { flow } = scanningFlow()
    flow.scanned(A.multiAccountsCode([ETH]))
    expect(flow.state().step).toBe('check')
    expect(flow.back()).toBe(true)
    expect(flow.state()).toMatchObject({ step: 'scan', camera: 'starting', progress: 0, preview: null })
    flow.cameraChanged('on')
    flow.scanned(A.multiAccountsCode([BTC[0] as string]))
    expect(flow.state().step).toBe('check')
    expect(flow.scanAgain()).toBe(true)
    expect(flow.state().step).toBe('scan')
    expect(flow.scanAgain()).toBe(false)
  })

  it('writes nothing when the person leaves at the check', () => {
    const storage = memoryStorage()
    const { flow } = scanningFlow(storage)
    flow.scanned(A.multiAccountsCode([ETH]))
    flow.leaveAdding()
    expect(storage.values.size).toBe(0)
    expect(flow.state()).toMatchObject({ view: 'list', step: 'choose', preview: null })
    expect(flow.add()).toBe(false)
  })
})

describe('a code that is not a device to add', () => {
  it('is said, in the decoder\'s words, when it is not a UR code or not a connection code, and the camera goes on reading', () => {
    const { flow } = scanningFlow()
    flow.scanned('https://example.com')
    expect(flow.state().notice).toMatchObject({ kind: 'not-read' })
    flow.scanned(PSBT)
    expect(flow.state().notice).toMatchObject({ kind: 'wrong-type', text: 'This code is not the one this step needs' })
    expect(flow.state().step).toBe('scan')
    flow.scanned(A.multiAccountsCode([ETH]))
    expect(flow.state()).toMatchObject({ step: 'check', notice: null })
  })

  it('is refused in words when it holds a private key, and the next code is read afresh', () => {
    const { flow } = scanningFlow()
    flow.scanned(KEYSTONE_HDKEY_MASTER_PRIVATE)
    expect(flow.state()).toMatchObject({ step: 'scan', notice: { kind: 'refused', text: 'This code holds a private key. The QR Wallet reads public keys only' }, progress: 0 })
    flow.scanned(A.multiAccountsCode([ETH]))
    expect(flow.state().step).toBe('check')
  })

  it('is refused when there is no room for another device', () => {
    const storage = memoryStorage()
    for (let at = 0; at < MAX_ACCOUNTS; at += 1) pairedWith(storage, new SoftwareDevice(seedOf(`seed ${String(at)}`)).multiAccountsCode([ETH]))
    const { flow } = scanningFlow(storage)
    flow.scanned(A.multiAccountsCode([ETH]))
    expect(flow.state()).toMatchObject({ step: 'scan', notice: { kind: 'refused', text: 'There is no room for another device' } })
    expect(accountStore(storage).accounts()).toHaveLength(MAX_ACCOUNTS)
  })

  it('takes no code outside the camera step', () => {
    const { flow } = rig()
    flow.scanned(A.multiAccountsCode([ETH]))
    flow.startAdding()
    flow.scanned(A.multiAccountsCode([ETH]))
    flow.startScan()
    flow.scanned(undefined as never)
    expect(flow.state()).toMatchObject({ step: 'scan', notice: null })
  })
})
