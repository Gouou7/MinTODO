import { useEffect, useRef, useState, type RefObject } from 'react'
import { prefersReducedMotion } from './motion'

export type SwipeBackMode = 'list' | 'detail' | 'subdetail' | 'drawer' | 'settings'

type Options = {
  rootRef: RefObject<HTMLElement | null>
  getMode: () => SwipeBackMode | null
  getDepth: () => number
  isBlocked: () => boolean
  onTrackStart: () => void
  onSuppressClick: () => void
  onCommit: (mode: SwipeBackMode, expectedDepth: number) => void
}

type Sample = { x: number; t: number }
type Phase = 'idle' | 'pending' | 'rejected' | 'tracking' | 'settling'

const LOCK_DISTANCE = 10
const FLING_VELOCITY = 0.45 // px / ms
const FLING_MIN_DISTANCE = 24
const COMMIT_RATIO = 0.36
const CANCEL_VELOCITY = -0.25 // px / ms
const IOS_EDGE_INTERCEPT = 30
const EDGE_TAP_MAX_DURATION = 350
const EDGE_TAP_SELECTOR =
  'button, a[href], label, input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="button"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="tab"], [tabindex]'

function dispatchEdgeTap(target: Element | null) {
  const el = target?.closest<HTMLElement>(EDGE_TAP_SELECTOR)
  if (!el || !el.isConnected) return
  if ('disabled' in el && (el as HTMLButtonElement | HTMLInputElement).disabled) return
  if (el.getAttribute('aria-disabled') === 'true') return
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    el.isContentEditable
  ) {
    el.focus()
  }
  el.click()
}

function detectIOS(): boolean {
  if (typeof navigator === 'undefined') return false
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

function hasHorizontalScrollLeft(start: Element | null, boundary: HTMLElement): boolean {
  let el = start
  while (el && el !== boundary) {
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1 && el.scrollLeft > 0) {
      const overflowX = getComputedStyle(el).overflowX
      if (overflowX === 'auto' || overflowX === 'scroll') return true
    }
    el = el.parentElement
  }
  return false
}

function isFocusedTextControl(target: Element | null): boolean {
  const control = target?.closest<HTMLElement>('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
  if (!control) return false
  if (control.tagName === 'SELECT') return true
  if (control instanceof HTMLInputElement && control.type === 'range') return true
  if (document.activeElement === control) {
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
      return control.value.length > 0
    }
    return true
  }
  return false
}

function readTranslateX(el: HTMLElement): number {
  const transform = getComputedStyle(el).transform
  if (!transform || transform === 'none') return 0
  try {
    return new DOMMatrixReadOnly(transform).m41
  } catch {
    return 0
  }
}

function resolvePanels(root: HTMLElement, mode: SwipeBackMode): {
  front: HTMLElement | null
  back: HTMLElement | null
  width: number
} {
  if (mode === 'list') {
    const front = root.querySelector<HTMLElement>('.main')
    const back = root.querySelector<HTMLElement>('.sidebar-column')
    return { front, back, width: front?.getBoundingClientRect().width || window.innerWidth }
  }
  if (mode === 'detail') {
    const front = root.querySelector<HTMLElement>('.details-column')
    const back = root.querySelector<HTMLElement>('.main')
    return { front, back, width: front?.getBoundingClientRect().width || window.innerWidth }
  }
  if (mode === 'subdetail') {
    const front = root.querySelector<HTMLElement>('.details-column > .details-clip > .details')
    const back = root.querySelector<HTMLElement>('.details-underlay')
    return { front, back, width: front?.getBoundingClientRect().width || window.innerWidth }
  }
  if (mode === 'settings') {
    const front = root.querySelector<HTMLElement>('.settings-column')
    const page = root.dataset.page
    const back = page === 'detail'
      ? root.querySelector<HTMLElement>('.details-column')
      : page === 'list'
        ? root.querySelector<HTMLElement>('.main')
        : root.querySelector<HTMLElement>('.sidebar-column')
    return { front, back, width: front?.getBoundingClientRect().width || window.innerWidth }
  }
  // Tablet overlay drawer (680 < width <= 1160)
  const front = root.querySelector<HTMLElement>('.details-column')
  return { front, back: null, width: front?.getBoundingClientRect().width || 380 }
}

export function useSwipeBack(options: Options) {
  const latest = useRef(options)
  latest.current = options
  const [activeMode, setActiveMode] = useState<SwipeBackMode | null>(null)

  useEffect(() => {
    const root = latest.current.rootRef.current
    if (!root) return
    const isIOS = detectIOS()

    let phase: Phase = 'idle'
    let mode: SwipeBackMode | null = null
    let touchId: number | null = null
    let startX = 0
    let startY = 0
    let originX = 0
    let offset = 0
    let width = window.innerWidth
    let startDepth = 0
    let frontEl: HTMLElement | null = null
    let backEl: HTMLElement | null = null
    let samples: Sample[] = []
    let frame = 0
    let settleTimer = 0
    let cleanupTimer = 0
    let edgeTouchId: number | null = null
    let edgeStartX = 0
    let edgeStartY = 0
    let edgeStartTime = 0
    let edgeMoved = false
    let edgeBlockedAtStart = false
    let edgeTapTarget: Element | null = null

    function clearEdgeTap() {
      edgeTouchId = null
      edgeMoved = false
      edgeBlockedAtStart = false
      edgeTapTarget = null
    }

    function clearTimers() {
      cancelAnimationFrame(frame)
      frame = 0
      window.clearTimeout(settleTimer)
      settleTimer = 0
      window.clearTimeout(cleanupTimer)
      cleanupTimer = 0
    }

    function clearStyles() {
      if (frontEl) {
        frontEl.style.transition = ''
        frontEl.style.transform = ''
        frontEl.style.boxShadow = ''
      }
      if (backEl) {
        backEl.style.transition = ''
        backEl.style.transform = ''
      }
      delete root!.dataset.swipingBack
    }

    function reset() {
      clearTimers()
      clearStyles()
      clearEdgeTap()
      phase = 'idle'
      mode = null
      touchId = null
      frontEl = null
      backEl = null
      offset = 0
      samples = []
      setActiveMode(null)
    }

    function renderOffset() {
      frame = 0
      if (!frontEl || phase !== 'tracking') return
      const progress = width > 0 ? Math.min(1, Math.max(0, offset / width)) : 0
      frontEl.style.transform = `translate3d(${offset}px, 0, 0)`
      const shadowAlpha = (1 - progress) * 0.24
      frontEl.style.boxShadow = shadowAlpha > 0.01 ? `-10px 0 28px rgb(0 0 0 / ${shadowAlpha.toFixed(3)})` : 'none'
      if (backEl) {
        const backPct = -18 * (1 - progress)
        backEl.style.transform = `translate3d(${backPct.toFixed(3)}%, 0, 0)`
      }
    }

    function queueRender() {
      if (!frame) frame = requestAnimationFrame(renderOffset)
    }

    function recordSample(x: number, t: number) {
      samples.push({ x, t })
      const cutoff = t - 90
      while (samples.length > 2 && samples[0].t < cutoff) samples.shift()
    }

    function computeVelocity(now: number): number {
      const cutoff = now - 90
      const recent = samples.filter((s) => s.t >= cutoff)
      if (recent.length < 2) return 0
      const first = recent[0]
      const last = recent[recent.length - 1]
      const dt = last.t - first.t
      if (dt < 8) return 0
      return (last.x - first.x) / dt
    }

    function findTouchById(list: TouchList, id: number | null): Touch | null {
      if (id === null) return null
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === id) return list[i]
      }
      return null
    }

    function findTouch(list: TouchList): Touch | null {
      return findTouchById(list, touchId)
    }

    function onTouchStart(event: TouchEvent) {
      if (event.touches.length !== 1) {
        clearEdgeTap()
        if (phase === 'pending') reset()
        return
      }
      const touch = event.touches[0]

      // Mid-flight interruption: catch the panel while it is settling back or sliding out.
      if (phase === 'settling' && frontEl && mode && !cleanupTimer) {
        if (isIOS && touch.clientX <= IOS_EDGE_INTERCEPT && event.cancelable) {
          event.preventDefault()
        }
        clearTimers()
        const currentX = Math.max(0, Math.min(width, readTranslateX(frontEl)))
        frontEl.style.transition = ''
        if (backEl) backEl.style.transition = ''
        phase = 'tracking'
        touchId = touch.identifier
        offset = currentX
        originX = touch.clientX - currentX
        samples = [{ x: touch.clientX, t: performance.now() }]
        queueRender()
        return
      }

      if (phase !== 'idle') return
      const blocked = latest.current.isBlocked()
      const nextMode = latest.current.getMode()
      const shouldInterceptIOSEdge =
        isIOS &&
        touch.clientX <= IOS_EDGE_INTERCEPT &&
        nextMode !== 'drawer' &&
        (nextMode !== null || latest.current.getDepth() > 0)

      // On iOS Safari / standalone PWA, preventDefault() on touchstart within the left edge strip
      // suppresses the OS interactive edge-swipe back gesture so useSwipeBack owns the full screen
      // uniformly — avoiding double animations, duplicate history pops, and overlay/settings conflicts.
      if (shouldInterceptIOSEdge && event.cancelable) {
        event.preventDefault()
        edgeTouchId = touch.identifier
        edgeStartX = touch.clientX
        edgeStartY = touch.clientY
        edgeStartTime = performance.now()
        edgeMoved = false
        edgeBlockedAtStart = blocked
        edgeTapTarget = event.target instanceof Element ? event.target : null
      }

      if (blocked) return
      if (!nextMode) return

      const target = event.target instanceof Element ? event.target : null
      if (nextMode === 'drawer' && !target?.closest('.details-column')) return
      if (target?.closest('[data-draft-row], [data-no-swipe-back], .settings-tabs')) return
      if (isFocusedTextControl(target)) return
      if (hasHorizontalScrollLeft(target, root!)) return

      phase = 'pending'
      mode = nextMode
      touchId = touch.identifier
      startX = touch.clientX
      startY = touch.clientY
      startDepth = latest.current.getDepth()
      samples = [{ x: touch.clientX, t: performance.now() }]
    }

    function onTouchMove(event: TouchEvent) {
      if (edgeTouchId !== null && !edgeMoved) {
        const edgeTouch = findTouchById(event.touches, edgeTouchId)
        if (edgeTouch && Math.hypot(edgeTouch.clientX - edgeStartX, edgeTouch.clientY - edgeStartY) >= LOCK_DISTANCE) {
          edgeMoved = true
        }
      }
      if (phase !== 'pending' && phase !== 'tracking') return
      const touch = findTouch(event.touches)
      if (!touch) return

      const now = performance.now()
      if (phase === 'pending') {
        if (latest.current.isBlocked()) {
          reset()
          return
        }
        const dx = touch.clientX - startX
        const dy = touch.clientY - startY
        if (Math.hypot(dx, dy) < LOCK_DISTANCE) return
        if (dx <= 0 || Math.abs(dy) >= dx * 0.85) {
          phase = 'rejected'
          return
        }

        const resolved = resolvePanels(root!, mode!)
        if (!resolved.front) {
          reset()
          return
        }

        frontEl = resolved.front
        backEl = resolved.back
        width = resolved.width
        phase = 'tracking'
        originX = startX + LOCK_DISTANCE
        offset = Math.max(0, Math.min(width, touch.clientX - originX))
        recordSample(touch.clientX, now)
        root!.dataset.swipingBack = mode!
        setActiveMode(mode)
        latest.current.onTrackStart()
        if (event.cancelable) event.preventDefault()
        queueRender()
        return
      }

      // phase === 'tracking'
      if (event.cancelable) event.preventDefault()
      // Re-resolve underlay if subdetail mounted asynchronously on the first tracking frame.
      if (mode === 'subdetail' && !backEl) {
        backEl = root!.querySelector<HTMLElement>('.details-underlay')
      }
      offset = Math.max(0, Math.min(width, touch.clientX - originX))
      recordSample(touch.clientX, now)
      queueRender()
    }

    function finishGesture(cancelled: boolean, event?: TouchEvent) {
      if (phase === 'pending' || phase === 'rejected') {
        reset()
        return
      }
      if (phase !== 'tracking' || !frontEl || !mode) return

      const touch = event ? findTouch(event.changedTouches) : null
      const now = performance.now()
      if (touch) {
        offset = Math.max(0, Math.min(width, touch.clientX - originX))
        recordSample(touch.clientX, now)
      }

      if (cancelled) {
        reset()
        return
      }

      latest.current.onSuppressClick()
      const vx = computeVelocity(now)
      const isFling = vx >= FLING_VELOCITY && offset > FLING_MIN_DISTANCE
      const isPastThreshold = offset >= width * COMMIT_RATIO && vx > CANCEL_VELOCITY
      const shouldCommit = isFling || isPastThreshold

      const reduced = prefersReducedMotion()
      const targetX = shouldCommit ? width : 0
      const remaining = Math.abs(targetX - offset)
      const speed = shouldCommit ? Math.max(vx, 0.55) : Math.max(-vx, 0.55)
      const duration = reduced ? 0 : Math.round(Math.min(250, Math.max(110, remaining / speed)))

      cancelAnimationFrame(frame)
      frame = 0
      phase = 'settling'
      touchId = null

      const easing = 'cubic-bezier(0.22, 1, 0.36, 1)'
      frontEl.style.transition = duration > 0 ? `transform ${duration}ms ${easing}, box-shadow ${duration}ms ${easing}` : 'none'
      frontEl.style.transform = `translate3d(${targetX}px, 0, 0)`
      frontEl.style.boxShadow = shouldCommit ? 'none' : 'none'
      if (backEl) {
        backEl.style.transition = duration > 0 ? `transform ${duration}ms ${easing}` : 'none'
        backEl.style.transform = shouldCommit ? 'translate3d(0%, 0, 0)' : 'translate3d(-18%, 0, 0)'
      }

      const committedMode = mode
      const expectedDepth = startDepth

      settleTimer = window.setTimeout(() => {
        settleTimer = 0
        if (!shouldCommit) {
          reset()
          return
        }
        // Only commit if history depth hasn't already been popped by OS/browser.
        if (committedMode === 'drawer' || committedMode === 'settings' || latest.current.getDepth() === expectedDepth) {
          latest.current.onCommit(committedMode, expectedDepth)
        }
        // Keep panel off-screen for one paint frame while React applies the new data-page,
        // preventing any single-frame flash back to 0px; if a guard blocks navigation, clear cleanly.
        cleanupTimer = window.setTimeout(() => {
          reset()
        }, 60)
      }, duration + 16)
    }

    function onTouchEnd(event: TouchEvent) {
      const endedEdgeTap = findTouchById(event.changedTouches, edgeTouchId) !== null
      const tapTarget =
        endedEdgeTap &&
        !edgeMoved &&
        phase !== 'tracking' &&
        phase !== 'settling' &&
        performance.now() - edgeStartTime < EDGE_TAP_MAX_DURATION &&
        (edgeBlockedAtStart || !latest.current.isBlocked())
          ? edgeTapTarget
          : null
      if (endedEdgeTap) clearEdgeTap()

      if (touchId === null || findTouch(event.changedTouches)) {
        finishGesture(false, event)
      }
      if (tapTarget) dispatchEdgeTap(tapTarget)
    }

    function onTouchCancel(event: TouchEvent) {
      if (findTouchById(event.changedTouches, edgeTouchId)) clearEdgeTap()
      if (touchId !== null && !findTouch(event.changedTouches)) return
      finishGesture(true, event)
    }

    function onPopState() {
      // If browser / iOS native gesture already navigated while we were tracking or settling
      // before our own commit, immediately abort and clear inline styles.
      if (phase === 'pending' || phase === 'tracking' || (phase === 'settling' && !cleanupTimer)) {
        reset()
      }
    }

    root.addEventListener('touchstart', onTouchStart, { passive: !isIOS })
    root.addEventListener('touchmove', onTouchMove, { passive: false })
    root.addEventListener('touchend', onTouchEnd, { passive: true })
    root.addEventListener('touchcancel', onTouchCancel, { passive: true })
    window.addEventListener('popstate', onPopState)

    return () => {
      reset()
      root.removeEventListener('touchstart', onTouchStart)
      root.removeEventListener('touchmove', onTouchMove)
      root.removeEventListener('touchend', onTouchEnd)
      root.removeEventListener('touchcancel', onTouchCancel)
      window.removeEventListener('popstate', onPopState)
    }
  }, [])

  return {
    activeMode,
    swiping: activeMode !== null,
  }
}
