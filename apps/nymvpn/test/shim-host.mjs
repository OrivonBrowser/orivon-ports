// The parts of `orivon-shim`'s WASI 0.2 host that Node can run, bundled: the package ships TypeScript, which Node does not
// load from node_modules.

import { createRequire } from 'node:module'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)

export async function loadShimHost () {
  const esbuild = require('esbuild')
  const resolveDir = join(require.resolve('orivon-shim/package.json'), '..', 'src', 'shim', 'wasi-p2')
  const outfile = join(await mkdtemp(join(tmpdir(), 'nymvpn-shim-')), 'host.mjs')
  await esbuild.build({
    stdin: {
      contents: [
        "export { componentImports } from './imports.ts'",
        "export { runComponent, instantiateComponent } from './run.ts'",
        "export { socketInterfaces } from './sockets.ts'",
        "export { InputStream, OutputStream, poll } from './io.ts'"
      ].join('\n'),
      resolveDir,
      loader: 'ts'
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'silent'
  })
  return await import(pathToFileURL(outfile).href)
}
