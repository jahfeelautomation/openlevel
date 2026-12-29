/** Words spoken into a text box. The phone sends a piece again and again as it hears more, then once as finished. */
export type Talk = { text: string; now: string }

export const startTalk = (before: string): Talk => ({ text: before, now: '' })

function add(text: string, piece: string) {
  const words = piece.trim()
  if (!words) return text
  const fresh = !text.trim() || /[.!?\n]\s*$/.test(text)
  return `${text}${text && !/\s$/.test(text) ? ' ' : ''}${fresh ? words[0]!.toUpperCase() + words.slice(1) : words}`
}

export function heard(talk: Talk, words: string, finished: boolean): Talk {
  if (!finished) return { ...talk, now: words }
  // An empty finish means the phone stopped early: what it last heard still counts.
  return { text: add(talk.text, words.trim() ? words : talk.now), now: '' }
}

export const wordsSoFar = (talk: Talk) => add(talk.text, talk.now)

const PROBLEMS: Record<string, string | null> = {
  aborted: null,
  interrupted: null,
  'not-allowed': 'To talk instead of type, allow the microphone and speech for OpenLevel in your phone\'s Settings.',
  'no-speech': 'Nothing was heard. Tap Talk and try again.',
  'speech-timeout': 'Nothing was heard. Tap Talk and try again.',
  network: 'Turning speech into text needs the internet right now. You can type instead.',
}

/** What to tell the person, or null when nothing is wrong. */
export const talkProblem = (code: string): string | null =>
  code in PROBLEMS ? PROBLEMS[code] : 'This phone could not listen just now. You can type instead.'
