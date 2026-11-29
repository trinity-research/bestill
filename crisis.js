// A quick on-device check that runs before anything is sent anywhere.
// It is deliberately cautious: a false alarm costs a moment, a miss can cost a life.
// The server-side model runs its own check as a second layer.

const PATTERNS = [
  /\bsuicid/i,
  /\bkill(ing)?\s+my\s*self\b/i,
  /\bend(ing)?\s+(my\s+life|it\s+all|things)\b/i,
  /\b(want|wanna|wish)(ed)?\s+(to\s+)?(die|be\s+dead|disappear\s+forever)\b/i,
  /\bdon'?t\s+want\s+to\s+(live|be\s+alive|wake\s+up|be\s+here\s+anymore)\b/i,
  /\bbetter\s+off\s+(dead|without\s+me)\b/i,
  /\bno\s+(reason|point)\s+(to|in)\s+(live|living|going\s+on)\b/i,
  /\bself[-\s]?harm/i,
  /\b(cut|cutting|hurt|hurting|burn|burning)\s+my\s*self\b/i,
  /\boverdos/i,
  /\bhang\s+my\s*self\b/i,
  /\b(kill|hurt)\s+(him|her|them|someone|somebody|my\s+(wife|husband|kids?|son|daughter|mom|dad|boss))\b/i,
  /\b(he|she|they)\s+(hits?|beats?|chokes?|choked|hit|beat)\s+me\b/i,
  /\b(afraid|scared)\s+(he|she|they)('ll|\s+will)\s+(kill|hurt)\s+me\b/i,
];

export function looksLikeCrisis(text) {
  return PATTERNS.some((re) => re.test(text));
}

export const RESOURCES = [
  {
    name: '988 Suicide & Crisis Lifeline',
    detail: 'Call or text 988, any time (US)',
    links: [
      { label: 'Call 988', href: 'tel:988' },
      { label: 'Text 988', href: 'sms:988' },
    ],
  },
  {
    name: 'Crisis Text Line',
    detail: 'Text HOME to 741741 (US)',
    links: [{ label: 'Text HOME', href: 'sms:741741?&body=HOME' }],
  },
  {
    name: 'National Domestic Violence Hotline',
    detail: 'Call 1-800-799-7233 or text START to 88788',
    links: [
      { label: 'Call', href: 'tel:18007997233' },
      { label: 'Text START', href: 'sms:88788?&body=START' },
    ],
  },
  {
    name: 'In immediate danger',
    detail: 'Call 911 or your local emergency number',
    links: [{ label: 'Call 911', href: 'tel:911' }],
  },
  {
    name: 'Outside the US',
    detail: 'Find a free, confidential line in your country',
    links: [{ label: 'findahelpline.com', href: 'https://findahelpline.com' }],
  },
];
