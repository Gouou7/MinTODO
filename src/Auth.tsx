import { Input as FormInput } from './components/ui/input'
import { useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  ListTree,
  KeyRound,
} from 'lucide-react'
import { api, derivedSecret, type User } from './cache'
import { Brand, Ring, message } from './components/Common'
import { Button } from './components/ui/button'

export type AuthState = {
  bootstrap: boolean
  user: User | null
  remembered: boolean
  accounts: { id: string; username: string }[]
}
function Preview() {
  const [checks, set] = useState([true, true, false])
  const titles = ['确定出发日期', '整理露营装备', '准备沿途餐食'],
    done = checks.filter(Boolean).length
  return (
    <aside className="preview">
      <div className="preview-lines" />
      <div className="preview-card">
        <div className="preview-caption">
          <ListTree size={17} />
          子事项预览
        </div>
        <div className="preview-main">
          <Ring
            large
            percent={(done * 100) / 3}
            onClick={() => set(checks.map(() => done !== 3))}
            label="切换示例完成状态"
          />
          <div>
            <h2>周末露营</h2>
            <span>{done} / 3 项完成</span>
          </div>
        </div>
        {titles.map((s, i) => (
          <button
            className={'sample-row ' + (checks[i] ? 'finished' : '')}
            key={s}
            onClick={() => set(checks.map((v, k) => (k === i ? !v : v)))}
          >
            <span>{checks[i] && <Check size={12} />}</span>
            {s}
          </button>
        ))}
      </div>
    </aside>
  )
}
export function Auth({
  state,
  select,
  offline,
}: {
  state: AuthState
  select: (u: User, remember: boolean, recovery?: string) => void
  offline: boolean
}) {
  const [mode, setMode] = useState<'login' | 'register' | 'recover'>(
    state.bootstrap ? 'register' : 'login',
  )
  const [remember, setRemember] = useState(true),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState(false)
  const title =
    mode === 'login'
      ? '登录工作区'
      : mode === 'recover'
        ? '恢复账号'
        : state.bootstrap
          ? '创建管理员账号'
          : '激活账号'
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget),
      username = String(f.get('username')).trim()
    setBusy(true)
    setErr('')
    try {
      const secret = await derivedSecret(username, String(f.get('password')))
      const result = await api('/auth/' + mode, 'POST', {
        username,
        secret,
        remember,
        invite: f.get('invite') ?? undefined,
        recovery: f.get('recovery') ?? undefined,
      })
      select(result.user, remember, result.recovery)
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="auth-layout">
      <section className="auth-side">
        <Brand />
        <div className="auth-content">
          <div className="auth-glyph">
            <KeyRound size={22} />
          </div>
          <h1>{title}</h1>
          <p className="muted">
            {mode === 'recover'
              ? '用恢复密钥设置新密码。'
              : state.bootstrap
                ? '首次使用，请为这个工作区创建管理员账号。'
                : '进入你的待办列表。'}
          </p>
          <form onSubmit={submit} className="fields" key={mode}>
            <label>
              用户名
              <FormInput
                name="username"
                required
                autoComplete="username"
                maxLength={64}
              />
            </label>
            <label>
              {mode === 'recover' ? '新密码' : '密码'}
              <FormInput
                name="password"
                type="password"
                required
                minLength={mode === 'login' ? 1 : 8}
                autoComplete={
                  mode === 'login' ? 'current-password' : 'new-password'
                }
              />
            </label>
            {mode === 'register' && !state.bootstrap && (
              <label>
                激活码
                <FormInput name="invite" required />
              </label>
            )}
            {mode === 'recover' && (
              <label>
                恢复密钥
                <FormInput name="recovery" required />
              </label>
            )}
            <label className="check-label">
              <FormInput
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />
              记住此设备，可离线使用
            </label>
            {err && (
              <p role="alert" className="error">
                {err}
              </p>
            )}
            <Button disabled={busy || offline}>
              {busy ? '正在验证…' : title}
              <ArrowRight size={17} />
            </Button>
          </form>
          {!state.bootstrap && (
            <div className="auth-links">
              {(['login', 'register', 'recover'] as const)
                .filter((k) => k !== mode)
                .map((k) => (
                  <button
                    key={k}
                    onClick={() => {
                      setMode(k)
                      setErr('')
                    }}
                  >
                    {
                      {
                        login: '返回登录',
                        register: '使用激活码',
                        recover: '恢复账号',
                      }[k]
                    }
                  </button>
                ))}
            </div>
          )}
          {state.accounts.map((a) => (
            <button
              className="account-choice"
              key={a.id}
              onClick={async () => {
                try {
                  const r = await api('/auth/resume', 'POST', { id: a.id })
                  select(r.user, true)
                } catch (e) {
                  setErr(message(e))
                }
              }}
            >
              {a.username}
              <ChevronRight size={15} />
            </button>
          ))}
          {offline && <p role="status">连接服务器后可登录新账号。</p>}
        </div>
      </section>
      <Preview />
    </div>
  )
}
