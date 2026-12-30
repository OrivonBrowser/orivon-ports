import { describe, expect, it } from 'vitest'
import { askDevice } from '../site/account/device-exchange.js'
import { Buffer, EthSignRequest } from '../site/vendor/ur.js'
import { SPLIT } from '../site/account/device.js'

const { EthDataType } = await import('../site/vendor/ur.js') as unknown as { EthDataType: { personalMessage: number } }

// How the round trip with the device ends, in the words the host logs: the person's no is `rejected`, a call the browser ended (its signal
// aborted) is `cancelled` and no failure, and a device error, a refused answer and a bad answer are `failed` with the word for each.

const item = (): InstanceType<typeof EthSignRequest> => EthSignRequest.constructETHRequest(Buffer.alloc(20, 0x61), EthDataType.personalMessage, "M/44'/60'/0'/0/0", '12345678', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', undefined, undefined, 'Orivon')
const ask = async (exchange: (shown: never, options?: never) => Promise<unknown>, extra: Record<string, unknown> = {}): Promise<any> =>
  await askDevice({ exchange } as never, { item: item(), accept: ['eth-signature'], ...extra } as never)

describe('a round trip the browser ends', () => {
  it('is cancelled when the exchange throws once the signal has aborted, whatever the error says', async () => {
    for (const thrown of [new DOMException('The request was cancelled', 'AbortError'), new Error('signal is aborted without reason'), 'stop']) {
      const controller = new AbortController()
      const answered = await ask(async () => { controller.abort(); throw thrown }, { signal: controller.signal })
      expect(answered).toEqual({ ok: false, reason: 'cancelled', detail: 'call-ended' })
    }
  })

  it('is cancelled when the signal had aborted and the exchange rejects with the signal\'s reason', async () => {
    const controller = new AbortController()
    controller.abort(new Error('the page went away'))
    const answered = await ask(async (_shown, options) => { throw (options as unknown as { signal: AbortSignal }).signal.reason }, { signal: controller.signal })
    expect(answered).toEqual({ ok: false, reason: 'cancelled', detail: 'call-ended' })
  })

  it('is cancelled when the host closes the page while the code is on show', async () => {
    expect(await ask(async () => ({ ok: false, reason: 'cancelled' }))).toEqual({ ok: false, reason: 'cancelled', detail: 'page-left' })
  })
})

describe('a round trip that ends otherwise', () => {
  it('is a device error when the exchange throws with the signal live or with none, the first words of what it said', async () => {
    const live = new AbortController()
    expect(await ask(async () => { throw new Error('boom') }, { signal: live.signal })).toEqual({ ok: false, reason: 'failed', detail: 'device-error: boom' })
    expect(await ask(async () => { throw new Error('x'.repeat(300)) })).toEqual({ ok: false, reason: 'failed', detail: `device-error: ${'x'.repeat(120)}` })
  })

  it('is the person\'s no when the device is refused, and a refusal for any other word the device gives', async () => {
    expect(await ask(async () => ({ ok: false, reason: 'rejected' }))).toEqual({ ok: false, reason: 'rejected', detail: 'device-refused' })
    expect(await ask(async () => ({ ok: false, reason: 'busy' }))).toEqual({ ok: false, reason: 'failed', detail: 'device-refused' })
  })

  it('is the split the person asked for only for a code that offers it', async () => {
    expect(await ask(async () => ({ ok: false, reason: SPLIT }), { canSplit: true })).toEqual({ ok: false, reason: SPLIT, detail: 'asked-one-at-a-time' })
    expect(await ask(async () => ({ ok: false, reason: SPLIT }))).toEqual({ ok: false, reason: 'failed', detail: 'device-refused' })
  })

  it('is failed, with a word for it, when the answer is not shaped as one or its parts make no code of the types asked for', async () => {
    expect(await ask(async () => undefined)).toEqual({ ok: false, reason: 'failed', detail: 'answer-shape' })
    expect(await ask(async () => ({ ok: true, parts: ['not-a-part'] }))).toEqual({ ok: false, reason: 'failed', detail: 'answer-code' })
  })

  it('is no cancel when the signal aborts after an answer came', async () => {
    const controller = new AbortController()
    const answered = await ask(async () => { controller.abort(); return { ok: true, parts: ['not-a-part'] } }, { signal: controller.signal })
    expect(answered).toEqual({ ok: false, reason: 'failed', detail: 'answer-code' })
  })
})
