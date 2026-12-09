import { Textarea } from './components/ui/input'
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Auth, type AuthState } from './Auth'
import { api, forgetCache, type User } from './cache'
import { Brand, Modal } from './components/Common'
import { Button } from './components/ui/button'
import { WorkspaceView } from './Workspace'
import './style.css'
const key = 'mintodo.remembered'
function remembered(): User | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null')
    return v?.until > Date.now() ? v.user : null
  } catch {
    return null
  }
}
function App() {
  const [user, setUser] = useState<User | null>(null),
    [state, setState] = useState<AuthState | null>(null),
    [recovery, setRecovery] = useState(''),
    [offline, setOffline] = useState(false),
    [failure, setFailure] = useState('')
  function select(u: User, remember: boolean, secret?: string) {
    if (remember)
      localStorage.setItem(
        key,
        JSON.stringify({ user: u, until: Date.now() + 90 * 86400000 }),
      )
    else localStorage.removeItem(key)
    setUser(u)
    setRecovery(secret ?? '')
    setOffline(false)
  }
  async function start() {
    try {
      const s = await api<AuthState>('/auth/state')
      setState(s)
      setOffline(false)
      setFailure('')
      if (s.user) select(s.user, s.remembered)
      else {
        const u = remembered()
        if (u && s.accounts.some((a) => a.id === u.id)) {
          const r = await api('/auth/resume', 'POST', { id: u.id })
          select(r.user, true)
        } else localStorage.removeItem(key)
      }
    } catch {
      const u = remembered()
      if (u) {
        setUser(u)
        setOffline(true)
      } else {
        setFailure('无法连接服务器，请检查网络后重试。')
        setOffline(true)
      }
      setState(
        (s) =>
          s ?? {
            bootstrap: false,
            user: null,
            remembered: false,
            accounts: [],
          },
      )
    }
  }
  useEffect(() => {
    void start()
  }, [])
  const onAuth = useCallback(() => {
    setUser(null)
    localStorage.removeItem(key)
    api<AuthState>('/auth/state')
      .then(setState)
      .catch(() => {})
  }, [])
  async function leave(logout: boolean) {
    if (!user) return
    if (logout) {
      await api('/auth/logout', 'POST', {}, user.id)
      await forgetCache(user.id)
    } else await api('/auth/switch', 'POST', {}, user.id)
    const s = await api<AuthState>('/auth/state')
    setState(s)
    setUser(null)
    setRecovery('')
    localStorage.removeItem(key)
  }
  return (
    <>
      {user ? (
        <WorkspaceView
          key={user.id}
          user={user}
          onAuth={onAuth}
          leave={leave}
        />
      ) : state ? (
        <>
          <Auth
            key={String(state.bootstrap)}
            state={state}
            select={select}
            offline={offline}
          />
          {failure && (
            <div className="floating-message" role="alert">
              {failure}
              <button onClick={() => void start()}>重试</button>
            </div>
          )}
        </>
      ) : (
        <div className="loading">
          <Brand />
        </div>
      )}
      {recovery && (
        <Modal title="保存恢复密钥">
          <p>忘记密码时，用这串密钥找回账号。请先复制到密码管理器。</p>
          <Textarea
            className="code"
            readOnly
            value={recovery}
            aria-label="恢复密钥"
            onFocus={(e) => e.target.select()}
          />
          <Button onClick={() => setRecovery('')}>我已保存</Button>
        </Modal>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
if (import.meta.env.PROD && 'serviceWorker' in navigator)
  void navigator.serviceWorker.register('/sw.js').catch(() => {})
