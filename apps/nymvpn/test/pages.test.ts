import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\s+/g, ' ')

describe('who learns what', () => {
  for (const path of ['../page/index.html', '../README.md']) {
    it(`is said in ${path.slice(3)}`, () => {
      const text = read(path)
      for (const who of [/entry gateway[^.]*your address[^.]*not the sites/i, /exit gateway[^.]*addresses of the sites[^.]*not yours/i,
        /Nym's account service[^.]*your account[^.]*hourly[^.]*not where they are spent/i, /1\.1\.1\.1\), or Quad9's \(9\.9\.9\.9\)[^.]*names of the sites[^.]*from the exit/i, /speed test[^.]*(\.cloudflare\.com\)[^.]*)?the exit's address/i]) {
        expect(text).toMatch(who)
      }
    })
  }
})
