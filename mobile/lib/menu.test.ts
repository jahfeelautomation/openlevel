import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAIN, MORE, SETTINGS, inMore, isOpen } from './menu'

const shell = readFileSync(join(__dirname, '../../src/features/shell/AppShell.tsx'), 'utf8')
const rows = (name: string) => {
  const block = new RegExp(`const ${name}: NavItem\\[\\] = \\[([\\s\\S]*?)\\n\\]`).exec(shell)![1]
  return [...block.matchAll(/to: '([^']+)', label: '([^']+)'/g)].map((m) => ({ web: m[1], label: m[2] }))
}

describe('the menu is the website menu', () => {
  it('has the same main rows in the same order', () => {
    expect(MAIN.map(({ web, label }) => ({ web, label }))).toEqual(rows('MAIN'))
  })
  it('has the same rows under More in the same order', () => {
    expect(rows('MORE').length).toBeGreaterThan(15)
    expect(MORE.map(({ web, label }) => ({ web, label }))).toEqual(rows('MORE'))
  })
  it('ends with Settings', () => {
    expect(SETTINGS.web).toBe('/settings')
  })
  it('marks the row of the screen that is open, and the screens below it', () => {
    const contacts = MAIN.find((r) => r.web === '/contacts')!
    expect(isOpen(contacts, '/contacts')).toBe(true)
    expect(isOpen(contacts, '/contact/abc')).toBe(true)
    expect(isOpen(contacts, '/calendar')).toBe(false)
    const today = MAIN[0]
    expect(isOpen(today, '/')).toBe(true)
    expect(isOpen(today, '/contacts')).toBe(false)
  })
  it('opens More by itself when the open screen lives there', () => {
    expect(inMore('/calls')).toBe(true)
    expect(inMore('/dial')).toBe(true)
    expect(inMore('/contacts')).toBe(false)
  })
})
