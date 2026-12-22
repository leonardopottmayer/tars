import type { SpeechVoice } from '@leonardopottmayer/tars-ai'

/** Gemini's prebuilt voices; each speaks every supported language. */
export const GEMINI_VOICES: readonly SpeechVoice[] = (
  [
    ['Kore', 'feminine', 'firm'], ['Aoede', 'feminine', 'breezy'], ['Leda', 'feminine', 'youthful'], ['Zephyr', 'feminine', 'bright'],
    ['Callirrhoe', 'feminine', 'easy-going'], ['Autonoe', 'feminine', 'bright'], ['Despina', 'feminine', 'smooth'], ['Erinome', 'feminine', 'clear'],
    ['Laomedeia', 'feminine', 'upbeat'], ['Achernar', 'feminine', 'soft'], ['Gacrux', 'feminine', 'mature'], ['Pulcherrima', 'feminine', 'forward'],
    ['Vindemiatrix', 'feminine', 'gentle'], ['Sulafat', 'feminine', 'warm'],
    ['Charon', 'masculine', 'informative'], ['Puck', 'masculine', 'upbeat'], ['Fenrir', 'masculine', 'excitable'], ['Orus', 'masculine', 'firm'],
    ['Enceladus', 'masculine', 'breathy'], ['Iapetus', 'masculine', 'clear'], ['Umbriel', 'masculine', 'easy-going'], ['Algieba', 'masculine', 'smooth'],
    ['Algenib', 'masculine', 'gravelly'], ['Rasalgethi', 'masculine', 'informative'], ['Alnilam', 'masculine', 'firm'], ['Schedar', 'masculine', 'even'],
    ['Achird', 'masculine', 'friendly'], ['Zubenelgenubi', 'masculine', 'casual'], ['Sadachbia', 'masculine', 'lively'], ['Sadaltager', 'masculine', 'knowledgeable'],
  ] as const
).map(([name, gender, character]) => ({ name, gender, character }))
