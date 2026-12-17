import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Check, Copy } from 'lucide-react'
import type { AuthState } from './Auth'
const LazyAuth = lazy(() =>
  import('./Auth').then((m) => ({ default: m.Auth })),
)
import { api, forgetCache, type User } from './cache'
import { Brand, Modal, applyTheme, getTheme } from './components/Common'
import { applyLanguagePreference, getLanguagePreference, useT } from './lib/i18n'
import { Button } from './components/ui/button'
import { Textarea } from './components/ui/input'
import { TooltipProvider } from './components/ui/tooltip'
import { Toaster } from './components/ui/sonner'
import { useScrollbarInput } from './components/ScrollArea'
import { usePwaShell } from './lib/usePwaShell'
import { WorkspaceView } from './Workspace'
import './style.css'

const activeKey = 'mintodo.remembered'
const accountsKey = 'mintodo.remembered.accounts'
const REMEMBER_TTL = 90 * 86400000

type StoredAccount = { user: User; until: number }

function readStoredAccounts(): User[] {
  try {
    const raw = JSON.parse(localStorage.getItem(accountsKey) ?? '[]') as StoredAccount[]
    if (!Array.isArray(raw)) return []
    const now = Date.now()
    return raw
      .filter((entry) => entry?.user?.id && entry.until > now)
      .map((entry) => entry.user)
  } catch {
    return []
  }
}

function writeStoredAccounts(users: User[]) {
  try {
    const until = Date.now() + REMEMBER_TTL
    localStorage.setItem(
      accountsKey,
      JSON.stringify(users.map((user) => ({ user, until }))),
    )
  } catch {
    // ignore storage quota errors
  }
}

function upsertStoredAccount(user: User) {
  const existing = readStoredAccounts().filter((u) => u.id !== user.id)
  writeStoredAccounts([user, ...existing])
}

function removeStoredAccount(uid: string) {
  writeStoredAccounts(readStoredAccounts().filter((u) => u.id !== uid))
}

function mergeAccounts(server: User[], local: User[]) {
  const map = new Map<string, User>()
  for (const a of server) map.set(a.id, a)
  for (const a of local) if (!map.has(a.id)) map.set(a.id, a)
  return [...map.values()]
}

function remembered(): User | null {
  try {
    const v = JSON.parse(localStorage.getItem(activeKey) ?? 'null')
    return v?.until > Date.now() ? v.user : null
  } catch {
    return null
  }
}

function App() {
  useScrollbarInput()
  usePwaShell()
  const t = useT()
  const [user, setUser] = useState<User | null>(null)
  const [state, setState] = useState<AuthState | null>(null)
  const [authInitialMode, setAuthInitialMode] = useState<'login' | 'chooser'>('login')
  const [recovery, setRecovery] = useState('')
  const [recoveryCopied, setRecoveryCopied] = useState(false)
  const [offline, setOffline] = useState(false)
  const [failure, setFailure] = useState('')
  const [swWaiting, setSwWaiting] = useState<ServiceWorker | null>(null)

  useEffect(() => {
    applyTheme(getTheme())
    applyLanguagePreference(getLanguagePreference())
  }, [])

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    let reloaded = false
    const onController = () => {
      if (!reloaded) {
        reloaded = true
        location.reload()
      }
    }
    navigator.serviceWorker.addEventListener('controllerchange', onController)
    void navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        if (reg.waiting) setSwWaiting(reg.waiting)
        reg.addEventListener('updatefound', () => {
          const next = reg.installing
          next?.addEventListener('statechange', () => {
            if (next.state === 'installed' && navigator.serviceWorker.controller)
              setSwWaiting(next)
          })
        })
      })
      .catch(() => {})
    return () =>
      navigator.serviceWorker.removeEventListener(
        'controllerchange',
        onController,
      )
  }, [])

  function select(u: User, remember: boolean, secret?: string) {
    if (remember) {
      localStorage.setItem(
        activeKey,
        JSON.stringify({ user: u, until: Date.now() + REMEMBER_TTL }),
      )
      upsertStoredAccount(u)
    } else {
      localStorage.removeItem(activeKey)
    }
    setUser(u)
    setRecovery(secret ?? '')
    setRecoveryCopied(false)
    setOffline(false)
    setState((prev) => {
      const base: AuthState = prev ?? {
        bootstrap: false,
        allowRegistration: false,
        user: u,
        remembered: remember,
        accounts: readStoredAccounts(),
      }
      const nextAccounts = remember
        ? mergeAccounts([u], base.accounts)
        : base.accounts
      return { ...base, bootstrap: false, user: u, remembered: remember, accounts: nextAccounts }
    })
  }

  function updateProfile(profile: User) {
    try {
      const active = JSON.parse(localStorage.getItem(activeKey) ?? 'null') as StoredAccount | null
      if (active?.user.id === profile.id)
        localStorage.setItem(activeKey, JSON.stringify({ ...active, user: profile }))
    } catch {
      // The active session can still use the saved profile when storage is unavailable.
    }
    const stored = readStoredAccounts()
    if (stored.some((account) => account.id === profile.id)) upsertStoredAccount(profile)
    setUser((current) => current?.id === profile.id ? profile : current)
    setState((current) => current && ({
      ...current,
      user: current.user?.id === profile.id ? profile : current.user,
      accounts: current.accounts.map((account) => account.id === profile.id ? profile : account),
    }))
  }

  async function start() {
    try {
      const s = await api<AuthState>('/auth/state')
      writeStoredAccounts(s.accounts)
      setState(s)
      setOffline(false)
      setFailure('')
      if (s.user) select(s.user, s.remembered)
      else {
        const deepAccount = new URLSearchParams(location.search).get('account')
        const u = remembered()
        const targetId =
          (deepAccount && s.accounts.some((a) => a.id === deepAccount)
            ? deepAccount
            : null) ??
          (u && s.accounts.some((a) => a.id === u.id) ? u.id : null)
        if (targetId) {
          const r = await api('/auth/resume', 'POST', { id: targetId })
          select(r.user, true)
        } else {
          localStorage.removeItem(activeKey)
          setAuthInitialMode(s.accounts.length > 0 ? 'chooser' : 'login')
        }
      }
    } catch {
      const localAccounts = readStoredAccounts()
      const u = remembered()
      if (u) {
        setUser(u)
        setOffline(true)
      } else {
        setFailure(t('无法连接服务器，请检查网络后重试。'))
        setOffline(true)
        setAuthInitialMode(localAccounts.length > 0 ? 'chooser' : 'login')
      }
      setState(
        (s) =>
          s ?? {
            bootstrap: false,
            allowRegistration: false,
            user: null,
            remembered: false,
            accounts: localAccounts,
          },
      )
    }
  }

  useEffect(() => {
    void start()
  }, [])

  const onAuth = useCallback(() => {
    setUser(null)
    localStorage.removeItem(activeKey)
    setAuthInitialMode('login')
    api<AuthState>('/auth/state')
      .then((s) => {
        writeStoredAccounts(s.accounts)
        setState(s)
      })
      .catch(() => {})
  }, [])

  const switchAccount = useCallback(async (account: User) => {
    try {
      const r = await api<{ user: User }>('/auth/resume', 'POST', {
        id: account.id,
      })
      select(r.user, true)
      const s = await api<AuthState>('/auth/state').catch(() => null)
      if (s) {
        writeStoredAccounts(s.accounts)
        setState(s)
      }
    } catch (e) {
      if (!navigator.onLine) {
        select(account, true)
        setOffline(true)
        return
      }
      throw e
    }
  }, [])

  async function leave(logout: boolean, targetMode?: 'login' | 'chooser') {
    if (!user) return
    const currentId = user.id
    if (logout) {
      try {
        await api('/auth/logout', 'POST', {}, currentId)
      } catch {
        // allow local forget if offline
      }
      await forgetCache(currentId)
      removeStoredAccount(currentId)
    } else {
      try {
        await api('/auth/switch', 'POST', {}, currentId)
      } catch {
        // offline switch still transitions to local chooser
      }
    }
    localStorage.removeItem(activeKey)
    setUser(null)
    setRecovery('')
    try {
      const s = await api<AuthState>('/auth/state')
      writeStoredAccounts(s.accounts)
      setState(s)
      setAuthInitialMode(
        targetMode ?? (s.accounts.length > 0 ? 'chooser' : 'login'),
      )
    } catch {
      const localAccounts = readStoredAccounts()
      setState((prev) => ({
        bootstrap: false,
        allowRegistration: prev?.allowRegistration ?? false,
        user: null,
        remembered: false,
        accounts: localAccounts,
      }))
      setAuthInitialMode(
        targetMode ?? (localAccounts.length > 0 ? 'chooser' : 'login'),
      )
    }
  }

  const rememberedAccounts = mergeAccounts(
    state?.accounts ?? [],
    readStoredAccounts(),
  )

  return (
    <TooltipProvider delayDuration={300}>
      {user ? (
        <WorkspaceView
          key={user.id}
          user={user}
          accounts={rememberedAccounts}
          onAuth={onAuth}
          onProfileChange={updateProfile}
          onSwitchAccount={switchAccount}
          onLoginOther={() => leave(false, 'login')}
          leave={leave}
        />
      ) : state ? (
        <>
          <Suspense fallback={<div className="loading"><Brand /></div>}>
            <LazyAuth
              key={String(state.bootstrap) + ':' + authInitialMode}
              state={{ ...state, accounts: rememberedAccounts }}
              select={select}
              resumeAccount={switchAccount}
              offline={offline}
              initialMode={authInitialMode}
            />
          </Suspense>
          {failure && (
            <div className="floating-message" role="alert">
              <span>{failure}</span>
              <Button size="small" variant="secondary" onClick={() => void start()}>
                {t('重试')}
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className="loading">
          <Brand />
        </div>
      )}
      {recovery && (
        <Modal title={t('保存恢复密钥')}>
          <p className="muted">
            {t('忘记密码时，用这串密钥找回账号。请先复制到密码管理器妥善保存。')}
          </p>
          <Textarea
            className="code"
            readOnly
            value={recovery}
            aria-label={t('恢复密钥')}
            onFocus={(e) => e.target.select()}
          />
          <div className="settings-inline-actions" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
            <Button
              type="button"
              variant="secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(recovery)
                  setRecoveryCopied(true)
                } catch {}
              }}
            >
              {recoveryCopied ? <Check size={14} /> : <Copy size={14} />}
              {recoveryCopied ? t('已复制') : t('复制密钥')}
            </Button>
            <Button onClick={() => setRecovery('')}>{t('我已保存')}</Button>
          </div>
        </Modal>
      )}
      {swWaiting && (
        <div className="floating-message" role="status">
          <span>{t('发现新版本')}</span>
          <Button
            size="small"
            onClick={() => swWaiting.postMessage({ type: 'SKIP_WAITING' })}
          >
            {t('刷新更新')}
          </Button>
        </div>
      )}
      <Toaster position="bottom-center" />
    </TooltipProvider>
  )
}

document.addEventListener('gesturestart', (event) => {
  event.preventDefault()
}, { passive: false })

createRoot(document.getElementById('root')!).render(<App />)
