// What the settings page shows for what the hidden page says, as plain data.

const WORKING = {
  checking: 'Checking your account',
  'getting-tickets': 'Getting tickets',
  registering: 'Registering with the gateways',
  connecting: 'Connecting',
  measuring: 'Checking how fast these gateways are',
  'signing-out': 'Removing this device from your account'
}

const PROBLEMS = {
  'bad-passphrase': 'Those words are not a NymVPN passphrase. Check them and try again.',
  'unknown-account': 'Nym has no account for this passphrase.',
  'inactive-account': 'This account is not active.',
  'device-limit': 'This account already has its full number of devices. Remove one on nym.com, then try again.',
  offline: 'Nym could not be reached. Check your connection and try again.'
}

const sentence = (words) => words === '' ? words : words[0].toUpperCase() + words.slice(1)

/** What a refusal of the program means to the person. */
export const problemWords = ({ code, words }) => PROBLEMS[code] ?? (sentence(words ?? '') || 'Something went wrong.')

export function screenOf (view) {
  if (view === undefined) return 'loading'
  if (view === null) return 'silent'
  const phase = view.status?.phase
  if (phase === undefined) return 'loading'
  if (phase === 'signed-out') return 'signed-out'
  if (phase === 'no-subscription') return 'no-subscription'
  if (phase === 'connected') return 'connected'
  if (phase === 'idle') return 'ready'
  if (phase === 'failed') return 'failed'
  return Object.hasOwn(WORKING, phase) ? 'working' : 'loading'
}

/** Nym gives tickets in about 15 seconds: past this many it is said that it is slow. */
const SLOW_TICKETS = 45

/** The seconds Nym has owed tickets for once that is long, otherwise undefined. */
export function slowTickets (status, now) {
  if (status?.phase !== 'getting-tickets' || !Number.isFinite(status.waitingSince)) return undefined
  const seconds = Math.floor(now / 1000) - status.waitingSince
  return seconds > SLOW_TICKETS ? seconds : undefined
}

export function workingTitle (status, now) {
  if (status.phase === 'signing-out') return 'Signing out'
  return slowTickets(status, now) === undefined ? 'Working' : 'Waiting for Nym'
}

export function workingWords (status, now) {
  const seconds = slowTickets(status, now)
  if (seconds === undefined) return WORKING[status.phase] ?? 'Working'
  const minutes = Math.floor(seconds / 60)
  const ago = minutes < 1 ? 'less than a minute' : minutes < 120 ? `${minutes} min` : `${Math.floor(minutes / 60)} hours`
  return `Nym took the request for your tickets ${ago} ago and has not sent them yet. It is slow at the moment; your account is fine. NymVPN keeps asking, and connects by itself as soon as they arrive.`
}

export function countryName (code, names) {
  if (typeof code !== 'string' || code === '') return 'Unknown'
  try {
    return names?.of(code) ?? code
  } catch {
    return code
  }
}

/** An account id is too long to read: its first 10 and last 4 characters stand for it. */
export const shortAccount = (id) => id.length > 17 ? `${id.slice(0, 10)}...${id.slice(-4)}` : id

/** Words with no break inside them. */
export const trafficWords = (traffic) => [[traffic?.down, 'down'], [traffic?.up, 'up']]
  .map(([bytes, way]) => `${sizeWords(bytes)} ${way}`.replaceAll(' ', '\u00a0'))
  .join(', ')

export function sizeWords (bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 MB'
  const units = ['MB', 'GB', 'TB']
  let value = bytes / 1e6
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit += 1
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

export function timeLeftWords (until, now) {
  const end = Date.parse(until)
  if (!Number.isFinite(end)) return 'Unknown'
  const minutes = Math.floor((end - now) / 60_000)
  if (minutes <= 0) return 'Ended'
  if (minutes < 60) return `${minutes} min`
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} hours`
  return `${Math.floor(minutes / (24 * 60))} days`
}

export function usageWords (usage) {
  if (usage === null || usage === undefined) return 'Unknown'
  return `${usage.usedGB} of ${usage.limitGB} GB`
}

/** `[{ value, label }]`, "Any" first. `which` is `entry` or `exit`. */
export function countryOptions (countries, which, names) {
  const usable = (countries ?? []).filter((entry) => entry[which] > 0)
  const options = usable.map((entry) => ({ value: entry.code, label: countryName(entry.code, names) }))
  options.sort((a, b) => a.label.localeCompare(b.label))
  return [{ value: '', label: 'Any' }, ...options]
}

/** The passphrase as the program reads it: single spaces, no line breaks. */
export const tidyPassphrase = (text) => text.replace(/\s+/g, ' ').trim()
