import type { IconName } from './ui'

const icon = (ios: string, android: string) => ({ ios, android, web: android }) as IconName

export const icons = {
  message: icon('bubble.left.fill', 'chat'),
  draft: icon('sparkles', 'auto_awesome'),
  problem: icon('exclamationmark.triangle.fill', 'warning'),
  person: icon('person.fill', 'person'),
  people: icon('person.2.fill', 'people'),
  addPerson: icon('person.badge.plus', 'person_add'),
  deal: icon('chart.bar.fill', 'bar_chart'),
  won: icon('trophy.fill', 'emoji_events'),
  signed: icon('signature', 'draw'),
  call: icon('phone.fill', 'call'),
  missed: icon('phone.down.fill', 'phone_missed'),
  voicemail: icon('recordingtape', 'voicemail'),
  calendar: icon('calendar', 'event'),
  task: icon('checkmark.circle', 'check_circle'),
  money: icon('dollarsign.circle.fill', 'payments'),
  star: icon('star.fill', 'star'),
  bell: icon('bell.fill', 'notifications'),
  settings: icon('gearshape.fill', 'settings'),
  search: icon('magnifyingglass', 'search'),
  email: icon('envelope.fill', 'mail'),
  stats: icon('chart.line.uptrend.xyaxis', 'trending_up'),
  camera: icon('camera.fill', 'photo_camera'),
  lock: icon('faceid', 'fingerprint'),
  signOut: icon('rectangle.portrait.and.arrow.right', 'logout'),
  add: icon('plus', 'add'),
  edit: icon('pencil', 'edit'),
  play: icon('play.fill', 'play_arrow'),
  pause: icon('pause.fill', 'pause'),
  next: icon('chevron.right', 'chevron_right'),
  home: icon('house.fill', 'home'),
  inbox: icon('tray.fill', 'inbox'),
  more: icon('ellipsis', 'more_horiz'),
  note: icon('note.text', 'sticky_note_2'),
  copy: icon('doc.on.doc', 'content_copy'),
  archive: icon('archivebox', 'archive'),
  close: icon('xmark', 'close'),
}

const byKind: Record<string, IconName> = {
  message: icons.message, draft_waiting: icons.draft, message_failed: icons.problem,
  new_lead: icons.addPerson, assigned: icons.person, deal_moved: icons.deal, deal_won: icons.won,
  proposal_signed: icons.signed, missed_call: icons.missed, voicemail: icons.voicemail,
  booking: icons.calendar, booking_changed: icons.calendar, booking_reminder: icons.calendar,
  task_assigned: icons.task, task_due: icons.task, daily_summary: icons.home, payment: icons.money, review: icons.star, team_alert: icons.bell, post_failed: icons.problem,
}
export const kindIcon = (kind: string) => byKind[kind] ?? icons.bell
