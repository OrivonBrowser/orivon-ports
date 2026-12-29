// The integration's hidden page: the tunnel's opener, the program on the WASI host, its state and the channel to the settings
// page.

import { componentImports } from 'orivon-shim/wasi-p2/imports.js'
import { InputStream, OutputStream } from 'orivon-shim/wasi-p2/io.js'
import { instantiateComponent } from 'orivon-shim/wasi-p2/run.js'
import { instantiate } from 'program'

import { systemClock } from './clock.js'
import { createDoor } from './door.js'
import { createHttps } from './http1.js'
import { createOpener } from './open.js'
import { createProgram } from './program.js'
import { CHANNEL, createService } from './service.js'
import { createVault, idbStore } from './vault.js'

const PROGRAM_DIR = 'bin/nymvpnd.p2/'
const STATUS_GAP_MS = 250

const host = window.orivonIntegration
const vault = createVault({ store: idbStore(indexedDB), secrets: host.secrets })
let service
let pending

const program = createProgram({
  launch,
  request: createHttps((opts) => host.net.connectSecure(opts)),
  load: () => vault.load(),
  save: (text) => vault.save(text),
  onStatus: () => {
    pending ??= setTimeout(() => {
      pending = undefined
      service.publish()
    }, STATUS_GAP_MS)
  },
  onLog: (level, text) => {
    if (level === 'error' || level === 'warn') console[level](`[nymvpnd] ${text}`)
    else console.log(`[nymvpnd] ${text}`)
  }
})

// Before any `await`: the browser asks for the opener as soon as the page has loaded. A later browser takes a second argument
// here, the opener of datagrams; this program carries none yet.
host.provideTunnel(createOpener(program))

service = createService({ program, channel: new BroadcastChannel(CHANNEL), vault })

async function launch () {
  const door = createDoor(host.net)
  const decoder = new TextDecoder()
  const printer = () => new OutputStream(async (bytes) => { console.log(`[nymvpnd] ${decoder.decode(bytes)}`) })
  const imports = systemClock(componentImports({
    args: ['nymvpnd'],
    env: {},
    stdin: new InputStream(async () => new Uint8Array(0)),
    stdout: printer(),
    stderr: printer(),
    fs: {},
    preopens: {},
    net: door.net
  }))
  const getCoreModule = async (name) => await WebAssembly.compileStreaming(fetch(new URL(`${PROGRAM_DIR}${name}`, location.href)))
  const run = await instantiateComponent(instantiate, getCoreModule, imports)
  const exited = run().finally(() => { door.close() })
  return { connect: () => door.connect(), exited, kill: () => { door.close() } }
}
