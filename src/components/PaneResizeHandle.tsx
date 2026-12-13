import { useEffect, useRef, type RefObject, type PointerEvent } from 'react'

type PaneSide = 'left' | 'right'
type Gesture = { pointer: number; x: number; start: number; width: number }

export function PaneResizeHandle({ side, workspace, width, min, max, controls, onResize }: {
  side: PaneSide
  workspace: RefObject<HTMLDivElement | null>
  width: number
  min: number
  max: number
  controls: string
  onResize: (width: number) => void
}) {
  const gesture = useRef<Gesture | null>(null)
  const property = `--${side}-pane-width`
  const direction = side === 'left' ? 1 : -1
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)))

  useEffect(() => {
    const area = workspace.current
    return () => {
      const current = gesture.current
      if (!area || !current) return
      if (area.style.getPropertyValue(property) === `${current.width}px`)
        area.style.setProperty(property, `${current.start}px`)
      delete area.dataset.resizingPane
    }
  }, [workspace, property])

  function finish(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const current = gesture.current
    const area = workspace.current
    if (!current || current.pointer !== event.pointerId || !area) return
    gesture.current = null
    const finalWidth = commit ? clamp(current.width) : clamp(current.start)
    area.style.setProperty(property, `${finalWidth}px`)
    event.currentTarget.setAttribute('aria-valuenow', String(finalWidth))
    event.currentTarget.setAttribute('aria-valuetext', `${finalWidth} 像素`)
    delete area.dataset.resizingPane
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
    if (commit && finalWidth !== current.start) onResize(finalWidth)
  }

  return (
    <div
      className={`pane-resize-handle ${side}`}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={side === 'left' ? '调整左侧栏宽度' : '调整右侧栏宽度'}
      aria-controls={controls}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={`${width} 像素`}
      onPointerDown={event => {
        const area = workspace.current
        if (!area || area.dataset.resizingPane || !event.isPrimary || event.button !== 0) return
        gesture.current = { pointer: event.pointerId, x: event.clientX, start: width, width }
        area.dataset.resizingPane = side
        event.currentTarget.setPointerCapture(event.pointerId)
        event.currentTarget.focus({ preventScroll: true })
        event.preventDefault()
      }}
      onPointerMove={event => {
        const current = gesture.current
        if (!current || current.pointer !== event.pointerId) return
        current.width = clamp(current.start + (event.clientX - current.x) * direction)
        workspace.current?.style.setProperty(property, `${current.width}px`)
        event.currentTarget.setAttribute('aria-valuenow', String(current.width))
        event.currentTarget.setAttribute('aria-valuetext', `${current.width} 像素`)
      }}
      onPointerUp={event => finish(event, true)}
      onPointerCancel={event => finish(event, false)}
      onLostPointerCapture={event => finish(event, false)}
      onKeyDown={event => {
        let next: number
        if (event.key === 'ArrowLeft') next = width - 16 * direction
        else if (event.key === 'ArrowRight') next = width + 16 * direction
        else if (event.key === 'Home') next = min
        else if (event.key === 'End') next = max
        else return
        event.preventDefault()
        event.stopPropagation()
        if (clamp(next) !== width) onResize(clamp(next))
      }}
    />
  )
}
