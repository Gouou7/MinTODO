// shadcn/ui Button, adapted to the MinTODO theme and compatible with shadcn primitives.
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export const buttonVariants = cva('button', {
  variants: {
    variant: {
      default: 'primary',
      outline: 'btn-outline',
      ghost: 'ghost',
      danger: 'danger',
      destructive: 'danger',
      dangerSolid: 'danger-solid',
      secondary: 'btn-outline',
      link: 'ghost',
    },
    size: {
      default: '',
      small: 'small',
      sm: 'small',
      lg: '',
      icon: 'icon',
      'icon-sm': 'icon',
    },
  },
  defaultVariants: { variant: 'default', size: 'default' },
})

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Component = asChild ? Slot : 'button'
  return (
    <Component
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}
