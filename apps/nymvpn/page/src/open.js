// The tunnel's opener: a stream the program opened, or an error whose `code` the browser reads.

import { failure } from './pipe.js'

const CODES = {
  notFound: 'notFound',
  reset: 'reset',
  timeout: 'timeout',
  'signed-out': 'unavailable',
  'no-subscription': 'unavailable'
}

const WORDS = {
  'signed-out': 'NymVPN is signed out: sign in on its settings page',
  'no-subscription': 'this NymVPN account has no active subscription'
}

export function createOpener (program) {
  return async ({ host, port, isolation }) => {
    try {
      const stream = await program.openStream({ host, port, isolation })
      return { readable: stream.readable, writable: stream.writable }
    } catch (error) {
      const said = error?.code
      const words = WORDS[said] ?? String(error?.message ?? 'NymVPN could not open the connection')
      throw failure(CODES[said] ?? 'unreachable', words)
    }
  }
}
