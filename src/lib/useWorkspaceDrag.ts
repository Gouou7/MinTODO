import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { DragSource, DropTarget } from './workspaceDrop'

type Point = { x: number; y: number }
type Preview = { source: DragSource; point: Point; target: DropTarget | null; touch: boolean }
type Session = {
  source: DragSource | null
  element: HTMLElement
  pointerId: number
  touch: boolean
  start: Point
  point: Point
  ringX: number
  menuHeld: boolean
  active: boolean
  dispose: () => void
}
type Options = {
  resolve: (source: DragSource, point: Point, ringX: number) => DropTarget | null
  commit: (source: DragSource, target: DropTarget) => void
  reveal: (id: string) => void
  canDrag: (source: DragSource) => boolean
  onStart: () => void
  onEnd: () => void
}

const TOUCH_HOLD_MS = 450
const TOUCH_MOVE_SLOP = 10

function scrollAt(point: Point) {
  const area = document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>('[data-drag-scroll]')
  if (!area || area.closest('[inert]')) return false
  const { top, bottom } = area.getBoundingClientRect()
  const distance = Math.min(point.y - top, bottom - point.y)
  if (distance < 0 || distance > 48) return false
  const before = area.scrollTop
  area.scrollTop += Math.ceil((48 - distance) / 4) * (point.y - top < bottom - point.y ? -1 : 1)
  return area.scrollTop !== before
}

export function useWorkspaceDrag(options: Options) {
  const latest = useRef(options)
  latest.current = options
  const session = useRef<Session | null>(null)
  const suppressed = useRef<{ until: number; pointerId: number } | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)

  useEffect(() => {
    // A new press starts a fresh interaction, including after a cancelled drag.
    const resetSuppression = () => { suppressed.current = null }
    const suppressPress = (event: MouseEvent) => {
      const value = suppressed.current
      if (!value || performance.now() > value.until || (event.type === 'click' && event.detail === 0)) return
      if (event instanceof PointerEvent && event.pointerId > 0 && event.pointerId !== value.pointerId) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('pointerdown', resetSuppression, true)
    // A touch release can synthesize mousedown and move focus before click is suppressed.
    window.addEventListener('mousedown', suppressPress, true)
    window.addEventListener('click', suppressPress, true)
    return () => {
      session.current?.dispose()
      window.removeEventListener('pointerdown', resetSuppression, true)
      window.removeEventListener('mousedown', suppressPress, true)
      window.removeEventListener('click', suppressPress, true)
    }
  }, [])

  function beginSession(
    source: DragSource | null,
    event: ReactPointerEvent<HTMLElement>,
    touch: boolean,
    onLongPressMenu?: () => void,
  ) {
    if (session.current) {
      if (touch && !session.current.active) session.current.dispose()
      else return
    }
    const element = event.currentTarget
    const start = { x: event.clientX, y: event.clientY }
    const ring = element.querySelector('.progress-ring')?.getBoundingClientRect()
    let hold = 0, frame = 0, hoverTimer = 0
    let hovered: string | undefined
    const current: Session = {
      source,
      element,
      pointerId: event.pointerId,
      touch,
      start,
      point: start,
      ringX: ring ? ring.left + ring.width / 2 : start.x,
      menuHeld: false,
      active: false,
      dispose,
    }
    session.current = current

    function resolve() {
      if (!current.source) return null
      const { x } = current.point
      return latest.current.resolve(current.source, current.point, current.ringX + x - current.start.x)
    }
    function queueFrame() {
      if (!frame) frame = requestAnimationFrame(update)
    }
    function update() {
      frame = 0
      if (!current.source || !latest.current.canDrag(current.source) || !element.isConnected) { finish(); return }
      const scrolling = scrollAt(current.point)
      const target = resolve()
      const id = current.source.kind === 'task' && target?.destination.kind === 'inside' ? target.destination.id : undefined
      if (id !== hovered) {
        window.clearTimeout(hoverTimer)
        hovered = id
        if (id) hoverTimer = window.setTimeout(() => {
          latest.current.reveal(id)
          queueFrame()
        }, 600)
      }
      setPreview({ source: current.source, point: current.point, target, touch: current.touch })
      if (scrolling) queueFrame()
    }
    function activate() {
      if (!current.source || !latest.current.canDrag(current.source) || !element.isConnected) { finish(); return }
      current.active = true
      latest.current.onStart()
      // Capture only after activation and leave native vertical scrolling available while waiting.
      try { element.setPointerCapture(current.pointerId) } catch { /* Pointer may already have ended. */ }
      queueFrame()
    }
    function triggerLongPress() {
      hold = 0
      if (!element.isConnected) { dispose(); return }
      current.menuHeld = true
      suppressed.current = { until: performance.now() + 650, pointerId: current.pointerId }
      try { navigator.vibrate?.(10) } catch { /* Optional haptic feedback. */ }
      onLongPressMenu?.()
      // If this item cannot be dragged (e.g. inbox, smart list, or flat view task),
      // stop listening so releasing the finger simply leaves the menu interactive.
      if (!current.source || !latest.current.canDrag(current.source)) {
        dispose()
        return
      }
      // Once menu is shown and item is draggable, keep pointer alive until release or drag movement;
      // stop cancelling on scroll since touchmove now prevents native scrolling.
      window.removeEventListener('scroll', onScrollCancel, true)
    }
    function move(event: PointerEvent) {
      if (event.pointerId !== current.pointerId) return
      current.point = { x: event.clientX, y: event.clientY }
      if (current.active) { queueFrame(); return }
      const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y)
      if (current.touch) {
        if (!current.menuHeld) {
          if (distance > TOUCH_MOVE_SLOP) finish()
        } else if (distance > TOUCH_MOVE_SLOP) {
          activate()
        }
      } else if (distance > 5) {
        activate()
      }
    }
    function up(event: PointerEvent) {
      if (event.pointerId !== current.pointerId) return
      current.point = { x: event.clientX, y: event.clientY }
      if (current.touch && current.menuHeld && !current.active) {
        // Finger lifted after long-press without sliding: keep context menu open and suppress tap click.
        suppressed.current = { until: performance.now() + 650, pointerId: current.pointerId }
        dispose()
        return
      }
      const target = current.active && current.source && latest.current.canDrag(current.source) && resolve()
      const src = current.source
      finish()
      if (target && src) latest.current.commit(src, target)
    }
    function cancel(event: PointerEvent) {
      if (event.pointerId === current.pointerId) finish()
    }
    function lostCapture(event: PointerEvent) {
      if (event.target === element && event.pointerId === current.pointerId && current.active) finish()
    }
    function keydown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !current.active) return
      event.preventDefault()
      event.stopImmediatePropagation()
      finish()
    }
    function touchmove(event: TouchEvent) {
      // Lock native scroll as soon as long-press menu is shown on a draggable item or drag is active.
      if ((current.active || current.menuHeld) && event.cancelable) event.preventDefault()
    }
    function onScrollCancel() {
      if (!current.menuHeld && !current.active) dispose()
    }
    function dispose() {
      window.clearTimeout(hold)
      window.clearTimeout(hoverTimer)
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('lostpointercapture', lostCapture, true)
      window.removeEventListener('touchmove', touchmove, true)
      window.removeEventListener('keydown', keydown, true)
      window.removeEventListener('blur', finish)
      window.removeEventListener('scroll', onScrollCancel, true)
      element.ownerDocument.removeEventListener('scroll', queueIfActive, true)
      if (current.active && element.hasPointerCapture(current.pointerId)) element.releasePointerCapture(current.pointerId)
      if (session.current === current) session.current = null
    }
    function queueIfActive() {
      if (current.active) queueFrame()
    }
    function finish() {
      if (current.active) {
        suppressed.current = { until: performance.now() + 500, pointerId: current.pointerId }
        setPreview(null)
        latest.current.onEnd()
      }
      dispose()
    }
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', cancel, true)
    window.addEventListener('lostpointercapture', lostCapture, true)
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('blur', finish)
    element.ownerDocument.addEventListener('scroll', queueIfActive, true)
    if (current.touch) {
      window.addEventListener('scroll', onScrollCancel, true)
      window.addEventListener('touchmove', touchmove, { capture: true, passive: false })
      hold = window.setTimeout(triggerLongPress, TOUCH_HOLD_MS)
    }
  }

  function start(source: DragSource, event: ReactPointerEvent<HTMLElement>) {
    if (session.current || !latest.current.canDrag(source) || !event.isPrimary || event.button !== 0 ||
        event.pointerType === 'touch' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.target as Element
    if (target.closest('input, textarea, select, [contenteditable], a, [data-no-drag], button:not([data-drag-surface])')) return
    beginSession(source, event, false)
  }

  function startTouchHold(
    source: DragSource | null,
    event: ReactPointerEvent<HTMLElement>,
    onLongPressMenu: () => void,
  ) {
    if (event.pointerType !== 'touch' || !event.isPrimary) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return
    const canDragTarget =
      source !== null &&
      !target?.closest('a, [data-no-drag], button:not([data-drag-surface])')
    beginSession(canDragTarget ? source : null, event, true, onLongPressMenu)
  }

  function cancelTouchHold() {
    const current = session.current
    if (current && current.touch && !current.active) {
      current.dispose()
    }
  }

  return {
    start,
    startTouchHold,
    cancelTouchHold,
    preview,
    dragging: () => !!session.current?.active || (suppressed.current?.until ?? 0) > performance.now(),
    holdingTouch: () => !!session.current?.touch,
    holdingMenu: () => !!session.current?.menuHeld,
  }
}
