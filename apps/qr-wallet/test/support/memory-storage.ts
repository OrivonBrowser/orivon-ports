// The part of `Storage` the host reads and writes, over a Map: the page's `localStorage` as a test has it.
export interface MemoryStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  readonly values: Map<string, string>
}

export function memoryStorage (): MemoryStorage {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) }
  }
}
