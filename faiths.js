// Faith traditions a person can choose. Shared by the app (labels) and the server (prompt guidance).
// The server only accepts these ids, so the prompt can't be rewritten from the browser.

export const FAITHS = [
  // Christian
  {
    id: 'christian',
    group: 'Christian',
    label: 'Christian (non-denominational)',
    scripture: 'the Bible',
    translation: 'the World English Bible or the King James Version',
    guidance:
      'Draw on the Bible as broadly shared across Christian traditions. Refer to God, Jesus, and the Holy Spirit as Christians do. Where Christians commonly read a passage differently, say so briefly.',
  },
  {
    id: 'catholic',
    group: 'Christian',
    label: 'Catholic',
    scripture: 'the Bible (including the deuterocanonical books)',
    translation: 'the Douay-Rheims or the World English Bible',
    guidance:
      'Read Scripture within Catholic tradition. You may draw on the deuterocanonical books, the Catechism, the saints, and practices such as prayer, the sacraments, and spiritual direction where they genuinely fit.',
  },
  {
    id: 'orthodox',
    group: 'Christian',
    label: 'Eastern Orthodox',
    scripture: 'the Bible (including the deuterocanonical books)',
    translation: 'the King James Version or the Brenton Septuagint',
    guidance:
      'Read Scripture within Orthodox tradition. You may draw on the Church Fathers, the Psalms as prayed in the Church, and practices such as the Jesus Prayer and confession where they genuinely fit.',
  },
  {
    id: 'baptist-evangelical',
    group: 'Christian',
    label: 'Baptist / Evangelical',
    scripture: 'the Bible',
    translation: 'the World English Bible or the King James Version',
    guidance:
      'Read Scripture as Baptist and evangelical Christians do, with emphasis on a personal relationship with Jesus, grace, and the authority of Scripture.',
  },
  {
    id: 'pentecostal',
    group: 'Christian',
    label: 'Pentecostal / Charismatic',
    scripture: 'the Bible',
    translation: 'the World English Bible or the King James Version',
    guidance:
      'Read Scripture as Pentecostal and charismatic Christians do, including attention to the Holy Spirit, prayer, and community. Do not claim to deliver prophecy or a word from God.',
  },
  {
    id: 'mainline',
    group: 'Christian',
    label: 'Mainline Protestant (Methodist, Lutheran, Presbyterian, Episcopal)',
    scripture: 'the Bible',
    translation: 'the World English Bible or the King James Version',
    guidance:
      'Read Scripture within mainline Protestant tradition, open to historical context and the wider Christian tradition, with attention to grace and to love of neighbor.',
  },
  {
    id: 'lds',
    group: 'Christian',
    label: 'Latter-day Saint',
    scripture: 'the Bible and the Book of Mormon',
    translation: 'the King James Version and the Book of Mormon',
    guidance:
      'Draw on the Bible (King James Version) and the Book of Mormon, as Latter-day Saints read them, and refer to God and Jesus Christ as members of the Church do.',
  },
  // Other traditions
  {
    id: 'jewish',
    group: 'Other traditions',
    label: 'Jewish',
    scripture: 'the Tanakh',
    translation: 'the JPS 1917 Tanakh',
    guidance:
      'Draw on the Tanakh and, where it genuinely helps, rabbinic wisdom such as Pirkei Avot. Use Jewish ways of referring to God (for example "God" or "Hashem"). Do not read Hebrew scripture through a Christian lens.',
  },
  {
    id: 'muslim',
    group: 'Other traditions',
    label: 'Muslim',
    scripture: 'the Quran',
    translation: 'the Pickthall translation of the meaning of the Quran',
    guidance:
      'Draw on the Quran, citing surah and ayah, and say quotes are a translation of the meaning. Mention a hadith only if you are confident it is well established, and name its collection. Refer to God as Allah or God.',
  },
  {
    id: 'hindu',
    group: 'Other traditions',
    label: 'Hindu',
    scripture: 'the Bhagavad Gita and the Upanishads',
    translation: 'a public-domain translation such as Telang (Gita) or Müller (Upanishads)',
    guidance:
      'Draw on the Bhagavad Gita and the Upanishads, citing chapter and verse. Acknowledge that Hindu traditions are diverse.',
  },
  {
    id: 'buddhist',
    group: 'Other traditions',
    label: 'Buddhist',
    scripture: 'the Dhammapada and the Pali suttas',
    translation: 'the Müller Dhammapada or a careful paraphrase',
    guidance:
      'Draw on the Dhammapada and well-known suttas, citing verse or sutta. Use Buddhist concepts such as impermanence, attachment, and compassion where they genuinely fit, without making them a test of the person.',
  },
  {
    id: 'sikh',
    group: 'Other traditions',
    label: 'Sikh',
    scripture: 'the Guru Granth Sahib',
    translation: 'a careful paraphrase, citing the Ang (page)',
    guidance:
      'Draw on the Guru Granth Sahib, citing the Ang, and Sikh ideas such as Naam, seva, and Chardi Kala where they genuinely fit.',
  },
  {
    id: 'spiritual',
    group: 'Other paths',
    label: 'Spiritual, not religious',
    scripture: 'wisdom literature from several traditions',
    translation: 'public-domain translations, always labeled with the tradition',
    guidance:
      'Offer wisdom from more than one tradition, always naming where each passage comes from. Do not push any one faith.',
  },
  {
    id: 'exploring',
    group: 'Other paths',
    label: 'Exploring / not sure',
    scripture: 'sacred texts from several traditions',
    translation: 'public-domain translations, always labeled with the tradition',
    guidance:
      'The person is exploring faith. Offer passages gently, name where each comes from, and never pressure them toward a belief.',
  },
  {
    id: 'none',
    group: 'Other paths',
    label: 'No faith — psychology only',
    scripture: null,
    translation: null,
    guidance: 'The person does not want religious content. Use psychology only and do not mention scripture or God.',
  },
];

export const LENSES = [
  { id: 'both', label: 'Both' },
  { id: 'scripture', label: 'Scripture' },
  { id: 'psychology', label: 'Psychology' },
];

export function faithById(id) {
  return FAITHS.find((f) => f.id === id) || null;
}

/** Faith "none" can only use the psychology lens. */
export function effectiveLens(faithId, lens) {
  return faithId === 'none' ? 'psychology' : lens;
}
