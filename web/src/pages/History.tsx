import { useMemo, useRef, useState } from 'react'
import { localDay, workoutHighlights } from '../domain/metrics'
import { weekStreak, workingSetCount } from '../domain/workout'
import { fromKilograms, localTimeZone, type MassUnit, type WorkoutSession } from '../domain/types'
import { tap } from '../device'
import { usePrefs } from '../prefs'
import { useStore } from '../store'
import { Chevron, EmptyState, PageHeader } from '../ui/components'
import { Icon } from '../ui/icons'

/** "12.4k" style for big totals; the unit comes from the caller. */
export function compact(n: number): string {
  if (n >= 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(n)
}

export function minutes(s: WorkoutSession): string | undefined {
  if (!s.finishedAt) return undefined
  const m = Math.round((Date.parse(s.finishedAt) - Date.parse(s.startedAt)) / 60000)
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`
}

const DAY_MS = 86_400_000
const noon = (d: string) => new Date(`${d}T12:00:00Z`)
const addDays = (d: string, n: number) => new Date(noon(d).getTime() + n * DAY_MS).toISOString().slice(0, 10)
const mondayOf = (d: string) => addDays(d, -((noon(d).getUTCDay() + 6) % 7))
/** The day a workout happened where it happened. */
const dayOf = (s: WorkoutSession) => localDay(s.startedAt, s.timeZoneIdentifier)

export function History() {
  const data = useStore()
  const { unit } = usePrefs()
  const completed = useMemo(() => data.sessions.filter((s) => s.state === 'completed'), [data.sessions])
  const today = localDay(new Date().toISOString(), localTimeZone())
  // The calendar shows the week (collapsed) or month (expanded) around this day.
  const [anchor, setAnchor] = useState(today)
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState<string>()
  const month = anchor.slice(0, 7) // "YYYY-MM": the list and totals follow it

  // Records and volume per workout, computed once per data change.
  const summary = useMemo(() => {
    const map = new Map<string, { records: number; volumeKg: number }>()
    for (const s of completed) {
      const h = workoutHighlights(s, completed)
      map.set(s.id, { records: h.filter((x) => x.record).length, volumeKg: h.reduce((n, x) => n + x.volumeKg, 0) })
    }
    return map
  }, [completed])

  const byDay = useMemo(() => {
    const map = new Map<string, WorkoutSession[]>()
    for (const s of completed) map.set(dayOf(s), [...(map.get(dayOf(s)) ?? []), s])
    return map
  }, [completed])
  const streak = weekStreak(new Set(byDay.keys()), today)

  const inMonth = completed.filter((s) => dayOf(s).startsWith(month))
  const totalMinutes = inMonth.reduce((n, s) => n + (s.finishedAt ? (Date.parse(s.finishedAt) - Date.parse(s.startedAt)) / 60000 : 0), 0)
  const firstMonth = completed.length ? dayOf(completed.at(-1)!).slice(0, 7) : today.slice(0, 7)

  const firstDay = completed.length ? dayOf(completed.at(-1)!) : today
  // Every month with workouts, newest first.
  const months = useMemo(() => {
    const map = new Map<string, WorkoutSession[]>()
    for (const s of completed) {
      const key = dayOf(s).slice(0, 7)
      map.set(key, [...(map.get(key) ?? []), s])
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]))
  }, [completed])

  const go = (by: number) => {
    let next: string
    if (expanded) {
      const [y, m] = month.split('-').map(Number) as [number, number]
      next = new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 10)
    } else next = addDays(anchor, 7 * by)
    if (by > 0 && (expanded ? next.slice(0, 7) > today.slice(0, 7) : mondayOf(next) > today)) return
    if (by < 0 && (expanded ? next.slice(0, 7) < firstMonth : addDays(mondayOf(next), 6) < firstDay)) return
    tap()
    setAnchor(next)
    setSelected(undefined)
  }

  if (completed.length === 0) {
    return (
      <>
        <PageHeader account title="History" />
        <div className="card section"><EmptyState title="No workouts yet" message="Finished workouts show up here on a calendar, with every set you logged." /></div>
      </>
    )
  }

  const monthLabel = noon(`${month}-15`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return (
    <>
      <PageHeader account title="History" />

      <HistoryCalendar
        anchor={anchor}
        expanded={expanded}
        label={monthLabel}
        summary={inMonth.length ? [`${inMonth.length} workout${inMonth.length === 1 ? '' : 's'}`, `${inMonth.reduce((n, s) => n + workingSetCount(s), 0)} sets`, formatTime(totalMinutes)].join(' · ') : month === today.slice(0, 7) ? 'No workouts yet this month' : 'No workouts this month'}
        streak={streak}
        today={today}
        selected={selected}
        trained={byDay}
        canPrev={expanded ? month > firstMonth : mondayOf(anchor) > firstDay}
        canNext={expanded ? month < today.slice(0, 7) : addDays(mondayOf(anchor), 7) <= today}
        onMove={go}
        onToggle={() => { tap(); setExpanded(!expanded); if (selected) setAnchor(selected) }}
        onSelect={(d) => {
          tap()
          setSelected(d === selected ? undefined : d)
        }}
      />

      {selected ? (
        <section className="section">
          <div className="hist-month">
            <h2>{noon(selected).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' })}</h2>
            <button className="hist-clear" onClick={() => setSelected(undefined)}>Show all</button>
          </div>
          {(byDay.get(selected) ?? []).length === 0
            ? <div className="hist-none">{selected > today ? 'Nothing yet.' : 'Rest day.'}</div>
            : <div className="hist-list">{byDay.get(selected)!.map((s) => <WorkoutRow key={s.id} session={s} info={summary.get(s.id)} unit={unit} />)}</div>}
        </section>
      ) : (
        months.map(([key, sessions]) => (
          <section key={key} id={`month-${key}`} className="hist-group">
            <div className="hist-group-head">
              <h2>{monthName(key)}</h2>
              <span className="num">{sessions.length} workout{sessions.length === 1 ? '' : 's'} · {sessions.reduce((n, s) => n + workingSetCount(s), 0)} sets</span>
            </div>
            <div className="hist-list">{sessions.map((s) => <WorkoutRow key={s.id} session={s} info={summary.get(s.id)} unit={unit} />)}</div>
          </section>
        ))
      )}
    </>
  )
}

/** "November", or "November 2025" outside this year. */
function monthName(key: string): string {
  const d = noon(`${key}-15`)
  return d.toLocaleDateString(undefined, { month: 'long', ...(key.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }), timeZone: 'UTC' })
}

function WorkoutRow({ session: s, info, unit }: { session: WorkoutSession; info?: { records: number; volumeKg: number }; unit: MassUnit }) {
  const date = new Date(s.startedAt)
  const opts = { timeZone: s.timeZoneIdentifier }
  const volume = info && info.volumeKg > 0 ? `${compact(fromKilograms(info.volumeKg, unit))} ${unit}` : undefined
  const sets = workingSetCount(s)
  return (
    <a className="hist-row" href={`#/history/${s.id}`}>
      <div className="hist-date">
        <span className="hist-dow">{date.toLocaleDateString(undefined, { weekday: 'short', ...opts })}</span>
        <span className="hist-dom num">{date.toLocaleDateString(undefined, { day: 'numeric', ...opts })}</span>
      </div>
      <div className="hist-main">
        <span className="hist-title">
          <span className="hist-name">{s.name}</span>
          {info && info.records > 0 && <span className="hist-pr">{info.records} PR{info.records === 1 ? '' : 's'}</span>}
        </span>
        <span className="hist-meta num">{[minutes(s), `${sets} set${sets === 1 ? '' : 's'}`, volume].filter(Boolean).join(' · ')}</span>
      </div>
      <Chevron />
    </a>
  )
}

function formatTime(minutes: number): string {
  if (minutes >= 600) return `${Math.round(minutes / 60)}h`
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${Math.round(minutes % 60)}m`
  return `${Math.round(minutes)}m`
}

/**
 * One compact card: the week (or, expanded, the whole month), Monday first, trained days
 * filled. Arrows or a sideways swipe move a week or a month; tap a day for its workouts.
 */
function HistoryCalendar({ anchor, expanded, label, summary, streak, today, selected, trained, canPrev, canNext, onMove, onToggle, onSelect }: {
  anchor: string; expanded: boolean; label: string; summary: string; streak: number; today: string; selected?: string; trained: Map<string, WorkoutSession[]>
  canPrev: boolean; canNext: boolean; onMove: (by: number) => void; onToggle: () => void; onSelect: (day: string) => void
}) {
  const month = anchor.slice(0, 7)
  let start: string
  let cells: number
  if (expanded) {
    const first = `${month}-01`
    const [y, m] = month.split('-').map(Number) as [number, number]
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
    start = mondayOf(first)
    cells = Math.ceil(((noon(first).getUTCDay() + 6) % 7 + daysInMonth) / 7) * 7
  } else {
    start = mondayOf(anchor)
    cells = 7
  }
  const swipe = useRef<{ x: number; y: number } | undefined>(undefined)

  return (
    <div
      className={`cal${expanded ? ' expanded' : ''}`}
      onPointerDown={(e) => { if (e.pointerType !== 'mouse') swipe.current = { x: e.clientX, y: e.clientY } }}
      onPointerUp={(e) => {
        const s = swipe.current
        swipe.current = undefined
        if (!s) return
        const dx = e.clientX - s.x
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - s.y) * 1.5) onMove(dx < 0 ? 1 : -1)
      }}
    >
      <div className="cal-head">
        <button className="cal-title" onClick={onToggle} aria-expanded={expanded}>
          <span className="cal-month">{label}<Icon name="down" size={16} stroke={2.6} />{streak > 1 && <span className="cal-streak">{streak}-wk streak</span>}</span>
          <span className="cal-summary num">{summary}</span>
        </button>
        <button className="cal-nav" onClick={() => onMove(-1)} disabled={!canPrev} aria-label={expanded ? 'Previous month' : 'Previous week'}><Icon name="back" size={17} stroke={2.4} /></button>
        <button className="cal-nav" onClick={() => onMove(1)} disabled={!canNext} aria-label={expanded ? 'Next month' : 'Next week'}><Icon name="chevron" size={17} stroke={2.4} /></button>
      </div>
      <div className="cal-grid" role="grid" aria-label={label}>
        {Array.from({ length: cells }, (_, i) => {
          const day = addDays(start, i)
          const hidden = expanded && !day.startsWith(month)
          const count = trained.get(day)?.length ?? 0
          const classes = ['cal-day', hidden ? 'out' : '', count ? 'on' : '', day === today ? 'today' : '', day === selected ? 'selected' : '', day > today ? 'later' : ''].filter(Boolean).join(' ')
          return (
            <div key={day} className="cal-cell">
              {i < 7 && <span className="cal-dow">{noon(day).toLocaleDateString('en-US', { weekday: 'narrow', timeZone: 'UTC' })}</span>}
              <button className={classes} disabled={hidden || day > today} onClick={() => onSelect(day)}
                aria-label={`${noon(day).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })}${count ? `, ${count} workout${count === 1 ? '' : 's'}` : ''}`}
                aria-pressed={day === selected}>
                <span className="num">{noon(day).getUTCDate()}</span>
                {count > 1 && <i className="cal-more" />}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
