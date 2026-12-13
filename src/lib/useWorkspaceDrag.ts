import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { DragSource, DropTarget } from './workspaceDrop'

type Point = { x: number; y: number }
type Preview = { source: DragSource; point: Point; target: DropTarget | null }
type Session = {
  source: DragSource
  element: HTMLElement
  pointerId: number
  touch: boolean
  start: Point
  point: Point
  ringX: number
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
    const resetClick = () => { suppressed.current = null }
    const suppressClick = (event: MouseEvent) => {
      const value = suppressed.current
      if (!value || performance.now() > value.until || event.detail === 0) return
      if (event instanceof PointerEvent && event.pointerId > 0 && event.pointerId !== value.pointerId) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('pointerdown', resetClick, true)
    window.addEventListener('click', suppressClick, true)
    return () => {
      session.current?.dispose()
      window.removeEventListener('pointerdown', resetClick, true)
      window.removeEventListener('click', suppressClick, true)
    }
  }, [])

  function start(source: DragSource, event: ReactPointerEvent<HTMLElement>) {
    if (session.current || !latest.current.canDrag(source) || !event.isPrimary || event.button !== 0 ||
        event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.pointerType === 'touch' && event.clientX <= 20) return
    const target = event.target as Element
    if (target.closest('input, textarea, select, [contenteditable], a, [data-no-drag], button:not([data-drag-surface])')) return

    const element = event.currentTarget
    const start = { x: event.clientX, y: event.clientY }
    const ring = element.querySelector('.progress-ring')?.getBoundingClientRect()
    let hold = 0, frame = 0, hoverTimer = 0
    let hovered: string | undefined
    const current: Session = {
      source, element, pointerId: event.pointerId, touch: event.pointerType === 'touch',
      start, point: start, ringX: ring ? ring.left + ring.width / 2 : start.x, active: false, dispose,
    }
    session.current = current

    function resolve() {
      const { x } = current.point
      return latest.current.resolve(source, current.point, current.ringX + x - current.start.x)
    }
    function queueFrame() {
      if (!frame) frame = requestAnimationFrame(update)
    }
    function update() {
      frame = 0
      if (!latest.current.canDrag(source) || !element.isConnected) { finish(); return }
      const scrolling = scrollAt(current.point)
      const target = resolve()
      const id = source.kind === 'task' && target?.destination.kind === 'inside' ? target.destination.id : undefined
      if (id !== hovered) {
        window.clearTimeout(hoverTimer)
        hovered = id
        if (id) hoverTimer = window.setTimeout(() => {
          latest.current.reveal(id)
          queueFrame()
        }, 600)
      }
      setPreview({ source, point: current.point, target })
      if (scrolling) queueFrame()
    }
    function activate() {
      if (!latest.current.canDrag(source) || !element.isConnected) { finish(); return }
      current.active = true
      latest.current.onStart()
      // Capture only after activation and leave native vertical scrolling available while waiting.
      try { element.setPointerCapture(current.pointerId) } catch { /* Pointer may already have ended. */ }
      queueFrame()
    }
    function move(event: PointerEvent) {
      if (event.pointerId !== current.pointerId) return
      current.point = { x: event.clientX, y: event.clientY }
      if (current.active) { queueFrame(); return }
      const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y)
      if (current.touch && distance > 8) finish()
      if (!current.touch && distance > 5) activate()
    }
    function up(event: PointerEvent) {
      if (event.pointerId !== current.pointerId) return
      current.point = { x: event.clientX, y: event.clientY }
      const target = current.active && latest.current.canDrag(source) && resolve()
      finish()
      if (target) latest.current.commit(source, target)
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
      if (current.active && event.cancelable) event.preventDefault()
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
      element.ownerDocument.removeEventListener('scroll', queueIfActive, true)
      if (current.active && element.hasPointerCapture(current.pointerId)) element.releasePointerCapture(current.pointerId)
      session.current = null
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
      window.addEventListener('touchmove', touchmove, { capture: true, passive: false })
      hold = window.setTimeout(activate, 350)
    }
  }

  return {
    start,
    preview,
    dragging: () => !!session.current?.active || (suppressed.current?.until ?? 0) > performance.now(),
    holdingTouch: () => !!session.current?.touch,
  }
}
