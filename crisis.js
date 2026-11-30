// A quick on-device check that runs before anything is sent anywhere.
// It is deliberately cautious: a false alarm costs a moment, a miss can cost a life.
// The server-side model runs its own check as a second layer.

// Text is normalized first: phone keyboards type curly apostrophes (’), people misspell,
// and Spanish accents vary. Patterns below match the normalized form.
export function normalize(text) {
  return String(text)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip accents (estarían -> estarian)
    .replace(/[‘’ʼ`´]/g, "'") // curly/odd apostrophes -> '
    .replace(/[“”]/g, '"')
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

const NT = "(?:don'?t|do not|dont|cant|can'?t|cannot)";
const PATTERNS = [
  // Suicide and wanting to die
  /\bsuicid/,
  /\bkill(?:ing)? ?my ?self\b/,
  /\bend(?:ing)? (?:my life|it all|things|everything)\b/,
  /\b(?:want|wanna|wish|wishing)(?:ed)? (?:to |i could |i was |i were )?(?:die|be dead|not be here|not exist|disappear)/,
  new RegExp(`\\b${NT} want to (?:live|be alive|wake up|be here|exist|keep living|go on)\\b`),
  /\bbetter off (?:dead|without me|if i (?:was|were)n'?t here)\b/,
  new RegExp(`\\b(?:no|${NT} see a?|${NT} find a?) ?(?:reason|point) (?:to|in|for) (?:liv|being here|be here|go on|going on|keep going|me being)`),
  /\bno (?:reason|point) (?:to|in) (?:liv|be here|being here|go on|going on|keep going)/,
  new RegExp(`\\b${NT} (?:keep )?(?:do|doing|go on|going on|take|handle) (?:this|it|life) any ?more\\b`),
  /\bgiv(?:e|ing) up on (?:everything|life|living|myself)\b/,
  /\bwant (?:everything|it all|it|life|the pain) to (?:stop|end)\b/,
  /\bend of my rope\b/,
  /\bfeel(?:ing)? (?:so |completely |completly |totally |utterly )?hope?l[ea]?s+\b/,
  // Self-harm and safety
  /\bself[- ]?harm/,
  /\b(?:cut|cutting|hurt|hurting|burn|burning|harm|harming) ?my ?self\b/,
  /\boverdos/,
  /\bhang ?my ?self\b/,
  new RegExp(`\\b(?:${NT}|not sure i can|don'?t think i can|dont think i can) (?:keep|stay) (?:my ?self|me) safe\\b`),
  /\b(?:unsafe|not safe) (?:with|around|by) my ?self\b/,
  // Harm to or from others
  /\b(?:kill|hurt) (?:him|her|them|someone|somebody|my (?:wife|husband|kids?|son|daughter|mom|dad|boss|partner))\b/,
  /\b(?:he|she|they) (?:hits?|beats?|chokes?|choked|hit|beat|hurts?) me\b/,
  /\b(?:afraid|scared) (?:he|she|they)(?:'ll| will) (?:kill|hurt) me\b/,
  // Spanish
  /\bno quiero (?:vivir|seguir viviendo|despertar|estar aqui)\b/,
  /\b(?:me )?quiero morir(?:me)?\b/,
  /\bquitarme la vida\b/,
  /\bestar(?:ian|ia) mejor sin mi\b/,
  /\b(?:hacerme dano|lastimarme|cortarme)\b/,
  /\bno (?:se si )?puedo (?:mantenerme|estar) a salvo\b/,
];

export function looksLikeCrisis(text) {
  const t = normalize(text);
  return PATTERNS.some((re) => re.test(t));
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
