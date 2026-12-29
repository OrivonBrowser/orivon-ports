// The site's own page: the link to Nym's pricing and the switch that takes the referral code off it.

import config from '../../referral.json' with { type: 'json' }
import { bindReferral, referralCode } from './referral.js'

const el = (id) => document.getElementById(id)

let storage
try {
  storage = localStorage
} catch {}

bindReferral({
  code: referralCode(config),
  disclosure: el('disclosure'),
  words: el('disclosure-words'),
  declined: el('no-referral'),
  storage,
  show: (url) => { el('get').href = url }
})
