// QR reading: zxing-wasm's reader. The `.wasm` it runs is vendored beside this file as `zxing_reader.wasm`.
import { setZXingModuleOverrides } from 'zxing-wasm/reader'

// Unless told where its WebAssembly is, zxing-wasm fetches it from a CDN. It is beside this file, so that is where it is looked for.
setZXingModuleOverrides({ locateFile: (name) => new URL(name, import.meta.url).href })

export { readBarcodes, prepareZXingModule, setZXingModuleOverrides } from 'zxing-wasm/reader'
