import { useSyncExternalStore } from 'react'
import { api, currentUser } from './api'
import { isStandalone } from './device'
import { persist } from './persist'
import { isContained, pageScroller } from './viewport'

/**
 * Layout recorder: a flight recorder for bars that end up in the wrong place (the tab bar or
 * rest bar stuck mid-screen on iOS). While on, it keeps the most recent layout numbers
 * in memory. Flagging a problem, or the recorder noticing one, saves that history to the account.
 *
 * iOS can report a correct position for a bar it has painted somewhere else, so numbers alone
 * aren't enough. A flag therefore also asks for a tap on the misplaced bar: where the finger
 * landed against where the page thinks the bar is shows the gap.
 *
 * Only layout is recorded: never what's typed, logged or shown.
 */

const ON_KEY = 'setbook.recorder'
const MAX_SAMPLES = 500
const MAX_LOCAL = 20
const AUTO_GAP = 5 * 60_000
const MAX_AUTO = 3 // per launch, so a false alarm can't flood the account
/** Recordings share the chats storage; this prefix tells them apart. */
export const TITLE_PREFIX = '[layout] '

const BARS = { tabbar: '.tabbar', rest: '.rest', appBar: '.app-bar', composer: '.coach-composer', sheet: '.sheet', toast: '.toast' }

const LABELS: Record<string, string> = { tabbar: 'Tab bar', rest: 'Rest bar', appBar: 'Top bar', composer: 'Message box', sheet: 'Sheet', toast: 'Message' }

export type Box = [top: number, bottom: number]

export interface Sample {
  /** Milliseconds since the recorder started. */
  t: number
  why: string
  route: string
  inner: number
  client: number
  /** visualViewport: height, offsetTop, pageTop, scale. */
  vv: [number, number, number, number] | null
  /** Of whatever scrolls the screen: the page, or #root when `contained` (see viewport.ts). */
  scrollY: number
  scrollH: number
  contained: boolean
  /** Where a plain `position: fixed; inset: 0` box and 100dvh/svh/lvh come out. */
  fixed: Box
  units: [dvh: number, svh: number, lvh: number]
  safe: [top: string, bottom: string]
  focus: string | null
  bars: Partial<Record<keyof typeof BARS, Box>>
}

export interface Touch { t: number; bar: string | null; clientY: number; pageY: number; screenY: number; hit: string }

export interface Recording {
  version: 1
  id: string
  at: string
  trigger: 'flagged' | 'auto'
  problem: string
  build: string
  device: { userAgent: string; standalone: boolean; screen: [number, number]; dpr: number }
  /** The tap on the misplaced bar, and the layout at that instant. */
  pointed: (Touch & { sample: Sample }) | null
  flaggedAt: number
  samples: Sample[]
  touches: Touch[]
}

interface Local { recording: Recording; uploaded: boolean }
export interface Entry { id: string; title: string; at: string; uploaded: boolean }
interface State { on: boolean; pointing: boolean; entries: Entry[] }

let state: State = { on: readOn(), pointing: false, entries: [] }
const listeners = new Set<() => void>()
let announce: (message: string) => void = () => undefined

function set(patch: Partial<State>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

function readOn() {
  try {
    return localStorage.getItem(ON_KEY) === 'on'
  } catch {
    return false
  }
}

export function useRecorder() {
  return useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => state)
}

// MARK: Sampling

let samples: Sample[] = []
let touches: Touch[] = []
let probe: HTMLElement | undefined
let startedAt = 0
let tallest = 0
let lastAuto = -Infinity
let autoSaves = 0
let reportedNoHeight = false
let width = 0
let suspectSince: { problem: string; at: number } | undefined
let stopSampling: (() => void) | undefined

const now = () => Math.round(performance.now() - startedAt)
const round = (n: number) => Math.round(n * 10) / 10
const box = (el: Element): Box => {
  const r = el.getBoundingClientRect()
  return [round(r.top), round(r.bottom)]
}

function makeProbe() {
  const el = document.createElement('div')
  el.setAttribute('aria-hidden', 'true')
  el.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;z-index:-1;overflow:hidden'
  for (const unit of ['dvh', 'svh', 'lvh']) {
    const child = document.createElement('div')
    child.style.cssText = `position:absolute;top:0;width:1px;height:100${unit}`
    el.appendChild(child)
  }
  document.body.appendChild(el)
  return el
}

/** The kind of field in focus, never its contents. */
function focused(): string | null {
  const el = document.activeElement
  if (el instanceof HTMLInputElement) return `input:${el.type}:${el.inputMode}`
  return el instanceof HTMLTextAreaElement ? 'textarea' : null
}

/** Drops ids, so a route says which screen it was and nothing else. */
const screenName = () => location.hash.replace(/^#\/?/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, 'ID') || 'train'

function measure(why: string): Sample {
  const root = document.documentElement
  const page = pageScroller()
  const css = getComputedStyle(root)
  const vv = window.visualViewport
  const bars: Sample['bars'] = {}
  for (const [name, selector] of Object.entries(BARS) as [keyof typeof BARS, string][]) {
    const el = document.querySelector(selector)
    if (el && el.getClientRects().length) bars[name] = box(el)
  }
  const units = [...probe!.children].map((c) => round(c.getBoundingClientRect().height)) as Sample['units']
  return {
    t: now(), why, route: screenName(), inner: window.innerHeight, client: root.clientHeight,
    vv: vv ? [round(vv.height), round(vv.offsetTop), round(vv.pageTop), round(vv.scale)] : null,
    scrollY: round(page.scrollTop), scrollH: page.scrollHeight, contained: isContained(), fixed: box(probe!), units,
    safe: [css.getPropertyValue('--safe-top').trim(), css.getPropertyValue('--safe-bottom').trim()],
    focus: focused(), bars,
  }
}

const shape = (s: Sample) => JSON.stringify({ ...s, t: 0, why: '' })

function sample(why: string): Sample {
  const next = measure(why)
  const last = samples.at(-1)
  // Follow-ups and heartbeats only matter when something moved.
  if (!(why === 'tick' || why.includes('+')) || !last || shape(last) !== shape(next)) {
    samples.push(next)
    if (samples.length > MAX_SAMPLES) samples = samples.slice(-MAX_SAMPLES)
  }
  watch(next)
  return next
}

/** Already worked around by viewport.ts, but worth one recording: what set it off is unknown. */
export const NO_HEIGHT = 'iOS reported no screen height'

/** What looks wrong in the numbers, if anything. Exported for tests. */
export function problemIn(s: Sample, fullHeight: number): string | undefined {
  if (s.focus || (s.vv && s.vv[3] !== 1)) return undefined // keyboard up or zoomed: bars move on purpose
  const { tabbar, rest } = s.bars
  if (tabbar && Math.abs(tabbar[1] - s.inner) > 2) return `Tab bar ${Math.round(s.inner - tabbar[1])}px off the bottom`
  if (rest && (s.inner - rest[1] > 80 || rest[1] > s.inner + 2)) return `Rest bar ${Math.round(s.inner - rest[1])}px off the bottom`
  if (s.vv && s.vv[0] < 1) return NO_HEIGHT
  if (s.vv && s.vv[1] > 2) return `Screen shifted by ${Math.round(s.vv[1])}px`
  if (fullHeight - s.inner > 2) return `Screen ${Math.round(fullHeight - s.inner)}px short`
  return undefined
}

/** Saves by itself once something has stayed wrong for a second, at most every five minutes. */
function watch(s: Sample) {
  // Only an installed app has a fixed height; Safari's own toolbars come and go in a tab.
  if (window.innerWidth !== width) {
    width = window.innerWidth // rotated: a different full height
    tallest = 0
  }
  if (!s.focus) tallest = Math.max(tallest, s.inner)
  const problem = problemIn(s, isStandalone ? tallest : s.inner)
  if (!problem || (problem === NO_HEIGHT && reportedNoHeight)) return void (suspectSince = undefined)
  suspectSince ??= { problem, at: s.t }
  if (s.t - suspectSince.at < 1000 || state.pointing || s.t - lastAuto < AUTO_GAP || autoSaves >= MAX_AUTO) return
  lastAuto = s.t
  autoSaves++
  if (problem === NO_HEIGHT) reportedNoHeight = true
  save('auto', problem, s.t, null)
}

function touchOf(e: PointerEvent): Touch {
  const target = e.target instanceof Element ? e.target : null
  const bar = (Object.entries(BARS).find(([, selector]) => target?.closest(selector)) ?? [null])[0]
  const hit = target ? `${target.tagName.toLowerCase()}${typeof target.className === 'string' && target.className ? `.${target.className.trim().split(/\s+/).join('.')}` : ''}` : ''
  return { t: now(), bar, clientY: round(e.clientY), pageY: round(e.pageY), screenY: round(e.screenY), hit }
}

function begin() {
  if (stopSampling) return
  startedAt = performance.now()
  samples = []
  touches = []
  tallest = 0
  lastAuto = -Infinity
  suspectSince = undefined
  probe = makeProbe()

  let frame = 0
  let settle: ReturnType<typeof setTimeout>[] = []
  let lastScroll = 0
  // Measure at the event, then again as things settle: these bugs show up just afterwards.
  const on = (why: string) => () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => sample(why))
    settle.forEach(clearTimeout)
    settle = [150, 400, 900].map((ms) => setTimeout(() => sample(`${why}+${ms}`), ms))
  }
  const scroll = on('scroll')
  const onScroll = () => {
    if (performance.now() - lastScroll < 100) return
    lastScroll = performance.now()
    scroll()
  }
  const onPointer = (e: PointerEvent) => {
    touches.push(touchOf(e))
    if (touches.length > 60) touches.shift()
  }
  const vv = window.visualViewport
  const events: [EventTarget | null, string, EventListener][] = [
    [window, 'scroll', onScroll], [window, 'resize', on('resize')], [window, 'orientationchange', on('rotate')],
    [window, 'hashchange', on('route')], [window, 'pageshow', on('pageshow')],
    [vv, 'resize', on('vv-resize')], [vv, 'scroll', on('vv-scroll')],
    [document, 'focusin', on('focusin')], [document, 'focusout', on('focusout')], [document, 'visibilitychange', on('visibility')],
    [document, 'pointerdown', onPointer as EventListener],
  ]
  for (const [target, name, listener] of events) target?.addEventListener(name, listener, { passive: true, capture: true })
  const heartbeat = setInterval(() => document.visibilityState === 'visible' && sample('tick'), 500)
  sample('start')

  stopSampling = () => {
    for (const [target, name, listener] of events) target?.removeEventListener(name, listener, { capture: true })
    clearInterval(heartbeat)
    cancelAnimationFrame(frame)
    settle.forEach(clearTimeout)
    probe?.remove()
    stopSampling = undefined
  }
}

// MARK: Controls

export function setRecording(on: boolean) {
  try {
    localStorage.setItem(ON_KEY, on ? 'on' : 'off')
  } catch {
    // Still works until the app is closed.
  }
  if (on) begin()
  else {
    cancelPointing?.()
    stopSampling?.()
  }
  set({ on })
}

/** Resumes after a relaunch and sends anything that couldn't be sent before. */
export function startRecorder(toast: (message: string) => void) {
  announce = toast
  set({ entries: [] })
  if (state.on) begin()
  void refreshEntries()
  const online = () => void refreshEntries()
  window.addEventListener('online', online)
  return () => {
    window.removeEventListener('online', online)
    cancelPointing?.()
    stopSampling?.()
  }
}

let cancelPointing: (() => void) | undefined

/** The flag button: measure right now, then take the next tap as "this bar is misplaced". */
export function flag() {
  if (state.pointing || !stopSampling) return
  const flagged = sample('flag')
  set({ pointing: true })
  let pointed: Recording['pointed'] = null

  const swallow = (e: Event) => {
    e.preventDefault()
    e.stopPropagation()
  }
  const onDown = (e: PointerEvent) => {
    swallow(e)
    pointed ??= { ...touchOf(e), sample: sample('pointed') }
  }
  const onClick = (e: Event) => {
    if (!pointed) return // the tail of the tap on the flag button itself
    swallow(e)
    finish()
  }
  const cleanup = () => {
    clearTimeout(timeout)
    window.removeEventListener('pointerdown', onDown, true)
    window.removeEventListener('click', onClick, true)
    cancelPointing = undefined
    set({ pointing: false })
  }
  const finish = () => {
    cleanup()
    save('flagged', `${(pointed?.bar && LABELS[pointed.bar]) || 'Layout'} flagged`, flagged.t, pointed)
  }
  const timeout = setTimeout(finish, 8000)
  cancelPointing = cleanup
  window.addEventListener('pointerdown', onDown, true)
  window.addEventListener('click', onClick, true)
}

// MARK: Saving

const localKey = () => `recordings.${currentUser()?.id ?? ''}`
// One change at a time, so two quick saves can't overwrite each other.
let queue: Promise<unknown> = Promise.resolve()
function editLocal(change: (list: Local[]) => Local[]): Promise<Local[]> {
  const key = localKey()
  const next = queue.then(async () => {
    const list = change((await persist.get<Local[]>(key)) ?? [])
    await persist.set(key, list)
    return list
  })
  queue = next.catch(() => undefined)
  return next
}

const titleOf = (r: Recording) => `${TITLE_PREFIX}${r.problem} on ${r.samples.at(-1)?.route ?? 'unknown'}`.slice(0, 200)

function save(trigger: Recording['trigger'], problem: string, flaggedAt: number, pointed: Recording['pointed']) {
  const recording: Recording = {
    version: 1, id: crypto.randomUUID().toUpperCase(), at: new Date().toISOString(), trigger, problem, build: __BUILD__,
    device: { userAgent: navigator.userAgent, standalone: isStandalone, screen: [screen.width, screen.height], dpr: devicePixelRatio },
    pointed, flaggedAt, samples: [...samples], touches: [...touches],
  }
  void editLocal((list) => [{ recording, uploaded: false }, ...list].slice(0, MAX_LOCAL)).then(async () => {
    await refreshEntries()
    const sent = state.entries.find((e) => e.id === recording.id)?.uploaded
    announce(sent ? 'Layout recording saved to your account' : 'Layout recording saved on this device')
  })
}

async function upload(r: Recording) {
  await api('PUT', `/v1/chats/${r.id}`, { title: titleOf(r), messages: [{ role: 'user', content: [r] }], decisions: {} })
}

let refreshing: Promise<void> | undefined
let again = false

/** Uploads what's waiting, then lists this device's recordings together with the account's. */
export function refreshEntries(): Promise<void> {
  if (refreshing) {
    again = true
    return refreshing
  }
  refreshing = (async () => {
    do {
      again = false
      await refreshOnce()
    } while (again)
  })().finally(() => (refreshing = undefined))
  return refreshing
}

async function refreshOnce() {
  const user = currentUser()?.id
  if (!user) return
  const sent = new Set<string>()
  for (const { recording, uploaded } of await editLocal((l) => l)) {
    if (uploaded) continue
    try {
      await upload(recording)
      sent.add(recording.id)
    } catch {
      break // offline: stays on this device until next time
    }
  }
  const local = await editLocal((list) => list.map((l) => (sent.has(l.recording.id) ? { ...l, uploaded: true } : l)))
  const entries = new Map<string, Entry>(
    local.map(({ recording: r, uploaded }) => [r.id, { id: r.id, title: titleOf(r).slice(TITLE_PREFIX.length), at: r.at, uploaded }]),
  )
  try {
    const { chats } = await api<{ chats: { id: string; title: string; createdAt: string }[] }>('GET', '/v1/chats')
    for (const c of chats) {
      if (c.title.startsWith(TITLE_PREFIX) && !entries.has(c.id)) entries.set(c.id, { id: c.id, title: c.title.slice(TITLE_PREFIX.length), at: c.createdAt, uploaded: true })
    }
  } catch {
    // Offline: this device's own are still listed.
  }
  if (currentUser()?.id === user) set({ entries: [...entries.values()].sort((a, b) => b.at.localeCompare(a.at)) })
}

export async function removeRecording(entry: Entry) {
  if (entry.uploaded) await api('DELETE', `/v1/chats/${entry.id}`)
  await editLocal((list) => list.filter((l) => l.recording.id !== entry.id))
  set({ entries: state.entries.filter((e) => e.id !== entry.id) })
}

/** Opens the share sheet with the recording as a file; downloads it where sharing isn't available. */
export async function shareRecording(entry: Entry) {
  const local = (await editLocal((l) => l)).find((l) => l.recording.id === entry.id)?.recording
  const recording = local ?? (await api<{ messages: { content: Recording[] }[] }>('GET', `/v1/chats/${entry.id}`)).messages[0]?.content[0]
  if (!recording) throw new Error('That recording is empty.')
  // .txt because iOS and Android share text files everywhere, and some apps refuse .json.
  const file = new File([JSON.stringify(recording)], `setbook-layout-${entry.at.slice(0, 19).replaceAll(':', '-')}.txt`, { type: 'text/plain' })
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch((e: Error) => {
      if (e.name !== 'AbortError') throw e
    })
    return
  }
  const url = URL.createObjectURL(file)
  Object.assign(document.createElement('a'), { href: url, download: file.name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
