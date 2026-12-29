import type { IconName } from '@/components/ui'

/** One line of the menu. `web` and `label` are the website's; lib/menu.test.ts keeps the two menus the same. */
export type MenuRow = { web: string; label: string; path: string; icon: IconName; under?: string[] }

const icon = (ios: string, android: string) => ({ ios, android, web: android }) as IconName

export const MAIN: MenuRow[] = [
  { web: '/today', label: 'Today', path: '/', icon: icon('calendar.badge.checkmark', 'event_available') },
  { web: '/contacts', label: 'Contacts', path: '/contacts', icon: icon('person.2', 'group'), under: ['/contact/', '/archived', '/duplicates'] },
  { web: '/opportunities', label: 'Deals', path: '/pipelines', icon: icon('target', 'target'), under: ['/deal/'] },
  { web: '/conversations', label: 'Conversations', path: '/inbox', icon: icon('bubble.left', 'chat_bubble'), under: ['/conversation/'] },
  { web: '/calendars', label: 'Calendar', path: '/calendar', icon: icon('calendar', 'calendar_month'), under: ['/appointment/'] },
  { web: '/review', label: 'Needs review', path: '/review', icon: icon('checklist', 'assignment_turned_in') },
]

export const MORE: MenuRow[] = [
  { web: '/tasks', label: 'Tasks', path: '/tasks', icon: icon('list.bullet', 'checklist') },
  { web: '/assistant', label: 'Assistant', path: '/assistant', icon: icon('sparkles', 'auto_awesome') },
  { web: '/tags', label: 'Tags', path: '/tags', icon: icon('tag', 'sell') },
  { web: '/calls', label: 'Calls', path: '/calls', icon: icon('phone', 'call'), under: ['/dial'] },
  { web: '/marketing', label: 'Marketing', path: '/marketing', icon: icon('megaphone', 'campaign') },
  { web: '/templates', label: 'Templates', path: '/templates', icon: icon('rectangle.3.group', 'dashboard_customize') },
  { web: '/social', label: 'Social Planner', path: '/social', icon: icon('square.and.arrow.up', 'share') },
  { web: '/automations', label: 'Automations', path: '/automations', icon: icon('point.3.connected.trianglepath.dotted', 'account_tree') },
  { web: '/reporting', label: 'Dashboard', path: '/reporting', icon: icon('chart.bar', 'bar_chart') },
  { web: '/site-stats', label: 'Site stats', path: '/site-stats', icon: icon('chart.line.uptrend.xyaxis', 'show_chart') },
  { web: '/sites', label: 'Sites & Funnels', path: '/sites', icon: icon('globe', 'language') },
  { web: '/forms', label: 'Forms', path: '/forms', icon: icon('list.clipboard', 'assignment') },
  { web: '/surveys', label: 'Surveys', path: '/surveys', icon: icon('checkmark.circle', 'fact_check') },
  { web: '/payments', label: 'Payments', path: '/payments', icon: icon('creditcard', 'receipt_long') },
  { web: '/proposals', label: 'Proposals', path: '/proposals', icon: icon('signature', 'draw') },
  { web: '/reputation', label: 'Reputation', path: '/reviews', icon: icon('star', 'star') },
  { web: '/memberships', label: 'Memberships', path: '/memberships', icon: icon('graduationcap', 'school') },
  { web: '/communities', label: 'Communities', path: '/communities', icon: icon('bubble.left.and.bubble.right', 'forum') },
  { web: '/blog', label: 'Blog', path: '/blog', icon: icon('newspaper', 'newspaper') },
  { web: '/trigger-links', label: 'Trigger Links', path: '/trigger-links', icon: icon('link', 'link') },
  { web: '/affiliates', label: 'Affiliates', path: '/affiliates', icon: icon('person.2.circle', 'handshake') },
]

export const SETTINGS: MenuRow = {
  web: '/settings', label: 'Settings', path: '/settings', icon: icon('gearshape', 'settings'), under: ['/alert-settings', '/alert-check'],
}

/** True when the open screen is this row's, or one of the screens below it. */
export function isOpen(row: MenuRow, at: string) {
  if (row.path === at) return true
  if (row.path !== '/' && at.startsWith(`${row.path}/`)) return true
  return (row.under ?? []).some((start) => at.startsWith(start))
}

export const inMore = (at: string) => MORE.some((row) => isOpen(row, at))
