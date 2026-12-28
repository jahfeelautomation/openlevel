import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTestShop } from '../notifications/test-shop'
import { ConversationsRepo } from './conversations-repo'

type Shop = Awaited<ReturnType<typeof openTestShop>>

describe('the inbox list', () => {
  let shop: Shop
  beforeEach(async () => {
    shop = await openTestShop()
    await shop.db.query(`INSERT INTO conversations (id, location_id, channel, provider, external_id, status, last_message_at, latest_inbound_id) VALUES
      ('v1', 'shop', 'sms', 'twilio', 'a', 'open', '2026-12-27T10:00:00Z', 'm1'),
      ('v2', 'shop', 'sms', 'twilio', 'b', 'open', '2026-12-27T12:00:00Z', 'm3'),
      ('v3', 'shop', 'sms', 'twilio', 'c', 'open', NULL, NULL),
      ('v4', 'shop', 'sms', 'twilio', 'd', 'closed', '2026-12-27T09:00:00Z', 'm6')`)
    await shop.db.query(`INSERT INTO messages (id, location_id, conversation_id, direction, channel, body, status, attachments, created_at) VALUES
      ('m1', 'shop', 'v1', 'inbound', 'sms', 'Can you come Tuesday?', 'received', '[]', '2026-12-27T10:00:00Z'),
      ('m2', 'shop', 'v2', 'outbound', 'sms', 'Hi', 'sent', '[]', '2026-12-27T11:00:00Z'),
      ('m3', 'shop', 'v2', 'inbound', 'sms', '', 'received', '[{"url":"https://x","contentType":"image/jpeg"}]', '2026-12-27T11:30:00Z'),
      ('m4', 'shop', 'v2', 'outbound', 'sms', 'Thanks, got the picture', 'sent', '[]', '2026-12-27T12:00:00Z'),
      ('m5', 'shop', 'v1', 'outbound', 'sms', 'Yes', 'failed', '[]', '2026-12-27T10:05:00Z'),
      ('m6', 'shop', 'v4', 'inbound', 'sms', 'Bye', 'received', '[{"url":"https://x"}]', '2026-12-27T09:00:00Z')`)
  })
  afterEach(async () => {
    await (shop.db as { close?: () => Promise<void> }).close?.()
  })

  it('shows the last message of each, newest first', async () => {
    const rows = await new ConversationsRepo(shop.db, 'shop').inbox(100)
    expect(rows.map((r) => [r.id, r.last_message, r.last_direction, r.last_status, r.last_files])).toEqual([
      ['v2', 'Thanks, got the picture', 'outbound', 'sent', 0],
      ['v1', 'Yes', 'outbound', 'failed', 0],
      ['v4', 'Bye', 'inbound', 'received', 1],
      ['v3', null, null, null, 0],
    ])
  })
  it('says which customers are still waiting, even when a reply failed', async () => {
    const rows = await new ConversationsRepo(shop.db, 'shop').inbox(100)
    expect(rows.filter((r) => r.waiting).map((r) => r.id)).toEqual(['v1'])
  })
  it('keeps to one business', async () => {
    expect(await new ConversationsRepo(shop.db, 'other').inbox(100)).toEqual([])
  })
})
