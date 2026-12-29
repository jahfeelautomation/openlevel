import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COLORS } from './colors'

const root = join(__dirname, '..')
const files = (dir: string): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) && !e.name.includes('.test.') ? [`${dir}/${e.name}`] : [],
  )
const all = ['app', 'components', 'lib'].flatMap(files).filter((f) => f !== 'lib/colors.js')
const read = (f: string) => readFileSync(join(root, f), 'utf8')

describe('the app has the website look', () => {
  it('uses the exact website colours', () => {
    const css = readFileSync(join(root, '../src/index.css'), 'utf8')
    const web = Object.fromEntries([...css.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2].toLowerCase()]))
    const flat = Object.fromEntries(
      Object.entries(COLORS).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : Object.entries(v).map(([n, c]) => [`${k}-${n}`, c]))),
    )
    expect(Object.keys(web).length).toBeGreaterThan(25)
    expect(flat).toMatchObject(web)
  })
  it('has no dark leftovers on any screen', () => {
    const left = all.flatMap((f) => [...read(f).matchAll(/\b(?:bg|text|border)-(?:zinc-\d+|brand(?![-\w]))/g)].map((m) => `${f}: ${m[0]}`))
    expect(left).toEqual([])
  })
  it('takes every colour from one place', () => {
    // The iPhone widget and the alert light are drawn by the phone, outside the app's own screens.
    const own = ['lib/colors.ts', 'lib/home-widget.ios.tsx', 'lib/push.ts']
    const loose = all.filter((f) => !own.includes(f)).flatMap((f) => [...read(f).matchAll(/#[0-9a-f]{6}\b/gi)].map((m) => `${f}: ${m[0]}`))
    expect(loose).toEqual([])
  })
  it('tells the phone the app is light', () => {
    expect(JSON.parse(read('app.json')).expo.userInterfaceStyle).toBe('light')
    expect(read('app/_layout.tsx')).not.toMatch(/DarkTheme/)
  })
})
