// Workaround for a shim before 0.7.0, whose SQLite corrupted a file that two connections wrote: pkc-js's `LRUStorage` opens one
// connection for each cache name (the name-resolution cache, the evm-contract challenge's wallet cache) on one file,
// `<dataPath>/lru-storage`, and here each cache name has a file of its own. The shim this repository pins holds both on one file
// (node/test/lru-storage-files.test.ts); the patch stays until a release of the app is proven without it, since taking it out
// moves the caches back to `lru-storage`, and both start empty.

import { replaceOnce } from './text-patch.mjs'

const OLD_FILE = 'path.join(this._opts.pkc.dataPath, "lru-storage")'
// A cache name is the SQL name of a table (pkc-js writes it unquoted), so it is made of word characters; the replace is a guard.
const NEW_FILE = 'path.join(this._opts.pkc.dataPath, "lru-storage-" + String(this._opts.cacheName).replace(/[^\\w.-]/g, "_"))'

/** @type {import('./text-patch.mjs').Patch} */
export const lruStorageFiles = {
  name: 'each LRUStorage cache has its own file',
  file: /@pkcprotocol[\\/]pkc-js[\\/]dist[\\/]bundled[\\/]chunks[\\/]node-[\w-]+\.js$/,
  apply: replaceOnce(OLD_FILE, NEW_FILE)
}
