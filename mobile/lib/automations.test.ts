import { describe, expect, it } from 'vitest'
import * as web from '../../src/features/automations/automation-meta'
import { ACTIONS, DEAL_STATUSES, draftOf, newDraft, runLabel, stepBlock, stepText, stepToSave, TRIGGERS, triggerBlock, triggerConfig, triggerText } from './automations'

const stages = { s1: 'Offer (Sales)' }
const people = { p1: 'Zoe' }

describe('Automations read like the website', () => {
  it('has the same triggers, steps and deal statuses, by the same names', () => {
    expect(TRIGGERS).toEqual(web.TRIGGERS.map((id) => ({ id, label: web.triggerMeta(id).label })))
    expect(ACTIONS).toEqual(web.ACTIONS.map((id) => ({ id, label: web.actionMeta(id).label })))
    expect(DEAL_STATUSES).toEqual(web.DEAL_STATUSES.map((s) => ({ id: s.value, label: s.label })))
  })
  it('says what starts it in the same words', () => {
    for (const [trigger_type, trigger_config] of [
      ['contact_created', {}], ['tag_added', { tag: 'seller' }], ['tag_added', {}], ['deal_stage_changed', { stageId: 's1' }],
      ['deal_stage_changed', { stageId: 'gone' }], ['deal_status_changed', { status: 'won' }],
    ] as const) {
      const w = { trigger_type, trigger_config }
      expect(triggerText(w, stages)).toBe(web.triggerLabel(w, stages))
    }
  })
  it('says what each step does in the same words', () => {
    const steps: [string, Record<string, unknown>][] = [
      ['send_sms', { body: 'Hi' }], ['send_sms', {}], ['send_email', { subject: 'Hello', body: 'x' }], ['send_email', { body: 'x' }], ['send_email', {}],
      ['add_tag', { tag: 'lead' }], ['add_tag', {}], ['remove_tag', { tag: 'lead' }], ['create_task', { title: 'Call', dueInDays: 1 }],
      ['create_task', { title: 'Call', dueInDays: 3 }], ['create_task', { title: 'Call' }], ['create_task', {}], ['move_deal', { stageId: 's1' }],
      ['move_deal', { stageId: 'gone' }], ['move_deal', {}], ['assign_owner', { operatorId: 'p1' }], ['assign_owner', { operatorId: 'gone' }], ['assign_owner', {}],
      ['notify_team', { to: 'everyone', message: 'Go' }], ['notify_team', { to: 'owner', message: 'Go' }], ['notify_team', { to: 'p1', message: 'Go' }],
      ['notify_team', { to: 'gone', message: 'Go' }], ['notify_team', { message: 'Go' }], ['notify_team', {}],
      ['wait', { minutes: 1 }], ['wait', { days: 1, hours: 2 }], ['wait', {}],
    ]
    for (const [type, config] of steps) expect(stepText({ type, config }, stages, people)).toBe(web.actionSummary(type, config, stages, people))
  })
  it('names how a run ended', () => {
    expect(['completed', 'waiting', 'running', 'failed'].map(runLabel)).toEqual(['Completed', 'Waiting', 'Running', 'Failed'])
  })
})

describe('writing a step', () => {
  it('says what is missing', () => {
    expect(stepBlock(newDraft('send_sms'))).toBe('Write the message.')
    expect(stepBlock({ ...newDraft('send_email'), body: 'x' })).toBe('Write the subject and the message.')
    expect(stepBlock(newDraft('add_tag'))).toBe('Write the tag.')
    expect(stepBlock(newDraft('create_task'))).toBe('Write the task.')
    for (const days of ['0', '1.5', '400', 'x']) expect(stepBlock({ ...newDraft('create_task'), title: 'Call', days })).toBe('Days must be a whole number from 1 to 365.')
    expect(stepBlock(newDraft('move_deal'))).toBe('Pick a stage.')
    expect(stepBlock(newDraft('assign_owner'))).toBe('Pick a person.')
    expect(stepBlock(newDraft('notify_team'))).toBe('Write the message.')
    expect(stepBlock({ ...newDraft('wait'), amount: '0' })).toBe('Write how long to wait.')
    expect(stepBlock({ ...newDraft('send_sms'), body: 'Hi' })).toBeNull()
  })
  it('saves only what that kind of step uses', () => {
    expect(stepToSave({ ...newDraft('send_sms'), body: ' Hi ', tag: 'x' })).toEqual({ type: 'send_sms', config: { body: 'Hi' } })
    expect(stepToSave({ ...newDraft('create_task'), title: 'Call', days: ' ' })).toEqual({ type: 'create_task', config: { title: 'Call' } })
    expect(stepToSave({ ...newDraft('notify_team'), body: 'Go' })).toEqual({ type: 'notify_team', config: { to: 'everyone', message: 'Go' } })
    expect(stepToSave({ ...newDraft('wait'), amount: '2', unit: 'days' })).toEqual({ type: 'wait', config: { days: 2 } })
  })
  it('opens a saved step and saves it back the same', () => {
    for (const step of [
      { type: 'send_email', config: { subject: 'Hello', body: 'x' } }, { type: 'create_task', config: { title: 'Call', dueInDays: 3 } },
      { type: 'move_deal', config: { stageId: 's1' } }, { type: 'assign_owner', config: { operatorId: 'p1' } },
      { type: 'notify_team', config: { to: 'p1', message: 'Go' } }, { type: 'remove_tag', config: { tag: 'lead' } }, { type: 'wait', config: { hours: 3 } },
    ]) expect(stepToSave(draftOf(step))).toEqual(step)
  })
  it('keeps the length of a wait written in mixed units', () => {
    expect(stepToSave(draftOf({ type: 'wait', config: { days: 1, hours: 2 } }))).toEqual({ type: 'wait', config: { hours: 26 } })
  })
})

describe('choosing what starts it', () => {
  it('asks for the tag, stage or status it needs', () => {
    expect(triggerBlock('contact_created', '')).toBeNull()
    expect(triggerBlock('tag_added', ' ')).toBe('Write the tag that starts it.')
    expect(triggerBlock('deal_stage_changed', '')).toBe('Pick the stage that starts it.')
    expect(triggerBlock('deal_status_changed', '')).toBe('Pick the status that starts it.')
    expect(triggerBlock('tag_added', 'seller')).toBeNull()
  })
  it('saves it the way the server reads it', () => {
    expect(triggerConfig('tag_added', ' seller ')).toEqual({ tag: 'seller' })
    expect(triggerConfig('deal_stage_changed', 's1')).toEqual({ stageId: 's1' })
    expect(triggerConfig('deal_status_changed', 'won')).toEqual({ status: 'won' })
    expect(triggerConfig('contact_created', 'left over')).toEqual({})
  })
})
