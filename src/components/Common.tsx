import { Dialog, DialogTitle, DialogContent, DialogClose } from './ui/dialog'
import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from './ui/button'
export function Brand() {
  return (
    <div className="brand">
      <img src="/icon.svg" alt="" width="32" height="32" />
      <span>MinTODO</span>
    </div>
  )
}
export function Ring({
  percent,
  complete = percent === 100,
  onClick,
  label,
  large = false,
}: {
  percent: number
  complete?: boolean
  onClick?: () => void
  label: string
  large?: boolean
}) {
  const fill = complete
    ? 100
    : Math.min(99, Math.max(percent > 0 ? 1 : 0, percent))
  return (
    <button
      type="button"
      className={'ring ' + (large ? 'large-ring' : '')}
      aria-label={label}
      title={label}
      aria-pressed={complete ? 'true' : fill > 0 ? 'mixed' : 'false'}
      onClick={onClick}
    >
      <span className="ring-border">
        <span
          className="ring-fill"
          style={{
            background:
              'conic-gradient(var(--green) ' + fill + '%, transparent 0)',
          }}
        />
      </span>
    </button>
  )
}
export function Modal({
  title,
  close,
  children,
}: {
  title: string
  close?: () => void
  children: ReactNode
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close?.()
      }}
    >
      <DialogContent>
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
      </DialogContent>
    </Dialog>
  )
}
export const localZone =
  Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
export function message(e: unknown) {
  return e instanceof Error ? e.message : '操作失败，请重试'
}
