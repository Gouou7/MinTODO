import { useState } from 'react'
import type { User } from '../cache'

export function UserAvatar({
  user,
  className,
}: {
  user: Pick<User, 'username' | 'displayName' | 'avatar'>
  className: string
}) {
  const [failedSrc, setFailedSrc] = useState('')
  const initial = Array.from(user.displayName?.trim() || user.username)[0]?.toUpperCase()
  return (
    <span className={`${className} user-avatar`} aria-hidden="true">
      {user.avatar && user.avatar !== failedSrc
        ? <img src={user.avatar} alt="" draggable={false} onError={() => setFailedSrc(user.avatar ?? '')} />
        : initial}
    </span>
  )
}
