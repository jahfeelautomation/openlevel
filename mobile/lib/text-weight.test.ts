import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { withWeight } from './text-weight'

const root = fileURLToPath(new URL('..', import.meta.url))
const files = ['app', 'components'].flatMap((dir) =>
  (readdirSync(join(root, dir), { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx')).map((f) => join(dir, f).replaceAll('\\', '/')),
)

// With Android's Bold text on, words with no weight of their own are measured thin and drawn bold,
// so the last word of a line drops off.
describe('every text says how heavy it is', () => {
  it('gives plain text the normal weight', () => {
    expect(withWeight('text-slate-500 text-lg', false)).toBe('font-sans text-slate-500 text-lg font-normal')
    expect(withWeight(undefined, false)).toBe('font-sans font-normal')
  })
  it('leaves a weight that is already there', () => {
    expect(withWeight('font-semibold text-white', false)).toBe('font-sans font-semibold text-white')
    expect(withWeight('text-white font-bold', false)).toBe('font-sans text-white font-bold')
  })
  it('lets text inside other text keep the weight around it', () => {
    expect(withWeight('text-lime', true)).toBe('text-lime')
    expect(withWeight(undefined, true)).toBeUndefined()
  })
  it('writes in the website font, typing boxes too', () => {
    const boxes = files.filter((f) => /<TextInput\b/.test(readFileSync(join(root, f), 'utf8')))
    expect(boxes.length).toBeGreaterThan(2)
    expect(boxes.filter((f) => !/font-sans/.test(readFileSync(join(root, f), 'utf8')))).toEqual([])
  })
  it('is a style the app really gets, because the style builder reads this folder', () => {
    expect(readFileSync(join(root, 'tailwind.config.js'), 'utf8')).toMatch(/content: \[[^\]]*"\.\/lib\//)
  })
  it('is used by every screen instead of the plain one', () => {
    const plain = files.filter((f) => f !== 'components/text.tsx' && /import \{[^}]*\bText\b[^}]*\} from 'react-native'/.test(readFileSync(join(root, f), 'utf8')))
    expect(plain).toEqual([])
  })
})

describe('the app wears the website colours', () => {
  it('has none of the old greys left in the screens', () => {
    const grey = /#(09090b|18181b|27272a|3f3f46|52525b|71717a|a1a1aa|e4e4e7)\b/i
    expect(files.filter((f) => grey.test(readFileSync(join(root, f), 'utf8')))).toEqual([])
  })
})
