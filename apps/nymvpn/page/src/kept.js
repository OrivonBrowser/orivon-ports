// What this page remembers on this computer: flags only, never a code or a word. Storage that is missing or refuses leaves
// the flag in memory.

export function createKept (storage) {
  const memory = new Map()
  return {
    has (key) {
      if (memory.has(key)) return true
      try {
        return storage?.getItem(key) === 'yes'
      } catch {
        return false
      }
    },
    set (key) {
      memory.set(key, true)
      try {
        storage?.setItem(key, 'yes')
      } catch {}
    }
  }
}
