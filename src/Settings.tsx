import { Input as FormInput, Textarea } from './components/ui/input'
import { useEffect, useState } from 'react'
import { Bell, KeyRound, Laptop, LogOut, Palette, Users, X } from 'lucide-react'
import { api, pendingCount, type User } from './cache'
import {
  Modal,
  applyTheme,
  getTheme,
  message,
  type Theme,
} from './components/Common'
import { Button } from './components/ui/button'
import { Switch } from './components/ui/switch'
import type { PreferenceChange, Preferences } from '../shared/preferences'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from './components/ui/select'
type Device = { id: string; label: string; current: number }
type Token = { id: string; name: string; scope: string; until: number | null }
export function Settings({
  user,
  close,
  leave,
  preferences,
  updatePreferences,
  display,
  setDisplay,
}: {
  user: User
  close: () => void
  leave: (logout: boolean) => Promise<void>
  preferences: Preferences
  updatePreferences: (change: Omit<PreferenceChange, 'opId'>) => void
  display: { density: string; motion: string }
  setDisplay: (key: 'density' | 'motion', value: string) => void
}) {
  const [tab, setTab] = useState('通用'),
    [devices, setDevices] = useState<Device[]>([]),
    [tokens, setTokens] = useState<Token[]>([]),
    [secret, setSecret] = useState(''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [theme, setTheme] = useState<Theme>(() => getTheme())
  const call = (p: string, m = 'GET', b?: unknown) => api(p, m, b, user.id)
  async function load() {
    const d = await call('/account/devices')
    setDevices(d)
    const t = await call('/account/tokens')
    setTokens(t)
  }
  useEffect(() => {
    if (tab === '设备' || tab === '应用连接')
      load().catch((e) => setError(message(e)))
  }, [user.id, tab])
  async function run(fn: () => Promise<void>) {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function subscribe() {
    if (
      !('serviceWorker' in navigator) ||
      !('PushManager' in window) ||
      !('Notification' in window)
    )
      throw Error('此浏览器未提供推送。iPhone 请先添加到主屏幕。')
    if ((await Notification.requestPermission()) !== 'granted')
      throw Error('请在系统设置中允许 MinTODO 发送通知。')
    const registration =
      (await navigator.serviceWorker.getRegistration()) &&
      (await navigator.serviceWorker.ready)
    if (!registration) throw Error('请在已构建的 PWA 中启用通知。')
    const { key } = await call('/push/key'),
      bytes = Uint8Array.from(
        atob(key.replace(/-/g, '+').replace(/_/g, '/')),
        (c) => c.charCodeAt(0),
      )
    const sub =
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: bytes,
      }))
    await call('/push', 'POST', sub.toJSON())
    setNotice('此设备已开启提醒。')
  }
  return (
    <Modal title="设置" close={close}>
      <div className="settings-tabs">
        {['通用', '设备', '应用连接', ...(user.role === 'admin' ? ['邀请'] : [])].map(
          (t) => (
            <Button
              variant={tab === t ? 'outline' : 'ghost'}
              size="small"
              key={t}
              onClick={() => {
                setTab(t)
                setSecret('')
                setError('')
                setNotice('')
              }}
            >
              {t}
            </Button>
          ),
        )}
      </div>
      {tab === '通用' && (
        <>
          <div className="settings-row">
            <Palette />
            <strong>外观主题</strong>
            <select
              className="theme-select"
              aria-label="外观主题"
              value={theme}
              onChange={(e) => {
                const next = e.target.value as Theme
                setTheme(next)
                applyTheme(next)
              }}
            >
              <option value="system">跟随系统</option>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </div>
          <div className="settings-row">
            <strong>显示已完成任务</strong>
            <Switch aria-label="显示已完成任务" checked={preferences.showCompleted}
              onCheckedChange={showCompleted => updatePreferences({ showCompleted })} />
          </div>
          <div className="settings-row">
            <strong>启动时打开</strong>
            <PreferenceSelect label="启动时打开" value={preferences.startView}
              options={{ inbox: '收件箱', today: '今天', last: '上次打开的列表' }}
              onChange={startView => updatePreferences({ startView })} />
          </div>
          <div className="settings-row">
            <strong>列表密度</strong>
            <PreferenceSelect label="列表密度" value={display.density}
              options={{ compact: '紧凑', standard: '标准', comfortable: '宽松' }}
              onChange={value => setDisplay('density', value)} />
          </div>
          <div className="settings-row">
            <strong>动画效果</strong>
            <PreferenceSelect label="动画效果" value={display.motion}
              options={{ system: '跟随系统', reduced: '减少动态效果' }}
              onChange={value => setDisplay('motion', value)} />
          </div>
        </>
      )}
      {tab === '设备' && (
        <>
          <div className="settings-row">
            <Bell />
            <strong>时间提醒</strong>
            <Button
              size="small"
              variant="outline"
              disabled={busy}
              onClick={() => run(subscribe)}
            >
              开启通知
            </Button>
            <Button
              size="small"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await call('/push', 'DELETE')
                  const registration =
                    await navigator.serviceWorker?.getRegistration()
                  await (
                    await registration?.pushManager?.getSubscription()
                  )?.unsubscribe()
                  setNotice('已关闭此设备的提醒。')
                })
              }
            >
              关闭通知
            </Button>
          </div>
          <h3>已登录设备</h3>
          {devices.map((d) => (
            <div className="settings-row" key={d.id}>
              <Laptop />
              <span title={d.label}>{d.current ? '当前设备' : d.label}</span>
              {!d.current && (
                <Button
                  size="small"
                  variant="danger"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await call('/account/devices/' + d.id, 'DELETE')
                      await load()
                    })
                  }
                >
                  撤销
                </Button>
              )}
            </div>
          ))}
          <div className="settings-actions">
            <Button variant="outline" onClick={() => run(() => leave(false))}>
              <Users />
              切换账号
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                run(async () => {
                  if (await pendingCount(user.id))
                    throw Error('请先同步或处理冲突，待同步内容仍保存在本机。')
                  await leave(true)
                })
              }
            >
              <LogOut />
              退出此设备
            </Button>
          </div>
        </>
      )}
      {tab === '应用连接' && (
        <>
          <p className="muted">MCP 地址</p>
          <code className="code">{location.origin}/mcp</code>
          <form
            className="fields"
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              void run(async () => {
                const r = await call('/account/tokens', 'POST', {
                  name: f.get('name'),
                  scope: f.get('scope'),
                  until: f.get('days')
                    ? Date.now() + Number(f.get('days')) * 86400000
                    : null,
                })
                setSecret(r.token)
                await load()
              })
            }}
          >
            <label>
              连接名称
              <FormInput name="name" placeholder="例如，桌面 Agent" required />
            </label>
            <div className="pair">
              <label>
                权限
                <select name="scope">
                  <option value="read">只读</option>
                  <option value="write">读写</option>
                </select>
              </label>
              <label>
                有效期
                <select name="days">
                  <option value="30">30 天</option>
                  <option value="90">90 天</option>
                  <option value="">长期</option>
                </select>
              </label>
            </div>
            <Button disabled={busy}>
              <KeyRound />
              创建应用令牌
            </Button>
          </form>
          {tokens.map((t) => (
            <div className="settings-row" key={t.id}>
              <KeyRound />
              <span>
                {t.name} · {t.scope === 'read' ? '只读' : '读写'}
              </span>
              <Button
                size="icon"
                variant="ghost"
                aria-label={'撤销 ' + t.name}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await call('/account/tokens/' + t.id, 'DELETE')
                    setSecret('')
                    await load()
                  })
                }
              >
                <X />
              </Button>
            </div>
          ))}
        </>
      )}
      {tab === '邀请' && (
        <form
          className="fields"
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            void run(async () =>
              setSecret(
                (
                  await call('/admin/invite', 'POST', {
                    username: f.get('name'),
                  })
                ).code,
              ),
            )
          }}
        >
          <label>
            新用户的用户名
            <FormInput name="name" required />
          </label>
          <Button disabled={busy}>生成 24 小时激活码</Button>
        </form>
      )}
      {secret && (
        <label className="secret">
          {tab === '邀请' ? '复制激活码给该用户' : '请立即保存令牌，仅显示一次'}
          <Textarea
            readOnly
            value={secret}
            onFocus={(e) => e.target.select()}
          />
        </label>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

function PreferenceSelect<T extends string>({ label, value, options, onChange }: {
  label: string
  value: T
  options: Record<T, string>
  onChange: (value: T) => void
}) {
  return <Select value={value} onValueChange={value => onChange(value as T)}>
    <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
    <SelectContent><SelectGroup>
      {(Object.keys(options) as T[]).map(key => <SelectItem key={key} value={key}>{options[key]}</SelectItem>)}
    </SelectGroup></SelectContent>
  </Select>
}
