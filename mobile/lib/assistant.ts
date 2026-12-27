/** The assistant chat. It answers and suggests; nothing changes until a suggestion is confirmed. */

export type Proposal = { id: string; verb: string; params: Record<string, unknown>; summary: string }

export type Turn = {
  id: string
  role: 'operator' | 'assistant'
  content: string
  proposals?: Proposal[]
  /** The question never got an answer, so the assistant has not seen it. */
  failed?: boolean
}

const KEEP = 20

/** What the assistant is told about the chat so far. */
export function chatHistory(turns: Turn[]) {
  return turns
    .filter((turn) => !turn.failed)
    .slice(-KEEP)
    .map(({ role, content }) => ({ role, content }))
}
