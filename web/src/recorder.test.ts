import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
vi.stubGlobal('navigator', {})
vi.stubGlobal('matchMedia', () => ({ matches: false }))
const { problemIn } = await import('./recorder')
type Sample = import('./recorder').Sample

const sample = (patch: Partial<Sample> = {}): Sample => ({
  t: 0, why: 'tick', route: 'train', inner: 852, client: 852, vv: [852, 0, 0, 1], scrollY: 0, scrollH: 852, contained: false,
  fixed: [0, 852], units: [852, 852, 852], safe: ['59px', '34px'], focus: null, bars: {}, ...patch,
})

describe('problemIn', () => {
  it('is quiet when bars sit where they belong', () => {
    expect(problemIn(sample({ bars: { tabbar: [762, 852], rest: [746, 806] } }), 852)).toBeUndefined()
  })
  it('notices a tab bar or rest bar away from the bottom', () => {
    expect(problemIn(sample({ bars: { tabbar: [400, 490] } }), 852)).toBe('Tab bar 362px off the bottom')
    expect(problemIn(sample({ bars: { rest: [400, 460] } }), 852)).toBe('Rest bar 392px off the bottom')
  })
  it('notices a screen left short or shifted after the keyboard', () => {
    expect(problemIn(sample({ inner: 808 }), 852)).toBe('Screen 44px short')
    expect(problemIn(sample({ vv: [852, 59, 59, 1] }), 852)).toBe('Screen shifted by 59px')
  })
  it('reports the recorded iOS state: no visible height, bars riding along with the page', () => {
    const stuck = sample({ inner: 874, vv: [0, 251, 251, 1], scrollY: 251, fixed: [-251, 623], bars: { tabbar: [533, 623] } })
    expect(problemIn(stuck, 874)).toBe('Tab bar 251px off the bottom')
    expect(problemIn({ ...stuck, contained: true, vv: [0, 0, 0, 1], fixed: [0, 874], bars: { tabbar: [784, 874] } }, 874)).toBe('iOS reported no screen height')
  })
  it('ignores the keyboard and pinch zoom, which move bars on purpose', () => {
    expect(problemIn(sample({ focus: 'textarea', bars: { rest: [8, 68] } }), 852)).toBeUndefined()
    expect(problemIn(sample({ vv: [400, 100, 100, 2] }), 852)).toBeUndefined()
  })
})
