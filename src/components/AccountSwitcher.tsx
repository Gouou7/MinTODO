import { useEffect, useState } from 'react'
import { UserRoundPlus, Users } from 'lucide-react'
import type { User } from '../cache'
import { UserAvatar } from './UserAvatar'
import { Button } from './ui/button'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

export function SidebarAccountSwitcher({
  current,
  accounts,
  onSwitch,
  onLoginOther,
  busy = false,
  dismissOn = false,
}: {
  current: User
  accounts: User[]
  onSwitch: (account: User) => Promise<void>
  onLoginOther: () => Promise<void>
  busy?: boolean
  dismissOn?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (dismissOn) setOpen(false)
  }, [dismissOn])
  const merged: User[] = [
    current,
    ...accounts.filter((a) => a.id !== current.id),
  ]

  async function choose(account: User) {
    if (account.id === current.id) {
      setOpen(false)
      return
    }
    setError('')
    try {
      await onSwitch(account)
      setOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : '切换账号失败')
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setError('')
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              aria-label="切换账号"
              disabled={busy}
            >
              <Users />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>切换账号</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        className="account-switch-popover"
      >
        <div className="account-switch-header">
          <strong>切换账号</strong>
        </div>
        <div className="account-switch-list">
          {merged.map((account) => {
            const isCurrent = account.id === current.id
            const label = account.displayName || account.username
            return (
              <button
                key={account.id}
                type="button"
                className={
                  'account-switch-row' + (isCurrent ? ' is-current' : '')
                }
                aria-current={isCurrent ? 'true' : undefined}
                disabled={busy}
                onClick={() => void choose(account)}
              >
                <UserAvatar user={account} className={'account-mini-avatar' + (isCurrent ? ' is-current' : '')} />
                <span className="account-switch-name">{label}</span>
                {isCurrent && <span className="account-current-pill">当前</span>}
              </button>
            )
          })}
        </div>
        {error && (
          <p className="error account-switch-error" role="alert">
            {error}
          </p>
        )}
        <button
          type="button"
          className="account-switch-add"
          disabled={busy}
          onClick={() => {
            setOpen(false)
            void onLoginOther()
          }}
        >
          <UserRoundPlus size={15} />
          <span>登录其他账号</span>
        </button>
      </PopoverContent>
    </Popover>
  )
}
