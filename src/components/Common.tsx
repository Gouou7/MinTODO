import { Dialog, DialogTitle, DialogContent, DialogClose } from './ui/dialog'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from './ui/button'
import { MOTION, motionDuration } from '../lib/motion'

const PIE_RADIUS = 3.6
const PIE_CIRCUMFERENCE = 2 * Math.PI * PIE_RADIUS
const BURST_ANGLES = [-35, 0, 35, 145, 180, 215] as const
export function Brand() {
  return (
    <div className="brand">
      <img src="/icon_freeform.svg" alt="" width="32" height="32" draggable={false} />
      <span>MinTODO</span>
    </div>
  )
}
export type Theme = 'system' | 'light' | 'dark'
const themeKey = 'mintodo.theme'
export function getTheme(): Theme {
  try {
    const v = localStorage.getItem(themeKey)
    return v === 'light' || v === 'dark' ? v : 'system'
  } catch {
    return 'system'
  }
}
export function applyTheme(theme: Theme) {
  try {
    if (theme === 'system') localStorage.removeItem(themeKey)
    else localStorage.setItem(themeKey, theme)
  } catch {
    // ignore storage errors
  }
  if (theme === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
}
export function Ring({
  percent,
  complete = percent === 100,
  hasSubtasks,
  onClick,
  label,
  large = false,
}: {
  percent: number
  complete?: boolean
  hasSubtasks: boolean
  onClick?: () => void
  label: string
  large?: boolean
}) {
  const fill = complete
    ? 100
    : Math.min(99, Math.max(percent > 0 ? 1 : 0, percent))
  const offset = PIE_CIRCUMFERENCE * (1 - fill / 100)
  const prevComplete = useRef(complete)
  const [phase, setPhase] = useState<'idle' | 'pop' | 'reopen'>('idle')

  useEffect(() => {
    if (prevComplete.current === complete) return
    const nextPhase = !prevComplete.current && complete ? 'pop' : 'reopen'
    prevComplete.current = complete
    setPhase(nextPhase)
    const timer = window.setTimeout(
      () => setPhase('idle'),
      motionDuration(nextPhase === 'pop' ? 480 : 180, 90),
    )
    return () => window.clearTimeout(timer)
  }, [complete])

  return (
    <button
      type="button"
      className={
        'progress-ring' +
        (large ? ' large-ring' : '') +
        (phase === 'pop' ? ' is-popping' : '') +
        (phase === 'reopen' ? ' is-reopening' : '')
      }
      aria-label={label}
      title={label}
      aria-pressed={complete ? 'true' : fill > 0 ? 'mixed' : 'false'}
      onClick={onClick}
    >
      <svg
        viewBox="0 0 24 24"
        width={large ? 56 : 20}
        height={large ? 56 : 20}
        aria-hidden="true"
      >
        <circle
          className="ring-outer"
          cx="12"
          cy="12"
          r="10"
          fill="none"
          stroke="var(--green)"
          strokeWidth={large ? 1.6 : 1.7}
        />
        {complete && <circle className="ring-dot" cx="12" cy="12" r="7.2" fill="var(--green)" />}
        {phase === 'pop' && (
          <g className="ring-rays">
            {BURST_ANGLES.map((deg) => (
              <g key={deg} transform={`translate(12 12) rotate(${deg})`}>
                <line
                  className="ring-ray"
                  x1="12.2"
                  y1="0"
                  x2="15.4"
                  y2="0"
                  stroke="var(--green)"
                  strokeWidth={large ? 1.5 : 1.7}
                  strokeLinecap="round"
                />
              </g>
            ))}
          </g>
        )}
        {hasSubtasks && <g className="ring-pie-wrap" opacity={complete ? 0 : 1}>
          <circle
            className="ring-pie"
            cx="12"
            cy="12"
            r={PIE_RADIUS}
            fill="none"
            stroke="var(--green)"
            strokeWidth={7.2}
            strokeDasharray={PIE_CIRCUMFERENCE}
            strokeDashoffset={offset}
            opacity={fill > 0 ? 1 : 0}
            transform="rotate(-90 12 12)"
          />
        </g>}
      </svg>
    </button>
  )
}
export function Collapsible({
  open,
  skipAnimation = false,
  className = '',
  children,
}: {
  open: boolean
  skipAnimation?: boolean
  className?: string
  children: ReactNode
}) {
  const [mounted, setMounted] = useState(open)
  const [expanded, setExpanded] = useState(open)

  useEffect(() => {
    if (open) {
      setMounted(true)
      if (skipAnimation) {
        setExpanded(true)
        return
      }
      let raf2 = 0
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setExpanded(true))
      })
      return () => {
        cancelAnimationFrame(raf1)
        if (raf2) cancelAnimationFrame(raf2)
      }
    }
    setExpanded(false)
    if (skipAnimation) {
      setMounted(false)
      return
    }
    const timer = window.setTimeout(
      () => setMounted(false),
      motionDuration(MOTION.short, 80),
    )
    return () => window.clearTimeout(timer)
  }, [open, skipAnimation])

  if (!mounted) return null
  const collapsing = !open
  return (
    <div
      className={
        'collapsible' +
        (expanded ? ' is-open' : '') +
        (skipAnimation ? ' no-anim' : '') +
        (className ? ' ' + className : '')
      }
    >
      <div
        className="collapsible-inner"
        inert={collapsing || undefined}
        aria-hidden={collapsing || undefined}
      >
        {children}
      </div>
    </div>
  )
}
export function Modal({
  title,
  close,
  className,
  bare = false,
  children,
}: {
  title: string
  close?: () => void
  className?: string
  bare?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(true)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  function handleOpenChange(next: boolean) {
    if (next) return
    setOpen(false)
    if (!close) return
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(
      () => close(),
      motionDuration(MOTION.exitShort, 80),
    )
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className={className}>
        {bare ? (
          <>
            <DialogTitle className="sr-only">{title}</DialogTitle>
            {children}
          </>
        ) : (
          <div className="modal-inner">
            <div className="panel-title">
              <DialogTitle>{title}</DialogTitle>
              {close && (
                <DialogClose asChild>
                  <Button size="icon" variant="ghost" aria-label="关闭">
                    <X />
                  </Button>
                </DialogClose>
              )}
            </div>
            {children}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
export const localZone =
  Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
export function message(e: unknown) {
  return e instanceof Error ? e.message : '操作失败，请重试'
}
