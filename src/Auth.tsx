import { startAuthentication } from '@simplewebauthn/browser'
import type { TotpSetup } from '../shared/security'
import { useEffect, useState, type ReactNode } from 'react'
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
import { ScrollArea } from './components/ScrollArea'
import { FactorField, SecretDisplay, TotpEnrollment, webAuthnAvailable, webAuthnMessage, type AssertionOptions } from './components/SecurityFields'
import { UserAvatar } from './components/UserAvatar'
import { authT, useLanguage, useT, type AuthMessageKey, type LanguagePreference } from './lib/i18n'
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

function AuthShell({ children, label }: { children: ReactNode; label: string }) {
  return (
    <main className="auth-shell">
      <ScrollArea label={label} viewportProps={{ className: 'auth-viewport' }}>
        {children}
      </ScrollArea>
    </main>
  )
}

export type AuthState = {
  bootstrap: boolean
  allowRegistration: boolean
  user: User | null
  remembered: boolean
  accounts: User[]
}

type Mode = 'login' | 'register' | 'activate' | 'recover' | 'chooser' | 'totp' | 'passkey' | 'reset' | 'complete'
export type AuthDestination = 'onboarding' | 'recovery'
type Recovery = { ticket: string; username: string; totpAvailable: boolean }

export function Auth({
  state,
  select,
  resumeAccount,
  offline,
  initialMode,
}: {
  state: AuthState
  select: (u: User, remember: boolean, destination?: AuthDestination) => void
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
  const ui = useT()
  const [loginTicket, setLoginTicket] = useState('')
  const [assertion, setAssertion] = useState<AssertionOptions>()
  const [recovery, setRecovery] = useState<Recovery>()
  const [totp, setTotp] = useState<'replace' | 'disable'>()
  const [enrollment, setEnrollment] = useState<TotpSetup>()
  const [complete, setComplete] = useState<{ username: string; codes?: string[] }>()
  const [rotate, setRotate] = useState(false)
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
    mode === 'totp' ? ui('两步验证')
    : mode === 'passkey' ? ui('通行密钥登录')
    : mode === 'reset' ? ui('重设密码与两步验证')
    : mode === 'complete' ? ui('账号已恢复')
    : mode === 'login'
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
    mode === 'recover' ? ui('验证恢复密钥')
    : mode === 'reset' ? ui('恢复账号')
    : mode === 'totp' ? ui('验证并登录')
    : mode === 'login'
      ? t('auth.submit.login')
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

  function finishLogin(user: User, registering = false) {
    select(user, remember, registering ? 'onboarding' : rotate && user.username === complete?.username ? 'recovery' : undefined)
  }

  function backToLogin() {
    setErr('')
    setLoginTicket('')
    setAssertion(undefined)
    setRecovery(undefined)
    setEnrollment(undefined)
    setTotp(undefined)
    setMode('login')
  }

  async function run(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setErr('')
    try { await work() }
    catch (e) { setErr(webAuthnMessage(e)) }
    finally { setBusy(false) }
  }

  function preparePasskey() {
    setMode('passkey')
    void run(async () => setAssertion(await api<AssertionOptions>('/auth/passkeys/options', 'POST', { remember })))
  }

  function usePasskey() {
    if (!assertion) return preparePasskey()
    void run(async () => {
      const response = await startAuthentication({ optionsJSON: assertion.options })
      const result = await api<{ user: User }>('/auth/passkeys/verify', 'POST', { ticket: assertion.ticket, response })
      finishLogin(result.user)
    })
  }

  function chooseEnrollment() {
    setTotp('replace')
    if (recovery && !enrollment)
      void run(async () => setEnrollment(await api<TotpSetup>('/auth/recovery/totp', 'POST', { ticket: recovery.ticket })))
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const username = String(f.get('username') ?? '').trim()
    const password = String(f.get('password') ?? '')
    void run(async () => {
      if (mode === 'totp') {
        const result = await api<{ user: User }>('/auth/login/totp', 'POST', { ticket: loginTicket, code: f.get('code') })
        finishLogin(result.user)
      } else if (mode === 'recover') {
        const result = await api<Recovery>('/auth/recovery/start', 'POST', { username, recovery: f.get('recovery') })
        setRecovery(result)
        setMode('reset')
      } else if (mode === 'reset') {
        if (!recovery || !totp) return
        const result = await api<{ codes?: string[] }>('/auth/recovery/finish', 'POST', {
          ticket: recovery.ticket, totp, newSecret: await derivedSecret(recovery.username, password),
          enrollment: totp === 'replace' && enrollment ? { setup: enrollment.setup, code: f.get('code') } : undefined,
        })
        setComplete({ username: recovery.username, codes: result.codes })
        setRecovery(undefined)
        setEnrollment(undefined)
        setMode('complete')
      } else {
        const registering = mode === 'activate' || mode === 'register'
        const result = await api<{ user?: User; ticket?: string }>('/auth/' + (registering ? 'register' : 'login'), 'POST', {
          username, secret: await derivedSecret(username, password), remember,
          displayName: String(f.get('displayName') ?? '').trim() || undefined,
          invite: f.get('invite') ? String(f.get('invite')).trim() : undefined,
        })
        if (result.ticket) {
          setLoginTicket(result.ticket)
          setMode('totp')
        } else if (result.user) finishLogin(result.user, registering)
      }
    })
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
      <AuthShell label={heading}>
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
      </AuthShell>
    )
  }

  return (
    <AuthShell label={heading}>
      <section className="auth-card" aria-busy={busy}>
        <div className="auth-card-top">
          {mode !== 'login' && mode !== 'complete' && !state.bootstrap ? (
            <button
              type="button"
              className="auth-back-pill"
              disabled={busy}
              onClick={backToLogin}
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

        {mode === 'complete' && complete ? (
          <div className="security-flow">
            <p>{ui('已重设密码。')}</p>
            <p>{ui(complete.codes ? '已绑定新验证器并生成新备用码。' : '已关闭两步验证。')}</p>
            <p>{ui('旧通行密钥、验证器、备用码、所有登录会话、记住设备授权、推送和应用连接均已作废。')}</p>
            <p>{ui('恢复密钥仍有效。你可以在重新登录后添加通行密钥。')}</p>
            {complete.codes && <SecretDisplay value={complete.codes.join('\n')} filename="MinTODO-backup-codes.txt" label="备用码" />}
            <div className="settings-inline-actions">
              <Button onClick={() => { setRotate(false); backToLogin() }}>{ui('登录')}</Button>
              <Button variant="secondary" onClick={() => { setRotate(true); backToLogin() }}>{ui('重新生成恢复密钥')}</Button>
            </div>
          </div>
        ) : mode === 'passkey' ? (
          <div className="fields auth-form">
            {err && <p role="alert" className="error">{ui(err)}</p>}
            <Button type="button" disabled={busy || offline} onClick={usePasskey}>
              <KeyRound data-icon="inline-start" />
              {ui(busy ? '请稍候…' : assertion ? '验证通行密钥' : '重试')}
            </Button>
          </div>
        ) : (
        <form onSubmit={submit} className="fields auth-form view-transition" key={mode}>
          {mode !== 'totp' && mode !== 'reset' && <label>
            {t('auth.field.username')}
            <FormInput
              name="username"
              defaultValue={mode === 'login' ? complete?.username : undefined}
              required
              autoComplete="username"
              maxLength={64}
            />
          </label>}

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
                type="password"
                required
                maxLength={200}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </label>
          )}

          {mode === 'totp' && <FactorField />}
          {mode !== 'recover' && mode !== 'totp' && <label>
            {mode === 'reset' ? t('auth.field.newPassword') : t('auth.field.password')}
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
          </label>}

          {mode === 'reset' && recovery && (
            <fieldset className="security-choices" disabled={busy}>
              <legend>{ui('两步验证')}</legend>
              <label className="check-label"><input type="radio" name="totp" checked={totp === 'replace'} disabled={!recovery.totpAvailable}
                onChange={chooseEnrollment} /><span>{ui('绑定新验证器')}</span></label>
              <label className="check-label"><input type="radio" name="totp" checked={totp === 'disable'}
                onChange={() => setTotp('disable')} /><span>{ui('暂时关闭两步验证')}</span></label>
              {totp === 'replace' && enrollment && <TotpEnrollment setup={enrollment} />}
              {totp === 'replace' && !enrollment && !busy && (
                <Button type="button" variant="secondary" onClick={chooseEnrollment}>{ui('重试')}</Button>
              )}
              <p className="muted">{ui('恢复将作废现有通行密钥、已登录设备和应用连接。')}</p>
            </fieldset>
          )}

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
              {ui(err)}
            </p>
          )}

          <Button type="submit" className={mode === 'login' ? undefined : 'auth-submit-btn'}
            disabled={busy || offline || (mode === 'reset' && (!totp || (totp === 'replace' && !enrollment)))}>
            {mode === 'login' && <LogIn data-icon="inline-start" />}
            {mode === 'register' && !state.bootstrap && <UserRoundPlus size={16} />}
            {mode === 'activate' && <BadgeCheck size={16} />}
            {mode === 'recover' && <KeyRound size={16} />}
            <span>{busy ? t('auth.submit.busy') : submitLabel}</span>
          </Button>
          {mode === 'login' && webAuthnAvailable() && (
            <Button type="button" variant="secondary" disabled={busy || offline} onClick={preparePasskey}>
              <KeyRound data-icon="inline-start" />{ui('通行密钥登录')}
            </Button>
          )}
        </form>
        )}

        {offline && (
          <p role="status" className="auth-offline-note">
            {t('auth.offlineNote')}
          </p>
        )}

        {!state.bootstrap && (mode === 'login' || mode === 'register' || mode === 'activate') && (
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
                  <span>{t('auth.link.recover')}</span>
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
    </AuthShell>
  )
}
