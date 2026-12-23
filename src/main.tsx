import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AuthDestination, AuthState } from './Auth'
const LazyAuth = lazy(() =>
  import('./Auth').then((m) => ({ default: m.Auth })),
)
import { api, forgetCache, type User } from './cache'
import { Brand, applyTheme, getTheme } from './components/Common'
import { applyLanguagePreference, getLanguagePreference, useT } from './lib/i18n'
import { Button } from './components/ui/button'
const LazySecurityOnboarding = lazy(() => import('./components/AccountSecurity').then(m => ({ default: m.SecurityOnboarding })))
import { TooltipProvider } from './components/ui/tooltip'
import { Toaster } from './components/ui/sonner'
import { usePwaShell } from './lib/usePwaShell'
import { useVisualViewport } from './lib/useVisualViewport'
import { motionDuration } from './lib/motion'
import { WorkspaceView } from './Workspace'
import './style.css'

const activeKey = 'mintodo.remembered'
const accountsKey = 'mintodo.remembered.accounts'
const REMEMBER_TTL = 90 * 86400000
const STARTUP_AUTH_TIMEOUT_MS = 4000
const BOOT_SPLASH_EXIT_MS = 260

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

function initialLocalUser(): User | null {
  const deepAccount = new URLSearchParams(location.search).get('account')
  if (deepAccount) {
    const matched = readStoredAccounts().find((a) => a.id === deepAccount)
    if (matched) return matched
  }
  return remembered()
}

function App() {
  usePwaShell()
  useVisualViewport()
  const t = useT()
  const [user, setUser] = useState<User | null>(() => initialLocalUser())
  const [state, setState] = useState<AuthState | null>(null)
  const [authReady, setAuthReady] = useState(() => !navigator.onLine)
  const [authInitialMode, setAuthInitialMode] = useState<'login' | 'chooser'>('login')
  const [destination, setDestination] = useState<AuthDestination>()
  const [offline, setOffline] = useState(() => !navigator.onLine)
  const [failure, setFailure] = useState('')
  const [swWaiting, setSwWaiting] = useState<ServiceWorker | null>(null)
  const [showBootSplash, setShowBootSplash] = useState(() => !user)
  const startEpochRef = useRef(0)
  const booting = !user && !state

  useEffect(() => {
    applyTheme(getTheme())
    applyLanguagePreference(getLanguagePreference())
  }, [])

  useEffect(() => {
    if (booting || !showBootSplash) return
    const delay = motionDuration(BOOT_SPLASH_EXIT_MS, 0)
    if (delay === 0) {
      setShowBootSplash(false)
      return
    }
    const timer = window.setTimeout(() => setShowBootSplash(false), delay)
    return () => window.clearTimeout(timer)
  }, [booting, showBootSplash])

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

  function select(u: User, remember: boolean, afterLogin?: AuthDestination) {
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
    setAuthReady(true)
    setDestination(afterLogin)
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
    const epoch = ++startEpochRef.current
    const fallbackOffline = () => {
      if (startEpochRef.current !== epoch) return
      const localAccounts = readStoredAccounts()
      const u = initialLocalUser()
      if (u) {
        setUser((current) => current ?? u)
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
      setAuthReady(true)
    }
    if (!navigator.onLine) {
      fallbackOffline()
      return
    }
    try {
      const s = await api<AuthState>('/auth/state', 'GET', undefined, undefined, {
        timeoutMs: STARTUP_AUTH_TIMEOUT_MS,
      })
      if (startEpochRef.current !== epoch) return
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
          const r = await api<{ user: User }>(
            '/auth/resume',
            'POST',
            { id: targetId },
            undefined,
            { timeoutMs: STARTUP_AUTH_TIMEOUT_MS },
          )
          if (startEpochRef.current !== epoch) return
          select(r.user, true)
        } else {
          localStorage.removeItem(activeKey)
          setUser(null)
          setAuthInitialMode(s.accounts.length > 0 ? 'chooser' : 'login')
        }
      }
      setAuthReady(true)
    } catch {
      fallbackOffline()
    }
  }

  useEffect(() => {
    void start()
  }, [])

  const onAuth = useCallback(() => {
    startEpochRef.current++
    setUser(null)
    setAuthReady(true)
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
    startEpochRef.current++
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
    startEpochRef.current++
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
    setDestination(undefined)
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
          syncEnabled={authReady}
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
      ) : null}
      {showBootSplash && (
        <div
          className={'loading loading-splash' + (booting ? '' : ' is-leaving')}
          aria-hidden={!booting || undefined}
        >
          <Brand />
        </div>
      )}
      {user && destination && (
        <Suspense fallback={null}>
          <LazySecurityOnboarding key={user.id} user={user} mode={destination} close={() => setDestination(undefined)} />
        </Suspense>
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
