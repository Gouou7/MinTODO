import { Dialog, DialogTitle, DialogContent, DialogClose } from './ui/dialog'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { AlertTriangle, Trash2, X } from 'lucide-react'
import { Button } from './ui/button'
import { MOTION, motionDuration } from '../lib/motion'

const PIE_RADIUS = 3.6
const PIE_CIRCUMFERENCE = 2 * Math.PI * PIE_RADIUS
const BURST_ANGLES = [-35, 0, 35, 145, 180, 215] as const
export function Brand() {
  return (
    <div className="brand">
      <svg
        className="brand-mark"
        viewBox="0 0 1024 1024"
        width="32"
        height="32"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="brand-check-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#64D787" />
            <stop offset="100%" stopColor="#00C387" />
          </linearGradient>
        </defs>
        <g transform="translate(145, 227)">
          <path
            d="M110.51 264.59L256.68 407.95C265.25 416.35 273.49 416.05 281.42 407.04L620.2 22.06C643.92 -4.89 684.99 -7.52 711.94 16.2C738.89 39.92 741.52 80.99 717.8 107.94L321.8 557.94C310.01 571.34 293.23 579.3 275.39 579.96C257.55 580.61 240.23 573.91 227.49 561.41L19.49 357.41C-6.14 332.28 -6.54 291.12 18.59 265.49C43.72 239.86 84.88 239.46 110.51 264.59Z"
            fill="url(#brand-check-grad)"
          />
        </g>
      </svg>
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
function syncThemeColorMeta(theme: Theme) {
  if (typeof document === 'undefined') return
  const dark =
    theme === 'dark' ||
    (theme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches)
  const color = dark ? '#1e1e1e' : '#f0f0f0'
  document
    .querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
    .forEach((meta) => {
      meta.content = color
    })
}

let themeMediaCleanup: (() => void) | null = null

export function applyTheme(theme: Theme) {
  try {
    if (theme === 'system') localStorage.removeItem(themeKey)
    else localStorage.setItem(themeKey, theme)
  } catch {
    // ignore storage errors
  }
  if (theme === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
  syncThemeColorMeta(theme)
  themeMediaCleanup?.()
  themeMediaCleanup = null
  if (theme === 'system' && typeof window !== 'undefined') {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => syncThemeColorMeta('system')
    mq.addEventListener('change', onChange)
    themeMediaCleanup = () => mq.removeEventListener('change', onChange)
  }
}
export function Ring({
  percent,
  complete = percent === 100,
  hasSubtasks,
  onClick,
  label,
  large = false,
  hidden = false,
}: {
  percent: number
  complete?: boolean
  hasSubtasks: boolean
  onClick?: () => void
  label: string
  large?: boolean
  hidden?: boolean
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
        (hidden ? ' is-hidden' : '') +
        (phase === 'pop' ? ' is-popping' : '') +
        (phase === 'reopen' ? ' is-reopening' : '')
      }
      aria-label={label}
      title={label}
      aria-hidden={hidden || undefined}
      tabIndex={hidden ? -1 : undefined}
      aria-pressed={complete ? 'true' : fill > 0 ? 'mixed' : 'false'}
      onClick={hidden ? undefined : onClick}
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
  initialFocusRef,
  restoreFocusRef,
  children,
}: {
  title: string
  close?: () => void
  className?: string
  bare?: boolean
  initialFocusRef?: RefObject<HTMLElement | null>
  restoreFocusRef?: RefObject<HTMLElement | null>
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
    if (next || !close) return
    setOpen(false)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(
      () => close(),
      motionDuration(MOTION.exitShort, 80),
    )
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className={className}
        onOpenAutoFocus={event => {
          if (!initialFocusRef?.current) return
          event.preventDefault()
          initialFocusRef.current.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={event => {
          if (!restoreFocusRef?.current) return
          event.preventDefault()
          restoreFocusRef.current.focus({ preventScroll: true })
        }}
      >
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

export function DangerConfirmContent({
  title,
  description,
  banner,
  error,
  icon,
  cancelLabel = '取消',
  confirmLabel = '确认删除',
  busy = false,
  onCancel,
  onConfirm,
  titleNode,
  descriptionNode,
  footer,
}: {
  title?: string
  description?: string
  banner?: string
  error?: string | null
  icon?: ReactNode
  cancelLabel?: string
  confirmLabel?: string
  busy?: boolean
  onCancel?: () => void
  onConfirm?: () => void
  titleNode?: ReactNode
  descriptionNode?: ReactNode
  footer?: ReactNode
}) {
  return (
    <div className="confirm-dialog">
      <div className="confirm-dialog-head">
        <div className="confirm-dialog-icon" aria-hidden="true">
          {icon ?? <Trash2 size={18} />}
        </div>
        <div className="confirm-dialog-copy">
          {titleNode ?? <h3 className="confirm-dialog-title">{title}</h3>}
          {descriptionNode ?? <p className="confirm-dialog-desc">{description}</p>}
        </div>
      </div>
      {banner && (
        <div className="confirm-dialog-banner">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{banner}</span>
        </div>
      )}
      {error && <p className="confirm-dialog-error" role="alert">{error}</p>}
      <div className="confirm-dialog-actions">
        {footer ?? (
          <>
            <Button
              type="button"
              className="confirm-dialog-cancel"
              variant="ghost"
              disabled={busy}
              onClick={onCancel}
            >
              {cancelLabel}
            </Button>
            <Button
              type="button"
              className="confirm-dialog-submit"
              variant="dangerSolid"
              disabled={busy}
              onClick={onConfirm}
            >
              {confirmLabel}
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

export function DangerConfirmModal({
  title,
  description,
  banner,
  error,
  cancelLabel = '取消',
  confirmLabel = '确认删除',
  busy = false,
  close,
  onConfirm,
}: {
  title: string
  description: string
  banner?: string
  error?: string | null
  cancelLabel?: string
  confirmLabel?: string
  busy?: boolean
  close: () => void
  onConfirm: () => void
}) {
  return (
    <Modal title={title} close={close} bare className="confirm-dialog-modal">
      <DangerConfirmContent
        title={title}
        description={description}
        banner={banner}
        error={error}
        cancelLabel={cancelLabel}
        confirmLabel={confirmLabel}
        busy={busy}
        onCancel={close}
        onConfirm={onConfirm}
      />
    </Modal>
  )
}
export function useRetainedText(value: string, delay = MOTION.short): string {
  const [cached, setCached] = useState(value)
  useEffect(() => {
    if (value) {
      setCached(value)
      return
    }
    if (!cached) return
    const timer = window.setTimeout(() => setCached(''), delay)
    return () => window.clearTimeout(timer)
  }, [value, cached, delay])
  return value || cached
}

export function CollapseReveal({
  open,
  position = 'top',
  gap = 16,
  children,
}: {
  open: boolean
  position?: 'top' | 'flow'
  gap?: number
  children: ReactNode
}) {
  return (
    <div
      className={
        'collapse-reveal' +
        (position === 'flow' ? ' is-flow' : '') +
        (open ? ' is-open' : '')
      }
      style={{ '--collapse-gap': `${gap}px` } as CSSProperties}
      aria-hidden={!open || undefined}
    >
      <div className="collapse-reveal-inner">{children}</div>
    </div>
  )
}

export const localZone =
  Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
export function message(e: unknown) {
  return e instanceof Error ? e.message : '操作失败，请重试'
}
