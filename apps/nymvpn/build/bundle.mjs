// The served tree but the program: the three scripts bundled, the documents, the styles, the icon, the app's licence.

import { createRequire } from 'node:module'
import { cp, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import { stableBundlePaths, loadShimPlugin, printWarnings } from '../../../src/build/esbuild-kit.mjs'

export const PAGE_FILES = ['index.html', 'gui.html', 'host.html', 'styles.css', 'assets']
export const SCRIPTS = ['host', 'gui', 'site']

/** `programDir` holds jco's `nymvpnd.js`, which the hidden page imports as `program`. Returns the files the scripts are made of. */
export async function bundlePage ({ appDir, outDir, toolsDir, programDir }) {
  const esbuild = createRequire(join(toolsDir, 'package.json'))('esbuild')
  const { orivonShimPlugin } = await loadShimPlugin()
  const program = {
    name: 'nymvpn-program',
    setup (build) {
      build.onResolve({ filter: /^program$/ }, () => ({ path: join(programDir, 'nymvpnd.js') }))
    }
  }
  await mkdir(outDir, { recursive: true })
  const inputs = new Set()
  for (const name of SCRIPTS) {
    const result = await esbuild.build({
      entryPoints: [join(appDir, 'page', 'src', `${name}.js`)],
      outfile: join(outDir, `${name}.js`),
      bundle: true,
      platform: 'browser',
      format: 'iife',
      target: 'es2022',
      minify: true,
      // The licence notices of the bundled code, the Node shim's MIT notice among them, ship at the end of each script.
      legalComments: 'eof',
      logLevel: 'silent',
      metafile: true,
      plugins: [program, orivonShimPlugin(), stableBundlePaths()]
    })
    printWarnings(result)
    for (const input of Object.keys(result.metafile.inputs)) inputs.add(input)
  }
  for (const file of PAGE_FILES) await cp(join(appDir, 'page', file), join(outDir, file), { recursive: true })
  await cp(join(appDir, 'LICENSE'), join(outDir, 'LICENSE.txt'))
  return [...inputs]
}
