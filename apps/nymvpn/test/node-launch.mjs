// `launch` for `createProgram` outside Orivon: the native program over TCP, or the transpiled component through the page's
// own door on `orivon-shim`'s host.

import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import net from 'node:net'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { systemClock } from '../page/src/clock.js'
import { createDoor } from '../page/src/door.js'
import { handleOf, nodeNet } from './node-net.mjs'
import { loadShimHost } from './shim-host.mjs'

export function launchNative (program) {
  return async () => {
    const script = program.endsWith('.mjs')
    const child = spawn(script ? process.execPath : resolve(program), script ? [resolve(program)] : [], {
      env: { ...process.env, NYMVPND_LISTEN: '127.0.0.1:0' },
      stdio: ['ignore', 'pipe', 'inherit']
    })
    const exited = new Promise((done, fail) => {
      child.once('error', fail)
      child.once('exit', (code, signal) => done(code ?? signal))
    })
    const address = await new Promise((found, fail) => {
      let text = ''
      child.stdout.on('data', (chunk) => {
        text += chunk
        const line = /^listening (\S+):(\d+)$/m.exec(text)
        if (line !== null) found({ host: line[1], port: Number(line[2]) })
      })
      exited.then(() => fail(new Error('the program ended before it listened')), fail)
    })
    const sockets = new Set()
    return {
      exited,
      async connect () {
        const socket = net.connect({ ...address, allowHalfOpen: true })
        await new Promise((done, fail) => { socket.once('connect', done); socket.once('error', fail) })
        sockets.add(socket)
        const handle = handleOf(socket)
        return { readable: handle.readable, writable: handle.writable, close: () => { socket.destroy() } }
      },
      kill () {
        for (const socket of sockets) socket.destroy()
        child.kill()
      }
    }
  }
}

/** `dir` holds jco's `nymvpnd.js` and its core modules. Node needs `--experimental-wasm-jspi`. */
export function launchComponent (dir) {
  return async () => {
    if (typeof WebAssembly.Suspending !== 'function') throw new Error('run Node with --experimental-wasm-jspi')
    const host = await loadShimHost()
    const { instantiate } = await import(pathToFileURL(join(resolve(dir), 'nymvpnd.js')).href)
    const door = createDoor(nodeNet)
    const sink = () => new host.OutputStream(async (bytes) => { process.stderr.write(bytes) })
    const imports = systemClock(host.componentImports({
      args: ['nymvpnd'],
      env: { RUST_BACKTRACE: '1' },
      stdin: new host.InputStream(async () => new Uint8Array(0)),
      stdout: sink(),
      stderr: sink(),
      fs: {},
      preopens: {},
      net: door.net
    }))
    const run = await host.instantiateComponent(instantiate, async (name) => await WebAssembly.compile(await readFile(join(resolve(dir), name))), imports)
    const exited = run().finally(() => { door.close() })
    return { exited, connect: () => door.connect(), kill: () => { door.close() } }
  }
}
