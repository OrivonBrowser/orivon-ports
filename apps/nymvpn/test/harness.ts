// The page's program module over the fake, through the page's own door.
import { createDoor } from '../page/src/door.js'
import { createProgram } from '../page/src/program.js'
import { fakeProgram } from './fake-program.mjs'

export const noNet = {
  connect: async () => { throw new Error('no connect') },
  udpBind: async () => { throw new Error('no udp') },
  lookup: async () => []
}

export interface Request { method: string, url: string, headers: Record<string, string>, body: string | null }
export type Answer = { status: number, headers: Record<string, string>, body: string }

export interface Options {
  fake?: Record<string, unknown>
  request?: (request: Request) => Promise<Answer>
  state?: string | null
  now?: () => number
}

export function harness (options: Options = {}) {
  const launched: Array<ReturnType<typeof fakeProgram>> = []
  const saved: string[] = []
  const requests: Request[] = []
  const statuses: any[] = []
  const logs: string[] = []
  let loads = 0
  const program = createProgram({
    launch: async () => {
      const door = createDoor(noNet)
      const fake = fakeProgram(door.net, options.fake)
      launched.push(fake)
      return { connect: () => door.connect(), exited: fake.exited, kill: () => { door.close() } }
    },
    request: async (request: any) => {
      requests.push(request)
      return options.request === undefined ? { status: 200, headers: { date: 'now', 'set-cookie': 'x' }, body: '{}' } : await options.request(request)
    },
    load: async () => {
      loads += 1
      return options.state ?? null
    },
    save: async (text: string) => { saved.push(text) },
    onStatus: (status: any) => { statuses.push(status) },
    onLog: (_level: string, text: string) => { logs.push(text) },
    ...(options.now === undefined ? {} : { now: options.now })
  })
  return { program, launched, saved, requests, statuses, logs, loads: () => loads }
}

export async function until (check: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

export async function readAll (readable: ReadableStream<Uint8Array>): Promise<string> {
  return await new Response(readable).text()
}
