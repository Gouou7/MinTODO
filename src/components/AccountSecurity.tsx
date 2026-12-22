import { useState, type FormEvent } from 'react'
import { startRegistration, type PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser'
import { Ban, Check, KeyRound, Pencil, Plus, RefreshCw, Save, Settings2, ShieldCheck, ShieldOff, SkipForward, X } from 'lucide-react'
import { api, derivedSecret, type User } from '../cache'
import { useLanguage, useT } from '../lib/i18n'
import type { Passkey, SecurityAction, SecurityStatus, TotpSetup } from '../../shared/security'
import { DangerConfirmContent, Modal } from './Common'
import { SecretDisplay, SecurityVerification, TotpEnrollment, useSecurityStatus, webAuthnAvailable, webAuthnMessage, type Verification } from './SecurityFields'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Separator } from './ui/separator'

type Action = Exclude<SecurityAction, 'profile' | 'admin-delete'>
type Operation = { action: Action | 'rename' | 'totp-manage' | 'recovery-manage'; key?: Passkey }

const titles: Record<Operation['action'], string> = {
  password: '修改密码',
  'totp-enable': '开启两步验证',
  'totp-replace': '更换验证器',
  'totp-disable': '关闭两步验证',
  'totp-backup': '重新生成备用码',
  'totp-manage': '管理两步验证',
  'passkey-add': '添加通行密钥',
  'passkey-revoke': '撤销通行密钥',
  rename: '重命名通行密钥',
  'recovery-manage': '管理恢复密钥',
  'recovery-add': '添加恢复密钥',
  'recovery-replace': '重新生成恢复密钥',
  'recovery-revoke': '撤销恢复密钥',
}
const destructive: Partial<Record<Action, string>> = {
  'totp-disable': '当前验证器和备用码将失效。',
  'totp-backup': '已有备用码将立即失效，请保存新备用码。',
  'passkey-revoke': '撤销后该通行密钥将立即失效，请确认仍可通过其他方式登录。',
  'recovery-revoke': '当前恢复密钥将立即失效。',
}

function SecurityOperation({ user, status, operation, close, done }: {
  user: User
  status: SecurityStatus
  operation: Operation & { action: Action | 'rename' }
  close: () => void
  done: () => void
}) {
  const t = useT()
  const { action, key } = operation
  const [verification, setVerification] = useState<Verification>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [codes, setCodes] = useState<string[]>()
  const [setup, setSetup] = useState<TotpSetup>()
  const [registration, setRegistration] = useState<{ options: PublicKeyCredentialCreationOptionsJSON; ticket: string }>()
  const [recovery, setRecovery] = useState<{ recovery: string; setup: string }>()
  const [saved, setSaved] = useState(false)
  const [totp, setTotp] = useState<'keep' | 'replace' | 'disable'>('keep')
  const proof = verification?.proof
  const enrollmentAction = action === 'totp-enable' || action === 'totp-replace'
  const recoveryAction = action === 'recovery-add' || action === 'recovery-replace'
  const danger = action !== 'rename' && destructive[action]

  const call = <T,>(path: string, data: object, method = 'POST') => api<T>(path, method, data, user.id)
  async function go(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await work() }
    catch (e) { setError(webAuthnMessage(e)) }
    finally { setBusy(false) }
  }
  function showResult(result: { codes?: string[] }) {
    if (result.codes?.length) setCodes(result.codes)
    else done()
  }
  async function prepare(verified: Verification) {
    setVerification(verified)
    await go(async () => {
      if (enrollmentAction) setSetup(await call('/account/security/totp/setup', { action, proof: verified.proof }))
      if (recoveryAction) setRecovery(await call('/account/security/recovery/options', { action, proof: verified.proof }))
      if (action === 'passkey-add') setRegistration(await call('/account/security/passkeys/options', { proof: verified.proof }))
    })
  }
  function finishDanger() {
    void go(async () => {
      if (action === 'passkey-revoke' && key) {
        await call('/account/security/passkeys/' + encodeURIComponent(key.id), { proof }, 'DELETE')
        done()
      } else if (action === 'recovery-revoke') {
        await call('/account/security/recovery', { proof }, 'DELETE')
        done()
      } else {
        showResult(await call('/account/security/totp/manage', { action, proof }))
      }
    })
  }
  function createPasskey(event: React.MouseEvent<HTMLButtonElement>) {
    const form = event.currentTarget.form
    if (!form?.reportValidity() || !registration) return
    const name = new FormData(form).get('name')
    void go(async () => {
      const response = await startRegistration({ optionsJSON: registration.options })
      await call('/account/security/passkeys/finish', { proof, ticket: registration.ticket, response, name })
      done()
    })
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void go(async () => {
      const enrollment = setup && { setup: setup.setup, code: data.get('code') }
      if (action === 'password') {
        showResult(await call('/account/password', {
          proof, newSecret: await derivedSecret(user.username, String(data.get('newPassword'))),
          totp, enrollment: totp === 'replace' ? enrollment : undefined,
          revokeOtherDevices: data.has('revokeOtherDevices'),
        }))
      } else if (enrollmentAction && enrollment) {
        showResult(await call('/account/security/totp/confirm', { ...enrollment, proof, action }))
      } else if (recoveryAction && recovery && saved) {
        await call('/account/security/recovery/confirm', { proof, action, saved, setup: recovery.setup })
        done()
      } else if (action === 'rename' && key) {
        await call('/account/security/passkeys/' + encodeURIComponent(key.id), { name: data.get('name') }, 'PATCH')
        done()
      }
    })
  }

  if (codes) return (
    <Modal title={t('保存备用码')} className="security-modal">
      <div className="security-flow">
        <p className="muted">{t('每条备用码只能使用一次。请妥善保存。')}</p>
        <SecretDisplay value={codes.join('\n')} filename="MinTODO-backup-codes.txt" label="备用码" />
        <Button size="small" onClick={done}><Check data-icon="inline-start" />{t('我已保存')}</Button>
      </div>
    </Modal>
  )
  if (!proof && action !== 'rename') return (
    <Modal title={t(titles[action])} close={close} className="security-modal">
      <SecurityVerification user={user} action={action} target={action === 'passkey-revoke' ? key?.id : undefined}
        status={status} onVerified={verified => void prepare(verified)} onCancel={close} />
    </Modal>
  )
  if (danger) return (
    <Modal title={t(titles[action])} close={busy ? undefined : close} bare className="confirm-dialog-modal">
      <DangerConfirmContent title={t(titles[action])} description={t(danger)} error={error && t(error)}
        confirmLabel={t(action === 'totp-disable' ? '关闭' : action === 'totp-backup' ? '重新生成' : '撤销')}
        busy={busy} onConfirm={finishDanger} onCancel={close} />
    </Modal>
  )

  return (
    <Modal title={t(titles[action])} close={busy ? undefined : close} className="security-modal">
      <form className="fields security-flow" onSubmit={submit}>
        {action === 'password' && (
          <>
            <label>
              {t('新密码')}
              <Input name="newPassword" type="password" autoComplete="new-password" required minLength={8} />
            </label>
            {verification?.method === 'passkey' && status.totp && (
              <fieldset className="security-choices" disabled={busy}>
                <legend>{t('两步验证')}</legend>
                <label className="check-label"><input type="radio" name="totp" checked={totp === 'keep'} onChange={() => setTotp('keep')} /><span>{t('保留当前验证器')}</span></label>
                <label className="check-label">
                  <input type="radio" name="totp" checked={totp === 'replace'} disabled={!status.totpAvailable}
                    onChange={() => {
                      setTotp('replace')
                      if (!setup) void go(async () => setSetup(await call('/account/security/totp/setup', { action, proof })))
                    }} />
                  <span>{t('绑定新验证器')}</span>
                </label>
                <label className="check-label"><input type="radio" name="totp" checked={totp === 'disable'} onChange={() => setTotp('disable')} /><span>{t('关闭两步验证')}</span></label>
              </fieldset>
            )}
            <label className="check-label"><input type="checkbox" name="revokeOtherDevices" /><span>{t('同时退出其他设备')}</span></label>
          </>
        )}
        {setup && (enrollmentAction || totp === 'replace') && <TotpEnrollment setup={setup} />}
        {(action === 'passkey-add' || action === 'rename') && (
          <label>
            {t('通行密钥名称')}
            <Input name="name" defaultValue={key?.name ?? t('通行密钥')} maxLength={64} required />
          </label>
        )}
        {recovery && (
          <>
            <p className="security-warning">
              {t('持有恢复密钥即可恢复账号（即使已开启两步验证）。密钥仅显示一次，请离线妥善保存。')}
            </p>
            <SecretDisplay value={recovery.recovery} filename="MinTODO-recovery-key.txt" label="恢复密钥" />
            <label className="check-label">
              <input type="checkbox" checked={saved} onChange={e => setSaved(e.target.checked)} required />
              <span>{t('我已妥善保存恢复密钥')}</span>
            </label>
          </>
        )}
        {error && <p role="alert" className="error">{t(error)}</p>}
        <div className="settings-inline-actions">
          <Button type={action === 'passkey-add' ? 'button' : 'submit'} size="small"
            onClick={action === 'passkey-add' ? createPasskey : undefined}
            disabled={busy || ((enrollmentAction || totp === 'replace') && !setup) ||
              (action === 'passkey-add' && !registration) || (recoveryAction && !saved)}>
            {action === 'passkey-add' ? <KeyRound data-icon="inline-start" /> : <Save data-icon="inline-start" />}
            {t(busy ? '请稍候…' : action === 'passkey-add' ? '创建通行密钥' : '保存')}
          </Button>
          <Button variant="ghost" type="button" size="small" onClick={close} disabled={busy}><X data-icon="inline-start" />{t('取消')}</Button>
        </div>
      </form>
    </Modal>
  )
}

export function AccountSecurity({ user }: { user: User }) {
  const { locale, t } = useLanguage()
  const formatDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const { status, error, refresh } = useSecurityStatus(user.id)
  const [operation, setOperation] = useState<Operation>()
  const close = () => setOperation(undefined)
  const done = () => { refresh(); close() }
  const manageTotp = operation?.action === 'totp-manage'
  const manageRecovery = operation?.action === 'recovery-manage'

  function open(action: Operation['action'], key?: Passkey) {
    setOperation({ action, key })
  }
  return (
    <section className="settings-card security-settings" aria-label={t('登录与安全')}>
      <h3>{t('登录与安全')}</h3>
      {error && <p role="alert" className="error">{t(error)} <Button size="small" variant="ghost" onClick={refresh}><RefreshCw data-icon="inline-start" />{t('重试')}</Button></p>}
      <div className="settings-item">
        <div className="settings-item-copy"><span className="settings-item-title">{t('密码')}</span></div>
        <Button variant="secondary" size="small" disabled={!status} onClick={() => open('password')}>
          <Pencil data-icon="inline-start" />{t('修改')}
        </Button>
      </div>
      <div className="settings-item security-subitem">
        <div className="settings-item-copy">
          <span className="settings-item-title">{t('两步验证')}</span>
          <span className="settings-help">{t(status?.totp ? '已开启' : status && !status.totpAvailable ? '服务器未配置两步验证密钥' : '未开启')}</span>
        </div>
        <Button variant="secondary" size="small" disabled={!status || (!status.totp && !status.totpAvailable)}
          onClick={() => open(status?.totp ? 'totp-manage' : 'totp-enable')}>
          {status?.totp ? <Settings2 data-icon="inline-start" /> : <ShieldCheck data-icon="inline-start" />}
          {t(status?.totp ? '管理' : '开启')}
        </Button>
      </div>
      <Separator />
      <div className="settings-item">
        <div className="settings-item-copy">
          <span className="settings-item-title">{t('通行密钥')}</span>
          {status && (!status.passkeyAvailable || !webAuthnAvailable()) &&
            <span className="settings-help">{t('当前浏览器或访问地址无法创建通行密钥')}</span>}
        </div>
        <Button variant="secondary" size="small" disabled={!status?.passkeyAvailable || !webAuthnAvailable()} onClick={() => open('passkey-add')}>
          <Plus data-icon="inline-start" />{t('添加')}
        </Button>
      </div>
      {!!status?.passkeys.length && (
        <div className="settings-list">
          {status.passkeys.map(key => (
            <div className="settings-list-row" key={key.id}>
              <span className="settings-list-icon"><KeyRound size={16} /></span>
              <div className="settings-list-details">
                <span>{key.name}</span>
                <small>{t('创建时间')} <time dateTime={new Date(key.createdAt).toISOString()}>{formatDate.format(key.createdAt)}</time></small>
                <small>{t('上次使用')} {key.lastUsedAt == null
                  ? t('尚未使用')
                  : <time dateTime={new Date(key.lastUsedAt).toISOString()}>{formatDate.format(key.lastUsedAt)}</time>}
                </small>
              </div>
              <div className="settings-list-actions">
                <Button size="small" variant="secondary" onClick={() => open('rename', key)}>
                  <Pencil data-icon="inline-start" />{t('重命名')}
                </Button>
                <Button size="small" variant="danger" onClick={() => open('passkey-revoke', key)}>
                  <Ban data-icon="inline-start" />{t('撤销')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      <Separator />
      <div className="settings-item">
        <div className="settings-item-copy">
          <span className="settings-item-title">{t('恢复密钥')}</span>
          <span className="settings-help">{status?.recoveryCreatedAt
            ? t('已启用 · 创建于 {date}', { date: new Date(status.recoveryCreatedAt).toLocaleString() })
            : t('未启用')}</span>
        </div>
        <Button variant="secondary" size="small" disabled={!status} onClick={() => open(status?.recoveryCreatedAt ? 'recovery-manage' : 'recovery-add')}>
          {status?.recoveryCreatedAt ? <Settings2 data-icon="inline-start" /> : <Plus data-icon="inline-start" />}
          {t(status?.recoveryCreatedAt ? '管理' : '添加')}
        </Button>
      </div>
      {operation && status && (manageTotp || manageRecovery) && (
        <Modal key={operation.action} title={t(titles[operation.action])} close={close} className="security-modal">
          <div className="settings-inline-actions security-management">
            {manageTotp ? (
              <>
                <Button variant="secondary" size="small" disabled={!status.totpAvailable} onClick={() => open('totp-replace')}><RefreshCw data-icon="inline-start" />{t('更换')}</Button>
                <Button variant="secondary" size="small" title={t('重新生成备用码')} onClick={() => open('totp-backup')}>
                  <KeyRound data-icon="inline-start" />{t('新备用码')}
                </Button>
                <Button variant="secondary" size="small" onClick={() => open('totp-disable')}><ShieldOff data-icon="inline-start" />{t('关闭')}</Button>
              </>
            ) : (
              <>
                <Button variant="secondary" size="small" onClick={() => open('recovery-replace')}><RefreshCw data-icon="inline-start" />{t('重新生成')}</Button>
                <Button variant="danger" size="small" onClick={() => open('recovery-revoke')}><Ban data-icon="inline-start" />{t('撤销')}</Button>
              </>
            )}
          </div>
        </Modal>
      )}
      {operation && status && operation.action !== 'totp-manage' && operation.action !== 'recovery-manage' &&
        <SecurityOperation key={operation.action} user={user} status={status}
          operation={{ action: operation.action, key: operation.key }} close={done} done={done} />}
    </section>
  )
}

export function SecurityOnboarding({ user, mode, close }: { user: User; mode: 'onboarding' | 'recovery'; close: () => void }) {
  const t = useT()
  const { status, error, refresh } = useSecurityStatus(user.id)
  const [step, setStep] = useState<'totp-enable' | 'passkey-add'>('totp-enable')
  const [configuring, setConfiguring] = useState(false)
  function next() {
    if (step === 'passkey-add') return close()
    setConfiguring(false)
    setStep('passkey-add')
  }

  if (mode === 'recovery' && status) {
    const action = status.recoveryCreatedAt ? 'recovery-replace' : 'recovery-add'
    return <SecurityOperation user={user} status={status} operation={{ action }} close={close} done={close} />
  }
  if (mode === 'onboarding' && configuring && status)
    return <SecurityOperation key={step} user={user} status={status} operation={{ action: step }} close={next} done={() => { refresh(); next() }} />
  return (
    <Modal key={step} title={t(mode === 'recovery' ? '重新生成恢复密钥' : titles[step])} close={mode === 'onboarding' ? next : close} className="security-modal">
      <div className="security-flow">
        {error && <p className="error" role="alert">{t(error)}</p>}
        {mode === 'onboarding' && (
          <>
            <p className="muted">{t(step === 'totp-enable' ? '使用验证器应用为密码登录增加二次验证。' : '使用设备或密码管理器中的通行密钥登录。')}</p>
            <div className="settings-inline-actions">
              <Button size="small" onClick={() => setConfiguring(true)} disabled={step === 'totp-enable'
                ? !status?.totpAvailable : !status?.passkeyAvailable || !webAuthnAvailable()}>
                {step === 'totp-enable' ? <ShieldCheck data-icon="inline-start" /> : <Plus data-icon="inline-start" />}
                {t(step === 'totp-enable' ? '开启' : '添加')}
              </Button>
              <Button variant="ghost" size="small" onClick={next}><SkipForward data-icon="inline-start" />{t('跳过')}</Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
