// Runs the real program from a command: signs in, connects, opens streams through the tunnel, times a download, disconnects.
//
//   NYMVPN_PASSPHRASE_FILE  the file that holds the passphrase
//   NYMVPN_STATE_FILE       where the program's state is kept (0600)
//   NYMVPND_BIN             the native program, or
//   NYMVPND_P2              the folder jco wrote (needs `node --experimental-wasm-jspi`)
//   NYMVPN_ENTRY, NYMVPN_EXIT   country codes, any when unset
//   NYMVPN_FRESH=1          with other gateways than the kept ones (spends tickets)
//   NYMVPN_INFO_URL, NYMVPN_SPEED_URL   what is fetched
//
// It prints no secret: countries, a size and a time.

import { readFile, rename, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { Duplex } from 'node:stream'
import tls from 'node:tls'

import { createHttps } from '../page/src/http1.js'
import { createProgram } from '../page/src/program.js'
import { launchComponent, launchNative } from './node-launch.mjs'
import { nodeNet } from './node-net.mjs'

const env = process.env
const INFO_URL = env.NYMVPN_INFO_URL ?? 'https://ipinfo.io/json'
const SPEED_URL = env.NYMVPN_SPEED_URL ?? 'https://speed.cloudflare.com/__down?bytes=20000000'

function need (name) {
  if (!env[name]) throw new Error(`set ${name}`)
  return env[name]
}

/** GET over a socket-like stream: TLS on top for https. Resolves with the response, whose body is still to be read. */
function get (address, socket) {
  const url = new URL(address)
  const transport = url.protocol === 'https:' ? tls.connect({ socket, servername: url.hostname }) : socket
  return new Promise((resolve, reject) => {
    transport.once('error', reject)
    const request = http.request({ createConnection: () => transport, path: `${url.pathname}${url.search}`, headers: { host: url.host, connection: 'close' } }, resolve)
    request.once('error', reject)
    request.end()
  })
}

async function read (response, into) {
  let bytes = 0
  for await (const chunk of response) {
    bytes += chunk.length
    into?.push(chunk)
  }
  if (response.statusCode !== 200) throw new Error(`the server answered ${response.statusCode}`)
  return bytes
}

async function countryOf (response) {
  const pieces = []
  await read(response, pieces)
  return String(JSON.parse(Buffer.concat(pieces).toString()).country ?? 'unknown')
}

async function main () {
  const passphrase = (await readFile(need('NYMVPN_PASSPHRASE_FILE'), 'utf8')).replace(/\s+/g, ' ').trim()
  const stateFile = need('NYMVPN_STATE_FILE')
  const launch = env.NYMVPND_BIN ? launchNative(env.NYMVPND_BIN) : launchComponent(need('NYMVPND_P2'))

  const program = createProgram({
    launch,
    request: createHttps(nodeNet.connectSecure),
    load: async () => await readFile(stateFile, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    }),
    save: async (text) => {
      await writeFile(`${stateFile}.new`, text, { mode: 0o600 })
      await rename(`${stateFile}.new`, stateFile)
    },
    onLog: (level, text) => { console.error(`[nymvpnd ${level}] ${text}`) }
  })

  const through = async (address) => {
    const url = new URL(address)
    const stream = await program.openStream({ host: url.hostname, port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)), isolation: 'live' })
    return { response: await get(address, Duplex.fromWeb({ readable: stream.readable, writable: stream.writable })), close: stream.close }
  }

  try {
    await program.start()
    // The first status comes on its own line, after the answer to the start.
    for (let i = 0; i < 40 && program.status === null; i++) await new Promise((done) => { setTimeout(done, 50) })
    if (program.status?.phase === 'signed-out' || program.status === null) await program.ask('login', { passphrase })
    console.log('signed in')

    const direct = new URL(INFO_URL)
    const socket = await nodeNet.connect({ host: direct.hostname, port: Number(direct.port || (direct.protocol === 'https:' ? 443 : 80)) })
    const here = await countryOf(await get(INFO_URL, Duplex.fromWeb({ readable: socket.readable, writable: socket.writable })))

    await program.ask('connect', { entry: env.NYMVPN_ENTRY ?? null, exit: env.NYMVPN_EXIT ?? null, fresh: env.NYMVPN_FRESH === '1' })
    const info = await through(INFO_URL)
    const there = await countryOf(info.response)
    info.close()
    console.log(`country seen directly: ${here}, through the tunnel: ${there}`)

    const started = performance.now()
    const speed = await through(SPEED_URL)
    const bytes = await read(speed.response)
    speed.close()
    const seconds = (performance.now() - started) / 1000
    console.log(`downloaded ${(bytes / 1e6).toFixed(1)} MB in ${seconds.toFixed(1)} s (${(bytes / 1e6 / seconds).toFixed(2)} MB/s)`)

    await program.ask('disconnect')
    console.log('disconnected')
  } finally {
    program.stop()
  }
}

main().then(() => { process.exit(0) }, (error) => {
  console.error(`failed: ${error.code ?? ''} ${error.message}`)
  process.exit(1)
})
