import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { tap } from '../device'
import { pageScroller } from '../viewport'

/**
 * Press and hold an item's head to reorder the list, like Notion's sidebar: the whole list
 * collapses to its heads (so everything fits on screen), the held item lifts under the finger,
 * the others slide out of its way, and on release the list opens back up in the new order.
 *
 * Collapsing hides what follows each head (`.reorder-head ~ *`) rather than unmounting it:
 * iOS stops sending a touch's moves once the element it started on leaves the page.
 */

const HOLD_MS = 420
const SLOP = 8 // px a finger may wander before the hold counts as a scroll instead

export interface HoldProps {
  /** Spread on a grip (⋮⋮) in the head: pressing it starts the drag at once, no hold. */
  grip: { onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void; onContextMenu: (e: { preventDefault: () => void }) => void }
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: () => void
  onPointerCancel: () => void
  onContextMenu: (e: { preventDefault: () => void }) => void
}

interface Drag {
  from: number
  to: number
  startY: number
  y: number
  /** Measured once the list has collapsed. */
  tops?: number[]
  heights?: number[]
  gap?: number
}

export function Reorderable<T>({ items, keyOf, onReorder, arranging = false, onDone, children }: {
  items: T[]
  keyOf: (item: T) => string
  onReorder: (from: number, to: number) => void
  /** Stay collapsed for several moves (from a "Reorder" menu item) until Done. */
  arranging?: boolean
  onDone?: () => void
  /** Render an item; spread `hold` on its head (the part marked `className="reorder-head"`). */
  children: (item: T, index: number, hold: HoldProps) => ReactNode
}) {
  const [drag, setDrag] = useState<Drag>()
  const refs = useRef<(HTMLDivElement | null)[]>([])
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | undefined>(undefined)
  const dragRef = useRef<Drag | undefined>(undefined)
  dragRef.current = drag

  const cancelHold = () => {
    if (pending.current) clearTimeout(pending.current.timer)
    pending.current = undefined
  }

  const start = (index: number, y: number) => {
    cancelHold()
    tap()
    setDrag({ from: index, to: index, startY: y, y })
  }

  const holdProps = (index: number): HoldProps => ({
    grip: {
      onPointerDown: (e) => {
        if (items.length < 2 || (e.pointerType === 'mouse' && e.button !== 0)) return
        e.stopPropagation()
        start(index, e.clientY)
      },
      onContextMenu: (e) => e.preventDefault(),
    },
    onPointerDown: (e) => {
      if (items.length < 2 || (e.pointerType === 'mouse' && e.button !== 0)) return
      if ((e.target as HTMLElement).closest('button, select, input, textarea, a')) return
      if (arranging) return start(index, e.clientY) // already collapsed: no need to hold
      cancelHold()
      const { clientX: x, clientY: y } = e
      pending.current = {
        x,
        y,
        timer: setTimeout(() => start(index, y), HOLD_MS),
      }
    },
    onPointerMove: (e) => {
      const p = pending.current
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP) cancelHold()
    },
    onPointerUp: cancelHold,
    onPointerCancel: cancelHold,
    onContextMenu: (e) => e.preventDefault(), // no long-press menu on the head
  })

  // Once collapsed, measure where each head sits.
  useLayoutEffect(() => {
    if (!drag || drag.tops) return
    const rects = refs.current.slice(0, items.length).map((el) => el?.getBoundingClientRect())
    if (rects.some((r) => !r)) return
    const tops = rects.map((r) => r!.top)
    const heights = rects.map((r) => r!.height)
    const gap = items.length > 1 ? Math.max(0, tops[1]! - (tops[0]! + heights[0]!)) : 0
    // Collapsing moved the held head; scroll so it sits back under the finger. Where the page
    // can't scroll that far, it still moves with the finger from wherever it is, never jumps.
    const center = tops[drag.from]! + heights[drag.from]! / 2
    const page = pageScroller()
    const before = page.scrollTop
    page.scrollBy(0, center - drag.startY)
    const scrolled = page.scrollTop - before
    setDrag({ ...drag, tops: tops.map((t) => t - scrolled), heights, gap })
  }, [drag, items.length])

  // While dragging: follow the finger, keep the page from scrolling, drop on release.
  useEffect(() => {
    if (!drag) return
    const move = (e: PointerEvent) => {
      const d = dragRef.current
      if (!d?.tops || !d.heights) return
      const offset = e.clientY - d.startY
      const center = d.tops[d.from]! + d.heights[d.from]! / 2 + offset
      let to = d.from
      for (let i = d.from + 1; i < d.tops.length; i++) if (center > d.tops[i]! + d.heights[i]! / 2) to = i
      for (let i = d.from - 1; i >= 0; i--) if (center < d.tops[i]! + d.heights[i]! / 2) to = i
      if (to !== d.to) tap()
      setDrag({ ...d, y: e.clientY, to })
    }
    const drop = () => {
      const d = dragRef.current
      setDrag(undefined)
      if (d && d.to !== d.from) onReorder(d.from, d.to)
      requestAnimationFrame(() => {
        // iOS can keep painting a layer that just lost its transform and shadow: give every row
        // its own layer for one frame, then drop it, so each one repaints clean.
        const rows = refs.current.filter((el): el is HTMLDivElement => !!el)
        rows.forEach((el) => { el.style.transform = 'translateZ(0)' })
        requestAnimationFrame(() => {
          rows.forEach((el) => { el.style.transform = '' })
          if (d) refs.current[d.to]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        })
      })
    }
    const noScroll = (e: TouchEvent) => e.preventDefault()
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', drop)
    window.addEventListener('pointercancel', drop)
    window.addEventListener('touchmove', noScroll, { passive: false })
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', drop)
      window.removeEventListener('pointercancel', drop)
      window.removeEventListener('touchmove', noScroll)
    }
  }, [drag !== undefined])

  const shiftOf = (i: number): number => {
    if (!drag?.tops || !drag.heights) return 0
    if (i === drag.from) return drag.y - drag.startY
    const step = drag.heights[drag.from]! + (drag.gap ?? 0)
    if (drag.to > drag.from && i > drag.from && i <= drag.to) return -step
    if (drag.to < drag.from && i >= drag.to && i < drag.from) return step
    return 0
  }

  return (
    <div className={`reorder${drag || arranging ? ' reordering' : ''}${arranging ? ' arranging' : ''}`}>
      {arranging && (
        <div className="reorder-bar">
          <span>Drag to reorder</span>
          <button className="pill" onClick={onDone}>Done</button>
        </div>
      )}
      {items.map((item, i) => (
        <div
          key={keyOf(item)}
          ref={(el) => { refs.current[i] = el }}
          className={`reorder-item${drag?.from === i ? ' lifted' : ''}`}
          style={drag ? { transform: `translateY(${shiftOf(i)}px)` } : undefined}
        >
          {children(item, i, holdProps(i))}
        </div>
      ))}
    </div>
  )
}

/** Moves one item of a list to a new position. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item!)
  return next
}
