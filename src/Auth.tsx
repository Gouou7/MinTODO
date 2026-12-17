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
  Languages,
  LogIn,
  UserRoundPlus,
  Users,
} from 'lucide-react'
import { api, derivedSecret, pendingCounts, type User } from './cache'
import { message } from './components/Common'
import { UserAvatar } from './components/UserAvatar'
import { authT, useLanguage, type AuthMessageKey, type LanguagePreference } from './lib/i18n'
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
  const { preference: language, locale, setPreference: setLanguage } = useLanguage()
  const [pendingMap, setPendingMap] = useState<Record<string, number>>({})
  const t = (key: AuthMessageKey, values?: Record<string, string | number>) =>
    authT(locale, key, values)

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
        ? t('auth.heading.chooser')
        : mode === 'recover'
          ? t('auth.heading.recover')
          : mode === 'activate'
            ? t('auth.heading.activate')
            : state.bootstrap
              ? t('auth.heading.bootstrap')
              : t('auth.heading.register')

  const submitLabel =
    mode === 'login'
      ? t('auth.submit.login')
      : mode === 'recover'
        ? t('auth.submit.recover')
        : mode === 'activate'
          ? t('auth.submit.activate')
          : state.bootstrap
            ? t('auth.submit.bootstrap')
            : t('auth.submit.register')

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

  const languagePicker = (
    <Select
      value={language}
      onValueChange={(v) => setLanguage(v as LanguagePreference)}
    >
      <SelectTrigger
        aria-label={t('language.selector')}
        size="sm"
        className="auth-lang-select"
      >
        <span className="auth-lang-trigger-inner">
          <Languages size={14} className="auth-lang-icon" aria-hidden="true" />
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent align="end">
        <SelectGroup>
          <SelectItem value="system">{t('language.system')}</SelectItem>
          <SelectItem value="zh-CN">简体中文</SelectItem>
          <SelectItem value="zh-TW">繁體中文</SelectItem>
          <SelectItem value="en">English</SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
  )

  if (mode === 'chooser') {
    return (
      <main className="auth-shell">
        <section className="auth-card auth-chooser-card view-transition" aria-busy={busy}>
          <div className="auth-card-top">
            <div />
            {languagePicker}
          </div>
          <div className="auth-brand-header">
            <img className="auth-brand-mark" src="/icon_freeform.svg" alt="" width={58} height={58} draggable={false} />
            <h1>{heading}</h1>
            <p className="auth-subcopy">{t('auth.chooser.subcopy')}</p>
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
                  <UserAvatar user={a} className="account-picker-avatar" />
                  <span className="account-picker-meta">
                    <strong>{label}</strong>
                    <small className={pending > 0 ? 'is-pending' : ''}>
                      @{a.username} · {a.role === 'admin' ? t('auth.role.admin') : t('auth.role.member')}
                      {pending > 0 ? ` · ${t('auth.pendingCount', { count: pending })}` : ` · ${t('auth.offlineReady')}`}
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
              {t('auth.chooser.other')}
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
              {t('auth.back')}
            </button>
          ) : (
            <div />
          )}
          {languagePicker}
        </div>

        <div className="auth-brand-header">
          <img className="auth-brand-mark" src="/icon_freeform.svg" alt="" width={60} height={60} draggable={false} />
          <h1>{heading}</h1>
          {mode === 'register' && state.bootstrap && (
            <p className="auth-guidance">{t('auth.guidance.bootstrap')}</p>
          )}
          {mode === 'activate' && !state.allowRegistration && !state.bootstrap && (
            <p className="auth-guidance is-warning">
              <Info size={14} />
              <span>{t('auth.guidance.activate')}</span>
            </p>
          )}
          {mode === 'recover' && (
            <p className="auth-guidance">{t('auth.guidance.recover')}</p>
          )}
        </div>

        <form onSubmit={submit} className="fields auth-form view-transition" key={mode}>
          <label>
            {t('auth.field.username')}
            <FormInput
              name="username"
              required
              autoComplete="username"
              maxLength={64}
            />
          </label>

          {mode === 'register' && !state.bootstrap && (
            <label>
              {t('auth.field.displayName')}
              <FormInput
                name="displayName"
                maxLength={64}
                placeholder={t('auth.field.displayNamePlaceholder')}
              />
            </label>
          )}

          {mode === 'activate' && (
            <label>
              {t('auth.field.invite')}
              <FormInput
                name="invite"
                required
                autoCapitalize="none"
                spellCheck={false}
                placeholder={t('auth.field.invitePlaceholder')}
              />
            </label>
          )}

          {mode === 'recover' && (
            <label>
              {t('auth.field.recovery')}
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
            {mode === 'recover' ? t('auth.field.newPassword') : t('auth.field.password')}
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
                aria-label={showPassword ? t('auth.password.hide') : t('auth.password.show')}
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
              <span>{t('auth.remember')}</span>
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
            <span>{busy ? t('auth.submit.busy') : submitLabel}</span>
          </Button>
        </form>

        {offline && (
          <p role="status" className="auth-offline-note">
            {t('auth.offlineNote')}
          </p>
        )}

        {!state.bootstrap && (
          <div className="auth-secondary-links">
            {mode === 'login' && (
              <>
                <button type="button" onClick={openRegistration}>
                  <UserRoundPlus size={15} />
                  <span>{t('auth.link.register')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErr('')
                    setMode('recover')
                  }}
                >
                  <KeyRound size={15} />
                  <span>{t('auth.link.forgot')}</span>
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
                <span>{t('auth.link.useInvite')}</span>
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
                <span>{t('auth.link.publicRegister')}</span>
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
                <span>{t('auth.link.switchAccount', { count: state.accounts.length })}</span>
              </button>
            )}
          </div>
        )}
      </section>
    </main>
  )
}
