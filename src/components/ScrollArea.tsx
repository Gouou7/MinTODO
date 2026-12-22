import { ScrollArea as ScrollAreaPrimitive } from '@base-ui/react/scroll-area'
import type { ComponentPropsWithRef, ReactElement, ReactNode } from 'react'
import { cn } from '@/lib/utils'

type ViewportProps = ComponentPropsWithRef<'div'> & { 'data-drag-scroll'?: boolean }
type ScrollAreaProps = {
  label: string
  className?: string
  viewportProps?: ViewportProps
  renderViewport?: (props: ViewportProps) => ReactNode
  children?: ReactNode
}

export function revealInScrollArea(element: HTMLElement) {
  const viewport = element.closest<HTMLElement>('.scroll-viewport')
  if (!viewport) return false

  const bounds = viewport.getBoundingClientRect()
  const rect = element.getBoundingClientRect()
  if (rect.top < bounds.top) viewport.scrollTop -= bounds.top - rect.top + 8
  else if (rect.bottom > bounds.bottom) viewport.scrollTop += rect.bottom - bounds.bottom + 8
  return true
}

export function ScrollArea({ label, className, viewportProps = {}, renderViewport, children }: ScrollAreaProps) {
  const { children: viewportChildren, className: viewportClassName, ...restViewportProps } = viewportProps
  const content = children ?? viewportChildren

  return (
    <ScrollAreaPrimitive.Root data-slot="scroll-area" className={cn('scroll-area', className)}>
      <ScrollAreaPrimitive.Viewport
        {...restViewportProps}
        data-slot="scroll-area-viewport"
        className={cn('scroll-viewport', viewportClassName)}
        render={renderViewport ? (props) => renderViewport(props as ViewportProps) as ReactElement : undefined}
      >
        {content}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar orientation="vertical" label={label} />
      <ScrollBar orientation="horizontal" label={label} />
      <ScrollAreaPrimitive.Corner style={{ bottom: 'var(--scrollbar-inset-bottom, 0px)' }} />
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollBar({ orientation, label }: { orientation: 'vertical' | 'horizontal'; label: string }) {
  const style = orientation === 'vertical'
    ? {
        top: 'var(--scrollbar-inset-top, 0px)',
        bottom: 'calc(var(--scrollbar-inset-bottom, 0px) + var(--scroll-area-corner-height, 0px))',
      }
    : { bottom: 'var(--scrollbar-inset-bottom, 0px)' }
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      aria-label={label + (orientation === 'vertical' ? '纵向滚动条' : '横向滚动条')}
      style={style}
    >
      <ScrollAreaPrimitive.Thumb data-slot="scroll-area-thumb" className="rounded-full bg-muted-foreground/70" />
    </ScrollAreaPrimitive.Scrollbar>
  )
}
