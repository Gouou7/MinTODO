import { useCallback, useEffect, useId, useRef, type ComponentPropsWithRef, type ReactNode } from 'react'
import { prefersReducedMotion } from '@/lib/motion'
import { cn } from '@/lib/utils'

type Axis = 'vertical' | 'horizontal'
type ViewportProps = ComponentPropsWithRef<'div'> & { 'data-drag-scroll'?: boolean }
type ScrollAreaProps = {
  label: string
  className?: string
  viewportProps?: ViewportProps
  renderViewport?: (props: ViewportProps) => ReactNode
  quickScroll?: boolean
  children?: ReactNode
}

const axes = ['vertical', 'horizontal'] as const
const touchInput = '(hover: none) and (pointer: coarse)'

export function useScrollbarInput() {
  useEffect(() => {
    const root = document.documentElement
    const coarse = matchMedia(touchInput)
    const setMode = (mode: 'mouse' | 'touch') => {
      if (root.hasAttribute('data-scroll-drag')) return
      if (root.dataset.scrollInput !== mode) root.dataset.scrollInput = mode
    }
    const detectDefault = () => setMode(coarse.matches ? 'touch' : 'mouse')
    const detectPointer = (event: PointerEvent) => {
      if (!event.isPrimary) return
      const directPen = event.pointerType === 'pen' && event.buttons !== 0
      setMode(event.pointerType === 'touch' || directPen ? 'touch' : 'mouse')
    }
    const detectWheel = () => setMode('mouse')
    detectDefault()
    coarse.addEventListener('change', detectDefault)
    document.addEventListener('pointermove', detectPointer, true)
    document.addEventListener('pointerdown', detectPointer, true)
    document.addEventListener('wheel', detectWheel, { capture: true, passive: true })
    return () => {
      coarse.removeEventListener('change', detectDefault)
      document.removeEventListener('pointermove', detectPointer, true)
      document.removeEventListener('pointerdown', detectPointer, true)
      document.removeEventListener('wheel', detectWheel, true)
      delete root.dataset.scrollInput
    }
  }, [])
}

export function ScrollArea({ label, className, viewportProps = {}, renderViewport, quickScroll = false, children }: ScrollAreaProps) {
  const generatedId = useId()
  const id = viewportProps.id ?? generatedId
  const host = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const forwardedRef = viewportProps.ref
  const bindViewport = useCallback((node: HTMLDivElement | null) => {
    viewport.current = node
    if (typeof forwardedRef === 'function') {
      const dispose = forwardedRef(node)
      if (dispose) return () => {
        viewport.current = null
        dispose()
      }
    } else if (forwardedRef) {
      forwardedRef.current = node
    }
  }, [forwardedRef])

  useEffect(() => {
    const area = host.current
    const element = viewport.current
    if (area && element && typeof ResizeObserver !== 'undefined') {
      return attachScrollbars(area, element, quickScroll)
    }
  }, [quickScroll])

  const props: ViewportProps = {
    ...viewportProps,
    id,
    className: cn('scroll-viewport', viewportProps.className),
    ref: bindViewport,
  }

  return (
    <div ref={host} className={cn('scroll-area', className)}>
      {renderViewport ? renderViewport(props) : <div {...props}>{children}</div>}
      {axes.map(axis => (
        <div key={axis} className="scroll-rail" data-axis={axis} hidden>
          <div
            className="scroll-thumb"
            role="scrollbar"
            tabIndex={0}
            aria-controls={id}
            aria-label={label + (axis === 'vertical' ? '纵向滚动条' : '横向滚动条')}
            aria-orientation={axis}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={0}
          >
            <span className="scroll-progress" aria-hidden="true" />
          </div>
        </div>
      ))}
    </div>
  )
}

function attachScrollbars(area: HTMLDivElement, viewport: HTMLDivElement, quickScroll: boolean) {
  const abort = new AbortController()
  const { signal } = abort
  const root = document.documentElement
  const forcedColors = matchMedia('(forced-colors: active), (prefers-contrast: more)')
  let frame = 0
  let idle = 0
  let hasBoth = false

  function schedule() {
    if (!frame) frame = requestAnimationFrame(sync)
  }

  function sync() {
    frame = 0
    const custom = root.dataset.scrollbar !== 'system' && !forcedColors.matches
    area.toggleAttribute('data-scroll-enhanced', custom)
    const style = getComputedStyle(viewport)
    const horizontal = custom && /^(auto|scroll)$/.test(style.overflowX) && viewport.scrollWidth - viewport.clientWidth > 1
    const vertical = custom && /^(auto|scroll)$/.test(style.overflowY) && viewport.scrollHeight - viewport.clientHeight > 1
    hasBoth = horizontal && vertical
    area.toggleAttribute('data-scroll-both', hasBoth)
    rails[0].paint(vertical)
    rails[1].paint(horizontal)
  }

  const rails = axes.map(axis => {
    const horizontal = axis === 'horizontal'
    const rail = area.querySelector<HTMLDivElement>(`:scope > [data-axis="${axis}"]`)!
    const thumb = rail.querySelector<HTMLDivElement>('.scroll-thumb')!
    const bubble = thumb.querySelector<HTMLSpanElement>('.scroll-progress')!
    const coordinate = (event: PointerEvent) => horizontal ? event.clientX : event.clientY
    const position = () => horizontal ? viewport.scrollLeft : viewport.scrollTop
    const viewSize = () => horizontal ? viewport.clientWidth : viewport.clientHeight
    const contentSize = () => horizontal ? viewport.scrollWidth : viewport.scrollHeight
    const scrollTo = (value: number, behavior: ScrollBehavior = 'instant') => viewport.scrollTo(horizontal
      ? { left: value, behavior }
      : { top: value, behavior })
    let max = 0
    let travel = 0
    let length = 0
    let offset = 0
    let drag: { id: number; start: number; offset: number; touch: boolean } | undefined

    function release() {
      const pointerId = drag?.id
      drag = undefined
      delete rail.dataset.dragging
      if (pointerId === undefined) return
      root.removeAttribute('data-scroll-drag')
      if (thumb.hasPointerCapture(pointerId)) thumb.releasePointerCapture(pointerId)
    }

    function paint(visible: boolean) {
      rail.hidden = !visible
      if (!visible) {
        if (drag) release()
        return
      }
      const view = viewSize()
      const content = contentSize()
      const track = Math.max(0, view - 12 - (hasBoth ? 16 : 0))
      max = content - view
      length = Math.min(track, Math.max(32, track * view / content))
      travel = track - length
      const ratio = Math.max(0, Math.min(1, position() / max))
      offset = travel * ratio
      rail.toggleAttribute('data-quick-scroll', quickScroll && !horizontal && content >= view * 3)
      thumb.style.setProperty('--scroll-length', `${length}px`)
      thumb.style.setProperty('--scroll-offset', `${offset}px`)
      const value = String(Math.round(ratio * 100))
      thumb.setAttribute('aria-valuenow', value)
      bubble.textContent = `${value}%`
    }

    rail.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || root.hasAttribute('data-scroll-drag') || !travel) return
      const touch = event.pointerType !== 'mouse' && root.dataset.scrollInput === 'touch'
      if (!thumb.contains(event.target as Node)) {
        if (touch) return
        const box = rail.getBoundingClientRect()
        const at = coordinate(event) - (horizontal ? box.left : box.top)
        const destination = position() + viewSize() * (at < offset ? -1 : 1)
        scrollTo(destination, prefersReducedMotion() ? 'instant' : 'smooth')
        event.preventDefault()
        return
      }
      if (touch && !rail.hasAttribute('data-quick-scroll')) return
      scrollTo(position())
      drag = { id: event.pointerId, start: coordinate(event), offset, touch }
      thumb.setPointerCapture(event.pointerId)
      root.setAttribute('data-scroll-drag', '')
      if (!touch) rail.dataset.dragging = 'mouse'
      event.preventDefault()
    }, { signal })

    thumb.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId || !travel) return
      const delta = coordinate(event) - drag.start
      if (drag.touch && !rail.dataset.dragging && Math.abs(delta) < 4) return
      rail.dataset.dragging = drag.touch ? 'touch' : 'mouse'
      scrollTo((drag.offset + delta) / travel * max)
    }, { signal })
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      thumb.addEventListener(type, event => { if (event.pointerId === drag?.id) release() }, { signal })
    }

    thumb.addEventListener('keydown', event => {
      const previous = horizontal ? 'ArrowLeft' : 'ArrowUp'
      const next = horizontal ? 'ArrowRight' : 'ArrowDown'
      let value = position()
      if (event.key === 'Home') value = 0
      else if (event.key === 'End') value = max
      else if (event.key === 'PageUp') value -= viewSize()
      else if (event.key === 'PageDown') value += viewSize()
      else if (event.key === previous) value -= 40
      else if (event.key === next) value += 40
      else return
      event.preventDefault()
      event.stopPropagation()
      scrollTo(value)
    }, { signal })

    rail.addEventListener('wheel', event => {
      if (event.ctrlKey) return
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewSize() : 1
      const left = viewport.scrollLeft
      const top = viewport.scrollTop
      viewport.scrollBy({
        left: unit * (event.shiftKey ? event.deltaX || event.deltaY : event.deltaX),
        top: unit * (event.shiftKey ? 0 : event.deltaY),
        behavior: 'instant',
      })
      if (left !== viewport.scrollLeft || top !== viewport.scrollTop) event.preventDefault()
    }, { signal, passive: false })

    return { paint, release }
  })

  viewport.addEventListener('scroll', () => {
    area.setAttribute('data-scrolling', '')
    window.clearTimeout(idle)
    idle = window.setTimeout(() => area.removeAttribute('data-scrolling'), 1200)
    schedule()
  }, { signal, passive: true })
  forcedColors.addEventListener('change', schedule, { signal })
  const preference = new MutationObserver(schedule)
  preference.observe(root, { attributes: true, attributeFilter: ['data-scrollbar'] })

  const resize = new ResizeObserver(schedule)
  function watchContent() {
    resize.disconnect()
    resize.observe(viewport)
    for (const child of viewport.children) resize.observe(child)
    schedule()
  }
  const children = new MutationObserver(watchContent)
  children.observe(viewport, { childList: true })
  watchContent()
  sync()

  return () => {
    for (const rail of rails) rail.release()
    abort.abort()
    preference.disconnect()
    resize.disconnect()
    children.disconnect()
    cancelAnimationFrame(frame)
    window.clearTimeout(idle)
    area.removeAttribute('data-scroll-enhanced')
    area.removeAttribute('data-scrolling')
  }
}
