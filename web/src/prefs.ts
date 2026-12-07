import { useSyncExternalStore } from 'react'
import { currentUser, updateProfile } from './api'
import type { MassUnit } from './domain/types'

interface Prefs {
  unit: MassUnit
  defaultRest: number
  /** `setId` is the set whose completion started this rest, so unchecking it can cancel it. */
  rest?: { endsAt: number; duration: number; setId?: string }
}

const KEY = 'setbook.prefs'
const listeners = new Set<() => void>()
let prefs: Prefs = load()

function load(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>
    return { unit: currentUser()?.massUnit ?? saved.unit ?? 'lb', defaultRest: saved.defaultRest ?? 90, rest: saved.rest }
  } catch {
    return { unit: 'lb', defaultRest: 90 }
  }
}

export function setPrefs(patch: Partial<Prefs>) {
  prefs = { ...prefs, ...patch }
  localStorage.setItem(KEY, JSON.stringify(prefs))
  listeners.forEach((l) => l())
  if (patch.unit) void updateProfile({ massUnit: patch.unit }).catch(() => undefined)
}

/** The current preferences, for code outside React. */
export function currentPrefs(): Prefs {
  return prefs
}

export function reloadPrefs() {
  prefs = load()
  listeners.forEach((l) => l())
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => prefs,
  )
}

/** Stored as an end timestamp so the countdown stays right across reloads. */
export function startRest(seconds: number, setId?: string) {
  setPrefs({ rest: { endsAt: Date.now() + seconds * 1000, duration: seconds, setId } })
}
/** Adds or removes time. Once the rest is over, adding starts a fresh countdown from now. */
export function adjustRest(seconds: number, now = Date.now()) {
  const rest = prefs.rest
  if (!rest) return
  if (rest.endsAt <= now) {
    if (seconds > 0) setPrefs({ rest: { endsAt: now + seconds * 1000, duration: seconds, setId: rest.setId } })
    return
  }
  setPrefs({ rest: { ...rest, endsAt: rest.endsAt + seconds * 1000, duration: Math.max(1, rest.duration + seconds) } })
}
export function clearRest() {
  setPrefs({ rest: undefined })
}
