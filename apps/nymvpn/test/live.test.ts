// `live.mjs` against the fake as its program, over real TCP, with a server on this computer standing for the sites.
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { FAKE_PASSPHRASE } from './fake-program.mjs'

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url))

describe('live.mjs', () => {
  it('signs in, connects, fetches through a stream and prints no secret', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nymvpn-live-'))
    const server = createServer((request, response) => {
      response.end(request.url === '/down' ? Buffer.alloc(2_000_000) : JSON.stringify({ country: 'XX' }))
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    await writeFile(join(dir, 'passphrase'), `${FAKE_PASSPHRASE}\n`)
    // The fake asks Nym's health address at a sign-in; a state that is signed in already keeps this test on this computer.
    await writeFile(join(dir, 'state'), JSON.stringify({ version: 1, signedIn: true }))
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [here('live.mjs')], {
        env: {
          ...process.env,
          NYMVPN_PASSPHRASE_FILE: join(dir, 'passphrase'),
          NYMVPN_STATE_FILE: join(dir, 'state'),
          NYMVPND_BIN: here('fake-program.mjs'),
          NYMVPN_INFO_URL: `${base}/info`,
          NYMVPN_SPEED_URL: `${base}/down`
        },
        timeout: 30_000
      })
      expect(stdout).toContain('country seen directly: XX, through the tunnel: XX')
      expect(stdout).toContain('downloaded 2.0 MB')
      expect(stdout).toContain('disconnected')
      expect(`${stdout}${stderr}`).not.toContain(FAKE_PASSPHRASE)
      expect(await readFile(join(dir, 'state'), 'utf8')).toContain('signedIn')
    } finally {
      server.close()
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
