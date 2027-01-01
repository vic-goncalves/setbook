/**
 * iOS can get an installed web app into a state where it reports a visible screen height of 0
 * (`visualViewport.height`, seen on iOS 27 in a layout recording). WebKit keeps `position: fixed`
 * elements in a box that only moves when the visible area reaches its edge, and an area with no
 * height can travel a whole screen before that happens. So the tab bar and rest bar scroll away
 * with the page. Nothing a page can call brings the height back.
 *
 * What does work is not scrolling the page. In that state `contained` is set on <html> and the
 * app scrolls inside #root instead (see styles.css): the page stays at 0, and so do the bars. It
 * lasts until the app is next launched, so it never flips back and forth.
 */

const CONTAINED = 'contained'

export const isContained = () => document.documentElement.classList.contains(CONTAINED)

/** Whatever scrolls the screen right now. Use this rather than window.scrollTo and friends. */
export function pageScroller(): Element {
  return (isContained() && document.getElementById('root')) || document.scrollingElement || document.documentElement
}

export function hasNoVisibleHeight(): boolean {
  const vv = window.visualViewport
  return !!vv && vv.height < 1 && window.innerHeight > 0 && document.visibilityState === 'visible'
}

function contain() {
  const y = window.scrollY
  document.documentElement.classList.add(CONTAINED)
  window.scrollTo(0, 0)
  pageScroller().scrollTop = y // same place on screen
}

export function keepBarsInPlace() {
  let timer: ReturnType<typeof setInterval> | undefined
  const check = () => {
    if (!hasNoVisibleHeight()) return
    stop()
    contain()
  }
  const targets: [EventTarget | null, string][] = [
    [window, 'scroll'], [window, 'resize'], [window, 'pageshow'], [window, 'hashchange'],
    [window.visualViewport, 'resize'], [window.visualViewport, 'scroll'],
    [document, 'focusin'], [document, 'focusout'], [document, 'visibilitychange'],
  ]
  const stop = () => {
    clearInterval(timer)
    for (const [target, name] of targets) target?.removeEventListener(name, check)
  }
  for (const [target, name] of targets) target?.addEventListener(name, check, { passive: true })
  // It can also happen without any event. Catching it before the next scroll means nothing is seen.
  timer = setInterval(check, 1000)
  check()
}
