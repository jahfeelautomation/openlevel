import { chatHistory, type Turn } from './assistant'

const turn = (role: Turn['role'], content: string, extra: Partial<Turn> = {}): Turn => ({ id: content, role, content, ...extra })

describe('chatHistory', () => {
  it('sends only who said what', () => {
    expect(chatHistory([turn('operator', 'Who owes me?'), turn('assistant', 'Dana.', { proposals: [], sources: [{ kind: 'invoice', id: 'i1', label: 'Dana: Invoice', at: null }] })])).toEqual([
      { role: 'operator', content: 'Who owes me?' },
      { role: 'assistant', content: 'Dana.' },
    ])
  })
  it('leaves out a question that failed to send', () => {
    expect(chatHistory([turn('operator', 'Lost', { failed: true }), turn('operator', 'Kept')])).toEqual([
      { role: 'operator', content: 'Kept' },
    ])
  })
  it('keeps the newest twenty', () => {
    const many = Array.from({ length: 25 }, (_, i) => turn('operator', `m${i}`))
    const kept = chatHistory(many)
    expect(kept).toHaveLength(20)
    expect(kept[19]?.content).toBe('m24')
  })
})
