import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../page/styles.css', import.meta.url), 'utf8')

const colours = (block: string) => Object.fromEntries([...block.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]))

function luminance (hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast (a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high! + 0.05) / (low! + 0.05)
}

describe('the styles', () => {
  const [light, dark] = css.split('prefers-color-scheme: dark').map(colours) as [Record<string, string>, Record<string, string>]

  it('reads at 4.5:1 in every pair of colours, light and dark', () => {
    for (const theme of [light, dark]) {
      for (const [text, ground] of [['fg', 'bg'], ['muted', 'bg'], ['accent', 'bg'], ['error', 'bg'], ['accent-fg', 'accent']] as const) {
        expect(contrast(theme[text]!, theme[ground]!), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('outline buttons and inputs at 3:1 against the page, light and dark', () => {
    for (const theme of [light, dark]) expect(contrast(theme.control!, theme.bg!)).toBeGreaterThanOrEqual(3)
    expect(css.match(/border: 1px solid var\(--control\)/g)).toHaveLength(2)
  })
})
