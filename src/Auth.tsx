import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  BadgeCheck,
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  LogIn,
  UserRoundPlus,
  Users,
} from 'lucide-react'
import { api, derivedSecret, pendingCounts, type User } from './cache'
import { applyTheme, getTheme, message, type Theme } from './components/Common'
import { Button } from './components/ui/button'
import { Input as FormInput } from './components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './components/ui/select'

export type AuthState = {
  bootstrap: boolean
  allowRegistration: boolean
  user: User | null
  remembered: boolean
  accounts: User[]
}

type Mode = 'login' | 'register' | 'activate' | 'recover' | 'chooser'

export function Auth({
  state,
  select,
  resumeAccount,
  offline,
  initialMode,
}: {
  state: AuthState
  select: (u: User, remember: boolean, recovery?: string) => void
  resumeAccount: (account: User) => Promise<void>
  offline: boolean
  initialMode?: 'login' | 'chooser'
}) {
  const defaultMode: Mode = state.bootstrap
    ? 'register'
    : initialMode === 'chooser' && state.accounts.length > 0
      ? 'chooser'
      : 'login'

  const [mode, setMode] = useState<Mode>(defaultMode)
  const [remember, setRemember] = useState(true)
  const [showPassword, setShowPassword] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [theme, setTheme] = useState<Theme>(() => getTheme())
  const [pendingMap, setPendingMap] = useState<Record<string, number>>({})

  useEffect(() => {
    if (!state.accounts.length) return
    void pendingCounts(state.accounts.map((a) => a.id))
      .then(setPendingMap)
      .catch(() => {})
  }, [state.accounts])

  const heading =
    mode === 'login'
      ? 'MinTODO'
      : mode === 'chooser'
        ? '切换账号'
        : mode === 'recover'
          ? '重置密码'
          : mode === 'activate'
            ? '激活账号'
            : state.bootstrap
              ? '创建管理员账号'
              : '注册账号'

  const submitLabel =
    mode === 'login'
      ? '登录'
      : mode === 'recover'
        ? '重置密码'
        : mode === 'activate'
          ? '激活并创建账号'
          : state.bootstrap
            ? '创建管理员账号'
            : '创建账号'

  function handleThemeChange(next: Theme) {
    setTheme(next)
    applyTheme(next)
  }

  function openRegistration() {
    setErr('')
    setShowPassword(false)
    setMode(state.bootstrap || state.allowRegistration ? 'register' : 'activate')
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const username = String(f.get('username') ?? '').trim()
    const password = String(f.get('password') ?? '')
    const displayName = String(f.get('displayName') ?? '').trim()
    const endpoint = mode === 'activate' ? 'register' : mode
    setBusy(true)
    setErr('')
    try {
      const secret = await derivedSecret(username, password)
      const result = await api('/auth/' + endpoint, 'POST', {
        username,
        displayName: displayName || undefined,
        secret,
        remember,
        invite: f.get('invite') ? String(f.get('invite')).trim() : undefined,
        recovery: f.get('recovery') ? String(f.get('recovery')).trim() : undefined,
      })
      select(result.user, remember, result.recovery)
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy(false)
    }
  }

  async function chooseRemembered(account: User) {
    setBusy(true)
    setErr('')
    try {
      await resumeAccount(account)
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy(false)
    }
  }

  const themePicker = (
    <Select
      value={theme}
      onValueChange={(v) => handleThemeChange(v as Theme)}
    >
      <SelectTrigger aria-label="外观主题" size="sm" className="auth-theme-select">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        <SelectGroup>
          <SelectItem value="system">跟随系统</SelectItem>
          <SelectItem value="light">浅色</SelectItem>
          <SelectItem value="dark">深色</SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
  )

  if (mode === 'chooser') {
    return (
      <main className="auth-shell">
        <section className="auth-card auth-chooser-card" aria-busy={busy}>
          <div className="auth-card-top">
            <div />
            {themePicker}
          </div>
          <div className="auth-brand-header">
            <img className="auth-brand-mark" src="/icon.svg" alt="" width={58} height={58} />
            <h1>{heading}</h1>
            <p className="auth-subcopy">选择此设备已记住的账号快速进入工作区</p>
          </div>
          <div className="account-picker-list">
            {state.accounts.map((a) => {
              const label = a.displayName || a.username
              const pending = pendingMap[a.id] ?? 0
              return (
                <button
                  type="button"
                  className="account-picker-row"
                  key={a.id}
                  disabled={busy}
                  onClick={() => void chooseRemembered(a)}
                >
                  <span className="account-picker-avatar">
                    {label.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="account-picker-meta">
                    <strong>{label}</strong>
                    <small className={pending > 0 ? 'is-pending' : ''}>
                      @{a.username} · {a.role === 'admin' ? '管理员' : '个人账号'}
                      {pending > 0 ? ` · ${pending} 项待同步` : ' · 离线可用'}
                    </small>
                  </span>
                  <ChevronRight size={15} className="account-picker-arrow" />
                </button>
              )
            })}
          </div>
          {err && (
            <p role="alert" className="error">
              {err}
            </p>
          )}
          <div className="auth-chooser-actions">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setErr('')
                setMode('login')
              }}
            >
              <UserRoundPlus size={15} />
              登录其他账号
            </Button>
          </div>
        </section>
      </main>
    )
  }

  return (
    <main className="auth-shell">
      <section className="auth-card" aria-busy={busy}>
        <div className="auth-card-top">
          {mode !== 'login' && !state.bootstrap ? (
            <button
              type="button"
              className="auth-back-pill"
              disabled={busy}
              onClick={() => {
                setErr('')
                setMode('login')
              }}
            >
              <ArrowLeft size={14} />
              返回登录
            </button>
          ) : (
            <div />
          )}
          {themePicker}
        </div>

        <div className="auth-brand-header">
          <img className="auth-brand-mark" src="/icon.svg" alt="" width={60} height={60} />
          <h1>{heading}</h1>
          {mode === 'register' && state.bootstrap && (
            <p className="auth-guidance">首次使用，请为这个工作区创建管理员账号。</p>
          )}
          {mode === 'activate' && !state.allowRegistration && !state.bootstrap && (
            <p className="auth-guidance is-warning">
              <Info size={14} />
              <span>当前未开放公开注册，请使用管理员生成的激活码。</span>
            </p>
          )}
          {mode === 'recover' && (
            <p className="auth-guidance">输入账号与恢复密钥以设置新密码。</p>
          )}
        </div>

        <form onSubmit={submit} className="fields auth-form" key={mode}>
          <label>
            用户名
            <FormInput
              name="username"
              required
              autoComplete="username"
              maxLength={64}
            />
          </label>

          {mode === 'register' && !state.bootstrap && (
            <label>
              显示名称（可选）
              <FormInput name="displayName" maxLength={64} placeholder="用于界面展示" />
            </label>
          )}

          {mode === 'activate' && (
            <label>
              激活码
              <FormInput
                name="invite"
                required
                autoCapitalize="none"
                spellCheck={false}
                placeholder="输入管理员提供的激活码"
              />
            </label>
          )}

          {mode === 'recover' && (
            <label>
              恢复密钥
              <FormInput
                name="recovery"
                required
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </label>
          )}

          <label>
            {mode === 'recover' ? '新密码' : '密码'}
            <div className="auth-password-wrap">
              <FormInput
                name="password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={mode === 'login' ? 1 : 8}
                autoComplete={
                  mode === 'login' ? 'current-password' : 'new-password'
                }
              />
              <button
                type="button"
                className="auth-password-toggle"
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? <Eye size={16} /> : <EyeOff size={16} />}
              </button>
            </div>
          </label>

          {mode === 'login' && (
            <label className="auth-remember-row">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />
              <span className={'auth-checkbox-box' + (remember ? ' is-checked' : '')} aria-hidden="true">
                {remember && <Check size={12} strokeWidth={3} />}
              </span>
              <span>记住此设备</span>
            </label>
          )}

          {err && (
            <p role="alert" className="error">
              {err}
            </p>
          )}

          <Button className="auth-submit-btn" disabled={busy || offline}>
            {mode === 'login' && <LogIn size={16} />}
            {mode === 'register' && !state.bootstrap && <UserRoundPlus size={16} />}
            {mode === 'activate' && <BadgeCheck size={16} />}
            {mode === 'recover' && <KeyRound size={16} />}
            <span>{busy ? '正在验证…' : submitLabel}</span>
          </Button>
        </form>

        {offline && (
          <p role="status" className="auth-offline-note">
            连接服务器后可登录新账号。
          </p>
        )}

        {!state.bootstrap && (
          <div className="auth-secondary-links">
            {mode === 'login' && (
              <>
                <button type="button" onClick={openRegistration}>
                  <UserRoundPlus size={15} />
                  <span>注册</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErr('')
                    setMode('recover')
                  }}
                >
                  <KeyRound size={15} />
                  <span>忘记密码</span>
                </button>
              </>
            )}
            {mode === 'register' && state.allowRegistration && (
              <button
                type="button"
                onClick={() => {
                  setErr('')
                  setMode('activate')
                }}
              >
                <BadgeCheck size={15} />
                <span>使用激活码</span>
              </button>
            )}
            {mode === 'activate' && state.allowRegistration && (
              <button
                type="button"
                onClick={() => {
                  setErr('')
                  setMode('register')
                }}
              >
                <UserRoundPlus size={15} />
                <span>普通注册</span>
              </button>
            )}
            {mode === 'login' && state.accounts.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setErr('')
                  setMode('chooser')
                }}
              >
                <Users size={15} />
                <span>切换账号（{state.accounts.length}）</span>
              </button>
            )}
          </div>
        )}
      </section>
    </main>
  )
}
