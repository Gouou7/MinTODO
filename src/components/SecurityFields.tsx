import { useEffect, useState, type FormEvent } from 'react'
import { startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import { Check, Copy, Download, Eye, EyeOff, KeyRound, LockKeyhole, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { api, derivedSecret, type User } from '../cache'
import { useT } from '../lib/i18n'
import type { SecurityAction, SecurityStatus, TotpSetup } from '../../shared/security'
import { message } from './Common'
import { Button } from './ui/button'
import { Input, Textarea } from './ui/input'

export type AssertionOptions = { options: PublicKeyCredentialRequestOptionsJSON; ticket: string }
export type Verification = { proof: string; method: 'password' | 'passkey'; password?: string }

export function webAuthnAvailable() {
  const { hostname } = window.location
  const ipAddress = hostname.startsWith('[') || /^\d+(?:\.\d+){3}$/.test(hostname)
  return !ipAddress && window.isSecureContext && typeof window.PublicKeyCredential !== 'undefined'
}

export function webAuthnMessage(error: unknown) {
  switch ((error as Error | undefined)?.name) {
    case 'InvalidStateError': return '该设备的通行密钥已经绑定'
    case 'NotAllowedError': return '通行密钥验证失败、超时或已取消'
    case 'ConstraintError':
    case 'NotSupportedError': return '当前设备不支持所需的通行密钥'
    case 'SecurityError': return '此访问地址无法使用该通行密钥'
    case 'AbortError': return '已取消通行密钥操作'
    default: return message(error)
  }
}

export function useSecurityStatus(uid: string) {
  const [status, setStatus] = useState<SecurityStatus>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let alive = true
    api<SecurityStatus>('/account/security', 'GET', undefined, uid).then(data => {
      if (!alive) return
      setStatus(data)
      setError('')
    }).catch(error => {
      if (alive) setError(message(error))
    })
    return () => { alive = false }
  }, [uid, revision])
  return { status, error, refresh: () => { setStatus(undefined); setRevision(n => n + 1) } }
}

export function FactorField({ sixDigits = false }: { sixDigits?: boolean }) {
  const t = useT()
  return (
    <label>
      {t(sixDigits ? '6 位验证码' : '验证码或备用码')}
      <Input name="code" required inputMode={sixDigits ? 'numeric' : 'text'} autoComplete="one-time-code"
        maxLength={sixDigits ? 6 : 64} pattern={sixDigits ? '[0-9]{6}' : undefined} />
    </label>
  )
}

export function SecurityVerification({
  user, action, target, status, onVerified, onCancel,
}: {
  user: User
  action: SecurityAction
  target?: string
  status: SecurityStatus
  onVerified: (value: Verification) => void
  onCancel: () => void
}) {
  const t = useT()
  const [method, setMethod] = useState<'password' | 'passkey'>('password')
  const [assertion, setAssertion] = useState<AssertionOptions>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const canUsePasskey = status.passkeyHere && webAuthnAvailable()

  async function verifyPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password') ?? '')
    setBusy(true)
    setError('')
    try {
      const result = await api<{ proof: string }>('/account/security/verify/password', 'POST', {
        action, target, secret: await derivedSecret(user.username, password), code: form.get('code') ?? undefined,
      }, user.id)
      onVerified({ ...result, method: 'password', password: action === 'profile' ? password : undefined })
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  async function prepare() {
    setMethod('passkey')
    setError('')
    setBusy(true)
    try {
      setAssertion(await api<AssertionOptions>('/account/security/verify/passkey/options', 'POST', { action, target }, user.id))
    } catch (e) {
      setError(webAuthnMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function verifyPasskey() {
    if (!assertion || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await startAuthentication({ optionsJSON: assertion.options })
      const result = await api<{ proof: string }>('/account/security/verify/passkey/finish', 'POST', {
        ticket: assertion.ticket, response,
      }, user.id)
      onVerified({ ...result, method: 'passkey' })
    } catch (e) {
      setError(webAuthnMessage(e))
      setAssertion(undefined)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="security-flow">
      {canUsePasskey && (
        <div className="security-methods" role="group" aria-label={t('验证方式')}>
          <Button size="small" type="button" variant={method === 'password' ? 'secondary' : 'ghost'}
            disabled={busy} aria-pressed={method === 'password'} onClick={() => { setMethod('password'); setError('') }}>
            <LockKeyhole data-icon="inline-start" />{t('密码验证')}
          </Button>
          <Button size="small" type="button" variant={method === 'passkey' ? 'secondary' : 'ghost'}
            disabled={busy} aria-pressed={method === 'passkey'} onClick={() => void prepare()}>
            <KeyRound data-icon="inline-start" />{t('通行密钥验证')}
          </Button>
        </div>
      )}
      {method === 'password' ? (
        <form className="fields" onSubmit={verifyPassword}>
          <label>
            {t('当前密码')}
            <Input name="password" type="password" autoComplete="current-password" required disabled={busy} />
          </label>
          {status.totp && <FactorField />}
          {error && <p className="error" role="alert">{t(error)}</p>}
          <div className="settings-inline-actions">
            <Button type="submit" size="small" disabled={busy}><ShieldCheck data-icon="inline-start" />{t('验证')}</Button>
            <Button type="button" size="small" variant="ghost" onClick={onCancel} disabled={busy}><X data-icon="inline-start" />{t('取消')}</Button>
          </div>
        </form>
      ) : (
        <>
          {error && <p className="error" role="alert">{t(error)}</p>}
          <div className="settings-inline-actions">
            <Button type="button" size="small" disabled={busy} onClick={() => void (assertion ? verifyPasskey() : prepare())}>
              {assertion ? <KeyRound data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}
              {t(busy ? '请稍候…' : assertion ? '验证通行密钥' : '重试')}
            </Button>
            <Button type="button" size="small" variant="ghost" onClick={onCancel} disabled={busy}><X data-icon="inline-start" />{t('取消')}</Button>
          </div>
        </>
      )}
    </div>
  )
}

export function TotpEnrollment({ setup }: { setup: TotpSetup }) {
  const t = useT()
  const [qr, setQr] = useState('')
  const [revealedSetup, setRevealedSetup] = useState<string>()
  const showSecret = revealedSetup === setup.setup
  useEffect(() => {
    let alive = true
    import('qrcode').then(({ toDataURL }) => toDataURL(setup.uri, { width: 160, margin: 2 }))
      .then(url => { if (alive) setQr(url) }).catch(() => {})
    return () => { alive = false }
  }, [setup.uri])
  return (
    <div className="security-flow">
      <p className="muted">{t('用验证器扫描二维码，或手动输入密钥。')}</p>
      {qr && <img className="security-qr" src={qr} width={160} height={160} alt={t('两步验证二维码')} />}
      <Button type="button" variant="secondary" size="small" className="justify-self-center"
        aria-expanded={showSecret} onClick={() => setRevealedSetup(showSecret ? undefined : setup.setup)}>
        {showSecret ? <EyeOff data-icon="inline-start" /> : <Eye data-icon="inline-start" />}
        {t(showSecret ? '隐藏密钥' : '显示密钥')}
      </Button>
      {showSecret && (
        <Input className="code" value={setup.secret} readOnly aria-label={t('验证器密钥')} onFocus={e => e.target.select()} />
      )}
      <FactorField sixDigits />
    </div>
  )
}

export function SecretDisplay({ value, filename, label }: { value: string; filename: string; label: string }) {
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const t = useT()
  return (
    <div className="security-flow security-secret">
      <Textarea className="code resize-none" value={value} readOnly rows={value.includes('\n') ? 5 : 2}
        aria-label={t(label)} onFocus={event => event.target.select()} />
      <div className="settings-inline-actions">
        <Button type="button" variant="secondary" size="small" onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            setCopied(true)
            setError('')
          } catch {
            setError('无法访问剪贴板，请手动复制或下载')
          }
        }}>
          {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
          {t(copied ? '已复制' : '复制')}
        </Button>
        <Button type="button" variant="secondary" size="small" onClick={() => {
          const url = URL.createObjectURL(new Blob([value + '\n'], { type: 'text/plain;charset=utf-8' }))
          const link = document.createElement('a')
          link.href = url
          link.download = filename
          link.click()
          window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        }}><Download data-icon="inline-start" />{t('下载')}</Button>
      </div>
      {error && <p className="error" role="alert">{t(error)}</p>}
    </div>
  )
}
