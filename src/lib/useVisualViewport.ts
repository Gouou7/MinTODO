import { useEffect } from 'react'
import { revealInScrollArea } from '@/components/ScrollArea'

export function useVisualViewport() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return

    const touch = window.matchMedia('(any-pointer: coarse)')
    const style = document.documentElement.style
    let frame = 0
    let lastHeight = 0
    let lastTop = 0
    let lastBottom = 0

    function reset() {
      style.removeProperty('--app-height')
      style.removeProperty('--app-inset-top')
      style.removeProperty('--app-inset-bottom')
      lastHeight = lastTop = lastBottom = 0
    }

    const update = () => {
      frame = 0
      // Mobile keyboards can shrink and pan the visual viewport while leaving CSS viewport units unchanged.
      const height = Math.round(viewport.height)
      const layoutHeight = window.innerHeight
      if (!touch.matches || viewport.scale !== 1 || height <= 0 || height >= layoutHeight) {
        if (lastHeight) reset()
        return
      }

      const top = Math.max(0, Math.round(viewport.offsetTop))
      const bottom = Math.max(0, layoutHeight - height - top)
      if (height === lastHeight && top === lastTop && bottom === lastBottom) return
      const shrank = height < (lastHeight || layoutHeight)
      style.setProperty('--app-height', `${height}px`)
      style.setProperty('--app-inset-top', `${top}px`)
      style.setProperty('--app-inset-bottom', `${bottom}px`)
      lastHeight = height
      lastTop = top
      lastBottom = bottom

      if (shrank) {
        const field = document.activeElement
        if (field instanceof HTMLElement && (field.matches('input, textarea') || field.isContentEditable))
          revealInScrollArea(field)
      }
    }

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }

    update()
    viewport.addEventListener('resize', schedule)
    viewport.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    touch.addEventListener('change', schedule)
    return () => {
      viewport.removeEventListener('resize', schedule)
      viewport.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      touch.removeEventListener('change', schedule)
      cancelAnimationFrame(frame)
      reset()
    }
  }, [])
}
