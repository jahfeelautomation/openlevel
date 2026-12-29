import { describe, expect, it } from 'vitest'
import { board, dealEdits, dollars, stageOptions, startPipeline, type Deal } from './deals'

const deal = (over: Partial<Deal>): Deal => ({
  id: 'o1', pipeline_id: 'p1', stage_id: 's1', contact_id: null, contact_name: null, name: 'Fence', value_cents: 0,
  status: 'open', source: null, assignee: null, updated_at: '2026-12-27T10:00:00Z', ...over,
})
const stages = [{ id: 's1', name: 'New' }, { id: 's2', name: 'Quoted' }]

describe('the deal board', () => {
  it('puts open deals under their stage, in stage order, with what each stage is worth', () => {
    const deals = [deal({ id: 'a', stage_id: 's2', value_cents: 5000 }), deal({ id: 'b', value_cents: 100000 }), deal({ id: 'c', value_cents: 20000 })]
    expect(board(stages, deals, { show: 'open' })).toEqual([
      { id: 's1', title: 'New', cents: 120000, count: 2, data: [deals[1], deals[2]] },
      { id: 's2', title: 'Quoted', cents: 5000, count: 1, data: [deals[0]] },
    ])
  })
  it('keeps an empty stage, so the board shows the whole path', () => {
    expect(board(stages, [], { show: 'open' }).map((s) => s.count)).toEqual([0, 0])
  })
  it('leaves won and lost deals out until asked, then shows only those, newest first', () => {
    const deals = [deal({ id: 'a' }), deal({ id: 'w1', status: 'won' }), deal({ id: 'w2', status: 'won', updated_at: '2026-12-28T10:00:00Z' }), deal({ id: 'l', status: 'lost' }), deal({ id: 'x', status: 'abandoned' })]
    expect(board(stages, deals, { show: 'open' }).flatMap((s) => s.data.map((d) => d.id))).toEqual(['a'])
    expect(board(stages, deals, { show: 'won' })).toMatchObject([{ title: 'Won', data: [{ id: 'w2' }, { id: 'w1' }] }])
    expect(board(stages, deals, { show: 'lost' })).toMatchObject([{ title: 'Lost', data: [{ id: 'l' }, { id: 'x' }] }])
  })
  it('shows only one person\'s deals when asked', () => {
    expect(board(stages, [deal({ id: 'a', assignee: 'zoe' }), deal({ id: 'b' })], { show: 'open', onlyFor: 'zoe' })[0]!.data.map((d) => d.id)).toEqual(['a'])
  })
  it('never hides a deal whose stage was removed', () => {
    expect(board(stages, [deal({ id: 'a', stage_id: 'gone' })], { show: 'open' }).at(-1)).toMatchObject({ title: 'No stage', data: [{ id: 'a' }] })
  })
})

describe('an amount typed by hand', () => {
  it('reads what people type', () => {
    expect(dollars('$1,250')).toBe(125000)
    expect(dollars('99.5')).toBe(9950)
    expect(dollars('0.29')).toBe(29)
    expect(dollars('')).toBe(0)
  })
  it('refuses what is not an amount', () => {
    for (const bad of ['abc', '-5', '1.234', '1e5', '12 34']) expect(dollars(bad)).toBeNull()
  })
})

describe('saving a deal', () => {
  it('sends only what changed', () => {
    const was = deal({ value_cents: 5000, assignee: 'zoe' })
    expect(dealEdits(was, { name: ' Fence ', amount: '50', assignee: 'zoe', contactId: null })).toEqual({})
    expect(dealEdits(was, { name: 'Deck', amount: '75', assignee: '', contactId: 'c1' })).toEqual({ name: 'Deck', valueCents: 7500, assignee: null, contactId: 'c1' })
  })
})

describe('which pipeline to open', () => {
  const all = [{ id: 'p1', name: 'A', stages: [] }, { id: 'p2', name: 'B', stages }]
  it('opens the one used last, then the first', () => {
    expect(startPipeline(all, 'p2')?.id).toBe('p2')
    expect(startPipeline(all, 'gone')?.id).toBe('p1')
    expect(startPipeline([], 'p1')).toBeNull()
  })
})

describe('choosing a stage from every pipeline', () => {
  it('names the pipeline too, so two stages called the same can be told apart', () => {
    const all = [
      { id: 'p1', name: 'Sales', stages: [{ id: 's1', name: 'Offer' }] },
      { id: 'p2', name: 'Repairs', stages: [{ id: 's2', name: 'Offer' }] },
    ]
    expect(stageOptions(all)).toEqual([{ id: 's1', label: 'Offer (Sales)' }, { id: 's2', label: 'Offer (Repairs)' }])
  })
})
