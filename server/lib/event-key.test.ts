import { expect, test } from 'vitest'
import { inboundMessageEvent } from './event-key'

test('a customer message event is keyed by its saved message', () => {
  const message = { locationId: 'locA', contactId: 'c1', messageId: 'm1' }
  expect(inboundMessageEvent(message)).toEqual({
    locationId: 'locA',
    triggerType: 'inbound_message',
    contactId: 'c1',
    eventKey: 'inbound_message:message:m1',
  })
})
