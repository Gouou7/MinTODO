import { useRef, useState, type FormEvent } from 'react'
import { api, derivedSecret, type User } from '../cache'
import { CollapseReveal, message, Modal, useRetainedText } from './Common'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { UserAvatar } from './UserAvatar'

async function prepareAvatar(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
    throw new Error('请选择 PNG、JPEG 或 WebP 图片')
  if (file.size > 5 * 1024 * 1024) throw new Error('图片大小不能超过 5 MB')
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('无法读取这张图片')
  })
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 128
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法处理头像图片')
    const size = Math.min(image.width, image.height)
    ctx.drawImage(image, (image.width - size) / 2, (image.height - size) / 2, size, size, 0, 0, 128, 128)
    return canvas.toDataURL()
  } finally {
    image.close()
  }
}

export function EditProfileDialog({
  user,
  close,
  onSaved,
}: {
  user: User
  close: () => void
  onSaved: (profile: User) => void
}) {
  const [username, setUsername] = useState(user.username)
  const initialName = user.displayName ?? ''
  const initialAvatar = user.avatar ?? null
  const [displayName, setDisplayName] = useState(initialName)
  const [avatar, setAvatar] = useState(initialAvatar)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const displayedError = useRetainedText(error)
  const fileInput = useRef<HTMLInputElement>(null)
  const newUsername = username.trim()
  const newDisplayName = displayName.trim()
  const renaming = newUsername !== user.username
  const changed = renaming || newDisplayName !== initialName || avatar !== initialAvatar

  async function selectAvatar(file: File) {
    setError('')
    setBusy(true)
    try {
      setAvatar(await prepareAvatar(file))
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !changed) return
    setError('')
    if (!/^[\p{L}\p{N}_.-]{1,64}$/u.test(newUsername)) {
      setError('用户名可使用文字、数字、点、下划线或短横线')
      return
    }
    setBusy(true)
    try {
      let credentials
      if (renaming) {
        const [currentSecret, newSecret] = await Promise.all([
          derivedSecret(user.username, password),
          derivedSecret(newUsername, password),
        ])
        credentials = { username: newUsername, currentSecret, newSecret }
      }
      const result = await api<{ user: User }>('/account/profile', 'PATCH', {
        expectedUsername: user.username,
        displayName: newDisplayName === initialName ? undefined : newDisplayName,
        avatar: avatar === initialAvatar ? undefined : avatar,
        ...credentials,
      }, user.id)
      onSaved(result.user)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="编辑用户信息" close={close} className="profile-edit-modal">
      <form className="profile-edit-form" onSubmit={save}>
        <div className="profile-edit-avatar">
          <UserAvatar user={{ username: newUsername || user.username, displayName, avatar }} className="settings-profile-avatar" />
          <div>
            <span className="profile-edit-label">头像</span>
            <div className="profile-edit-actions">
              <Button type="button" variant="secondary" size="small" disabled={busy} onClick={() => fileInput.current?.click()}>
                {avatar ? '更换头像' : '上传头像'}
              </Button>
              {avatar && (
                <Button type="button" variant="ghost" size="small" disabled={busy} onClick={() => setAvatar(null)}>
                  移除头像
                </Button>
              )}
            </div>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="选择头像图片"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) void selectAvatar(file)
              }}
            />
          </div>
        </div>
        <label className="profile-edit-field">
          <span className="profile-edit-label">用户名</span>
          <Input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
            required maxLength={64} value={username} disabled={busy} onChange={(event) => setUsername(event.target.value)} />
        </label>
        <label className="profile-edit-field">
          <span className="profile-edit-label">显示名称</span>
          <Input name="displayName" autoComplete="nickname" maxLength={64} placeholder="留空时使用用户名"
            value={displayName} disabled={busy} onChange={(event) => setDisplayName(event.target.value)} />
        </label>
        {renaming && (
          <label className="profile-edit-field">
            <span className="profile-edit-label">当前密码</span>
            <Input name="currentPassword" type="password" autoComplete="current-password" required
              value={password} disabled={busy} onChange={(event) => setPassword(event.target.value)} />
            <span className="settings-help">保存后使用新用户名登录。</span>
          </label>
        )}
        <CollapseReveal open={Boolean(error)} position="flow" gap={16}>
          {displayedError && (
            <p className="error" role={error ? 'alert' : undefined}>
              {displayedError}
            </p>
          )}
        </CollapseReveal>
        <div className="profile-edit-actions profile-edit-footer">
          <Button type="button" variant="secondary" onClick={close}>取消</Button>
          <Button type="submit" disabled={busy || !changed}>保存</Button>
        </div>
      </form>
    </Modal>
  )
}
