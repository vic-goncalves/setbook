import { describe, expect, it, vi } from 'vitest'

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
})
vi.mock('./api', () => ({ currentUser: () => null, updateProfile: async () => undefined }))

const { adjustRest, currentPrefs, setPrefs } = await import('./prefs')

describe('rest timer', () => {
  it('adds and removes time while resting', () => {
    setPrefs({ rest: { endsAt: 100_000, duration: 90 } })
    adjustRest(15, 50_000)
    expect(currentPrefs().rest).toMatchObject({ endsAt: 115_000, duration: 105 })
    adjustRest(-15, 50_000)
    expect(currentPrefs().rest).toMatchObject({ endsAt: 100_000, duration: 90 })
  })

  it('starts a fresh 15 seconds when +15 is tapped long after the rest ended', () => {
    setPrefs({ rest: { endsAt: 100_000, duration: 90, setId: 'A' } })
    adjustRest(15, 160_000)
    expect(currentPrefs().rest).toEqual({ endsAt: 175_000, duration: 15, setId: 'A' })
  })

  it('ignores -15 once the rest is over', () => {
    setPrefs({ rest: { endsAt: 100_000, duration: 90 } })
    adjustRest(-15, 160_000)
    expect(currentPrefs().rest).toMatchObject({ endsAt: 100_000, duration: 90 })
  })
})
