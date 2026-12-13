// shadcn/ui Dialog primitives, styled with the workspace theme.
import * as DialogPrimitive from '@radix-ui/react-dialog'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'
import { ScrollArea } from '@/components/ScrollArea'
export const Dialog = DialogPrimitive.Root
export const DialogTitle = DialogPrimitive.Title
export const DialogDescription = DialogPrimitive.Description
export const DialogClose = DialogPrimitive.Close
export function DialogHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-1.5', className)}
      {...props}
    />
  )
}
export function DialogContent({
  children,
  className,
  showCloseButton: _showCloseButton,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="dialog-overlay" />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn('modal', className)}
        aria-describedby={undefined}
        {...props}
      >
        <ScrollArea label="弹窗内容" viewportProps={{ className: 'dialog-viewport' }}>
          {children}
        </ScrollArea>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}
