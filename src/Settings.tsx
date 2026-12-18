import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Ban,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronLeft,
  Copy,
  Download,
  ExternalLink,
  HardDrive,
  Info,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  Monitor,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Settings as SettingsIcon,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Unlock,
  Upload,
  UserRound,
  UserRoundCheck,
  UserRoundX,
  X,
} from 'lucide-react'
import {
  api,
  derivedSecret,
  ensurePersistentStorage,
  getStoragePersistence,
  localBackupState,
  pendingCount,
  refreshAfterImport,
  sync,
  syncAll,
  type StoragePersistence,
  type User,
} from './cache'
import {
  MAX_BACKUP_BYTES,
  parseAndNormalizeBackup,
  summarizeBackup,
  type BackupPayload,
  type BackupSummary,
  type ImportMode,
  type ImportStats,
} from '../shared/backup'
import {
  Brand,
  CollapseReveal,
  DangerConfirmContent,
  Modal,
  applyTheme,
  getTheme,
  message,
  useRetainedText,
  type Theme,
} from './components/Common'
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
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './components/ui/alert-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu'
import { resolveCompletedVisibility, summarizeDeviceLabel, type CompletedVisibility, type PreferenceChange, type Preferences, type TrashRetention } from '../shared/preferences'
import { useLanguage, type LanguagePreference } from './lib/i18n'
import { ScrollArea } from './components/ScrollArea'
import { EditProfileDialog } from './components/EditProfileDialog'
import { UserAvatar } from './components/UserAvatar'

type Device = {
  id: string
  label: string
  current: boolean | number
  until?: number
  createdAt?: number
  loggedOutAt?: number | null
  loggedOut?: boolean
  canManageOthers?: boolean
}
type Token = {
  id: string
  name: string
  scope: 'read' | 'write_safe' | 'write' | string
  until: number | null
  lastUsedAt: number | null
}
type ManagedUser = {
  id: string
  username: string
  displayName: string
  role: string
  disabled: boolean
  taskCount: number
  deviceCount: number
}
type PendingInvite = {
  id: string
  username: string
  displayName: string
  until: number
}
type TrashItem = { op: string; title: string; count: number; deletedAt: string }
type PushStatus =
  | 'checking'
  | 'unsupported'
  | 'denied'
  | 'unsubscribed'
  | 'subscribed'

export type SettingsTab = '通用' | '设备与通知' | '回收站' | '应用连接' | '管理员设置' | '关于'

export function Settings({
  user,
  onProfileChange,
  close,
  leave,
  preferences,
  updatePreferences,
  display,
  setDisplay,
  initialTab = '通用',
  pageMode = false,
}: {
  user: User
  onProfileChange: (user: User) => void
  close: () => void
  leave: (logout: boolean) => Promise<void>
  preferences: Preferences
  updatePreferences: (change: Omit<PreferenceChange, 'opId'>) => void
  display: { density: string }
  setDisplay: (key: 'density', value: string) => void
  initialTab?: SettingsTab
  pageMode?: boolean
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [editingProfile, setEditingProfile] = useState(false)
  const [devices, setDevices] = useState<Device[]>([])
  const [tokens, setTokens] = useState<Token[]>([])
  const [adminUsers, setAdminUsers] = useState<ManagedUser[]>([])
  const [adminInvites, setAdminInvites] = useState<PendingInvite[]>([])
  const [allowReg, setAllowReg] = useState(false)
  const [trashItems, setTrashItems] = useState<TrashItem[]>([])
  const [secret, setSecret] = useState('')
  const [secretTarget, setSecretTarget] = useState('')
  const [copiedKey, setCopiedKey] = useState('')
  const [showTokenForm, setShowTokenForm] = useState(false)
  const [showPasswordForm, setShowPasswordForm] = useState(false)
  const [showRotateRecovery, setShowRotateRecovery] = useState(false)
  const [newRecovery, setNewRecovery] = useState('')
  const [curPwd, setCurPwd] = useState('')
  const [nextPwd, setNextPwd] = useState('')
  const [revokeOthers, setRevokeOthers] = useState(false)
  const [secretScope, setSecretScope] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ManagedUser | null>(null)
  const [confirmUsername, setConfirmUsername] = useState('')
  const [adminPassword, setAdminPassword] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [theme, setTheme] = useState<Theme>(() => getTheme())
  const [storageStatus, setStorageStatus] = useState<StoragePersistence>('unsupported')
  const [pushStatus, setPushStatus] = useState<PushStatus>('checking')
  const importInputRef = useRef<HTMLInputElement>(null)
  const [pendingImport, setPendingImport] = useState<{
    fileName: string
    payload: BackupPayload
    summary: BackupSummary
    mode: ImportMode
    backupBeforeReplace: boolean
    hasExistingData: boolean
    localPending: number
    localConflict: boolean
  } | null>(null)
  const [archiveDays, setArchiveDays] = useState<number | null>(null)
  const { preference: language, setPreference: setLanguage, t } = useLanguage()
  const displayedNotice = useRetainedText(notice)
  const displayedError = useRetainedText(error)
  const displayedRecovery = useRetainedText(newRecovery)
  const displayedSecret = useRetainedText(secret)

  const call = useCallback(
    <T = any,>(p: string, m = 'GET', b?: unknown) => api<T>(p, m, b, user.id),
    [user.id],
  )

  const loadDevicesAndTokens = useCallback(async () => {
    const [d, t] = await Promise.all([
      call<Device[]>('/account/devices'),
      call<Token[]>('/account/tokens'),
    ])
    setDevices(d)
    setTokens(t)
  }, [call])

  const loadAdmin = useCallback(async () => {
    const data = await call<{
      allowRegistration: boolean
      users: ManagedUser[]
      invites: PendingInvite[]
    }>('/admin/users')
    setAllowReg(data.allowRegistration)
    setAdminUsers(data.users)
    setAdminInvites(data.invites)
  }, [call])

  const loadTrash = useCallback(async () => {
    const rows = await call<TrashItem[]>('/account/trash')
    setTrashItems(rows)
  }, [call])

  const refreshPushStatus = useCallback(async () => {
    if (
      !('serviceWorker' in navigator) ||
      !('PushManager' in window) ||
      !('Notification' in window)
    ) {
      setPushStatus('unsupported')
      return
    }
    if (Notification.permission === 'denied') {
      setPushStatus('denied')
      return
    }
    try {
      const [reg, server] = await Promise.all([
        navigator.serviceWorker.getRegistration(),
        call<{ subscribed: boolean }>('/push/status'),
      ])
      const sub = await reg?.pushManager?.getSubscription()
      setPushStatus(
        Notification.permission === 'granted' && sub && server.subscribed
          ? 'subscribed'
          : 'unsubscribed',
      )
    } catch {
      setPushStatus('unsubscribed')
    }
  }, [call])

  useEffect(() => {
    if (tab === '设备与通知' || tab === '应用连接') {
      loadDevicesAndTokens().catch((e) => setError(message(e)))
      if (tab === '设备与通知') {
        void getStoragePersistence().then(setStorageStatus)
        void refreshPushStatus()
      }
    } else if (tab === '管理员设置' && user.role === 'admin') {
      loadAdmin().catch((e) => setError(message(e)))
    } else if (tab === '回收站') {
      loadTrash().catch((e) => setError(message(e)))
    }
  }, [tab, user.role, loadDevicesAndTokens, loadAdmin, loadTrash, refreshPushStatus])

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

  async function copyText(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(id)
      window.setTimeout(() => setCopiedKey((k) => (k === id ? '' : k)), 1800)
    } catch {
      setError('复制失败，请手动选中复制')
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
    await refreshPushStatus()
    setNotice('此设备已开启提醒。')
  }

  async function sendTestPush(delay: number) {
    try {
      await call<{ ok: boolean; scheduled?: boolean; delay?: number }>(
        '/push/test',
        'POST',
        { delay },
      )
      setNotice(
        delay > 0
          ? `已预约测试通知，将在 ${delay} 秒后推送。现在可以切到后台或锁屏等待接收。`
          : '测试通知已发送，请留意系统通知栏。若未收到，请检查系统勿扰模式或浏览器通知权限。',
      )
    } catch (e) {
      await refreshPushStatus()
      throw e
    }
  }

  function triggerBlobDownload(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  async function downloadExport(format: 'json' | 'markdown', silent = false) {
    const day = new Date().toISOString().slice(0, 10)
    if (navigator.onLine) {
      await syncAll(user.id).catch(() => {})
    }
    if (format === 'json') {
      const local = await localBackupState(user.id)
      if ((!navigator.onLine || local.pending > 0 || local.conflict) && local.snapshot) {
        const blob = new Blob([JSON.stringify(local.snapshot, null, 2)], {
          type: 'application/json; charset=utf-8',
        })
        triggerBlobDownload(blob, `mintodo-${day}.json`)
        if (!silent) {
          setNotice('已从本机最新缓存导出 JSON 备份文件（包含尚未同步的更改）。')
        }
        return
      }
    }
    const res = await fetch('/api/account/export?format=' + format, {
      cache: 'no-store',
      headers: { 'x-mintodo-account': user.id },
    })
    if (!res.ok) throw new Error('导出失败')
    const blob = await res.blob()
    triggerBlobDownload(blob, `mintodo-${day}.${format === 'json' ? 'json' : 'md'}`)
    if (!silent) {
      setNotice(format === 'json' ? '已导出 JSON 备份文件。' : '已导出 Markdown 清单。')
    }
  }

  async function handleSelectImportFile(file: File | null) {
    if (!file) return
    setError('')
    setNotice('')
    try {
      if (file.size > MAX_BACKUP_BYTES) {
        throw new Error('备份文件过大（上限 16 MB）')
      }
      const text = await file.text()
      let raw: unknown
      try {
        raw = JSON.parse(text)
      } catch {
        throw new Error('文件不是有效的 JSON 格式')
      }
      const payload = parseAndNormalizeBackup(raw)
      const summary = summarizeBackup(payload)
      const local = await localBackupState(user.id)
      const hasExistingData = local.taskCount > 0 || local.customListCount > 0
      setPendingImport({
        fileName: file.name,
        payload,
        summary,
        mode: 'merge',
        backupBeforeReplace: hasExistingData,
        hasExistingData,
        localPending: local.pending,
        localConflict: local.conflict,
      })
    } catch (e) {
      setError(message(e))
    }
  }

  async function confirmImport() {
    if (!pendingImport) return
    if (!navigator.onLine) {
      throw new Error('当前处于离线状态，请联网后再导入备份')
    }
    const current = pendingImport
    if (current.mode === 'merge') {
      await syncAll(user.id)
      const latestLocal = await localBackupState(user.id)
      if (latestLocal.conflict) {
        throw new Error('当前本机存在尚未解决的同步冲突，请先在主界面解决冲突后再执行合并导入')
      }
    } else if (current.backupBeforeReplace && current.hasExistingData) {
      await downloadExport('json', true)
    }
    const res = await call<{ ok: true; cursor: number; stats: ImportStats }>(
      '/account/import',
      'POST',
      {
        opId: crypto.randomUUID(),
        mode: current.mode,
        data: current.payload,
      },
    )
    await refreshAfterImport(user.id, current.mode)
    setPendingImport(null)
    setNotice(
      current.mode === 'replace'
        ? t('已从备份完整恢复 {lists} 个列表、{tasks} 项事项。', {
            lists: res.stats.lists,
            tasks: res.stats.tasks,
          })
        : t('已合并导入 {lists} 个列表、{tasks} 项事项。', {
            lists: res.stats.lists,
            tasks: res.stats.tasks,
          }),
    )
  }

  const navItems: { id: SettingsTab; Icon: typeof SlidersHorizontal }[] = [
    { id: '通用', Icon: SlidersHorizontal },
    { id: '设备与通知', Icon: Laptop },
    { id: '回收站', Icon: Trash2 },
    { id: '应用连接', Icon: KeyRound },
    ...(user.role === 'admin'
      ? [{ id: '管理员设置' as const, Icon: ShieldCheck }]
      : []),
    { id: '关于', Icon: Info },
  ]

  const mcpUrl = `${location.origin}/mcp`
  const displayName = user.displayName || user.username

  const content = (
    <>
      <div className="settings-layout">
        <aside className="settings-sidebar">
          <div className="settings-title">
            {pageMode ? (
              <Button
                size="icon"
                variant="ghost"
                aria-label={t('返回')}
                className="settings-back-btn"
                onClick={close}
              >
                <ChevronLeft size={18} />
              </Button>
            ) : (
              <SettingsIcon size={16} />
            )}
            <span>{t('设置')}</span>
          </div>
          <ScrollArea
            label={t('设置导航')}
            className="scroll-area-fill settings-nav-scroll"
            viewportProps={{
              className: 'settings-tabs',
              role: 'navigation',
              'aria-label': t('设置导航'),
            }}
          >
            {navItems.map(({ id, Icon }) => (
              <button
                type="button"
                key={id}
                data-active={tab === id ? '' : undefined}
                aria-current={tab === id ? 'page' : undefined}
                onClick={() => {
                  setTab(id)
                  setSecret('')
                  setSecretTarget('')
                  setError('')
                  setNotice('')
                }}
              >
                <Icon size={15} />
                <span>{t(id)}</span>
              </button>
            ))}
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <button
                  type="button"
                  className="settings-logout-tab"
                  disabled={busy}
                >
                  <LogOut size={15} />
                  <span>{t('退出此设备')}</span>
                </button>
              </AlertDialogTrigger>
              <AlertDialogContent className="confirm-dialog-modal">
                <DangerConfirmContent
                  icon={<LogOut size={18} />}
                  titleNode={<AlertDialogTitle className="confirm-dialog-title">{t('退出此设备？')}</AlertDialogTitle>}
                  descriptionNode={
                    <AlertDialogDescription className="confirm-dialog-desc">
                      {t('退出后将清除本机登录凭据，重新登录后可恢复全部云端数据。')}
                    </AlertDialogDescription>
                  }
                  banner={t('若有未同步的本地更改，需先完成同步才可退出')}
                  footer={
                    <>
                      <AlertDialogCancel className="confirm-dialog-cancel">{t('取消')}</AlertDialogCancel>
                      <AlertDialogAction
                        className="confirm-dialog-submit"
                        onClick={() =>
                          void run(async () => {
                            if (await pendingCount(user.id))
                              throw Error(t('请先同步或处理冲突，待同步内容仍保存在本机。'))
                            await leave(true)
                          })
                        }
                      >
                        {t('确认退出')}
                      </AlertDialogAction>
                    </>
                  }
                />
              </AlertDialogContent>
            </AlertDialog>
          </ScrollArea>
        </aside>

        {!pageMode && (
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('关闭')}
            className="settings-close-btn"
            onClick={close}
          >
            <X size={16} />
          </Button>
        )}

        <div className="settings-main">
          <header className="settings-header">
            <div className="settings-header-title">
              <h2 className="settings-page-title">{t(tab)}</h2>
              {tab === '管理员设置' && (
                <span
                  className={
                    'settings-env-pill' + (allowReg ? ' is-open' : ' is-closed')
                  }
                >
                  {allowReg ? <Unlock size={12} /> : <Lock size={12} />}
                  {t(
                    allowReg
                      ? '公开注册：已开启（ALLOW_REGISTRATION=true）'
                      : '公开注册：已关闭（ALLOW_REGISTRATION=false）',
                  )}
                </span>
              )}
            </div>
          </header>

          <ScrollArea label={t('设置内容')} className="scroll-area-fill settings-scroll-area" viewportProps={{ className: 'settings-content' }}>
            <div className="settings-page view-transition" key={tab}>
              <CollapseReveal open={Boolean(notice)} position="top" gap={16}>
                {displayedNotice && (
                  <div
                    className="settings-banner is-info"
                    role={notice ? 'status' : undefined}
                  >
                    {t(displayedNotice)}
                  </div>
                )}
              </CollapseReveal>
              <CollapseReveal open={Boolean(error)} position="top" gap={16}>
                {displayedError && (
                  <div
                    className="settings-banner is-error"
                    role={error ? 'alert' : undefined}
                  >
                    {t(displayedError)}
                  </div>
                )}
              </CollapseReveal>

              {tab === '通用' && (
                <>
                  <section className="settings-card settings-profile-card">
                    <div className="settings-profile-left">
                      <UserAvatar user={user} className="settings-profile-avatar" />
                      <div className="settings-profile-meta">
                        <strong>{displayName}</strong>
                        <small>@{user.username} · {t(user.role === 'admin' ? '管理员' : '个人账号')}</small>
                      </div>
                    </div>
                    <Button size="small" variant="secondary" onClick={() => setEditingProfile(true)}>
                      <Pencil size={14} />
                      {t('编辑用户信息')}
                    </Button>
                  </section>
                  <section className="settings-card">
                    <h3>{t('外观与显示')}</h3>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('外观主题')}</span>
                        <span className="settings-help">
                          {t('支持跟随系统或固定深浅色块主题')}
                        </span>
                      </div>
                      <div className="settings-segmented" role="group" aria-label={t('外观主题')}>
                        {(
                          [
                            ['system', '系统'],
                            ['light', '浅色'],
                            ['dark', '深色'],
                          ] as const
                        ).map(([val, label]) => (
                          <button
                            type="button"
                            key={val}
                            aria-pressed={theme === val}
                            className={theme === val ? 'is-active' : ''}
                            onClick={() => {
                              setTheme(val)
                              applyTheme(val)
                            }}
                          >
                            {t(label)}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('语言')}</span>
                        <span className="settings-help">
                          {t('设置整个应用的首选显示语言')}
                        </span>
                      </div>
                      <div className="settings-item-control">
                        <PreferenceSelect
                          label={t('语言')}
                          value={language}
                          options={{
                            system: t('跟随系统'),
                            'zh-CN': '简体中文',
                            'zh-TW': '繁體中文',
                            en: 'English',
                          }}
                          onChange={(value) =>
                            setLanguage(value as LanguagePreference)
                          }
                        />
                      </div>
                    </div>

                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('列表密度')}</span>
                        <span className="settings-help">
                          {t('调整任务行高与信息排布紧凑度')}
                        </span>
                      </div>
                      <div className="settings-segmented" role="group" aria-label={t('列表密度')}>
                        {(
                          [
                            ['compact', '紧凑'],
                            ['standard', '标准'],
                            ['comfortable', '宽松'],
                          ] as const
                        ).map(([val, label]) => (
                          <button
                            type="button"
                            key={val}
                            aria-pressed={display.density === val}
                            className={display.density === val ? 'is-active' : ''}
                            onClick={() => setDisplay('density', val)}
                          >
                            {t(label)}
                          </button>
                        ))}
                      </div>
                    </div>
                  </section>

                  <section className="settings-card">
                    <h3>{t('任务与启动视图')}</h3>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('显示已完成任务')}</span>
                        <span className="settings-help">
                          {t('在列表与「今天」视图中保留历史已完成事项')}
                        </span>
                      </div>
                      <div className="settings-item-control">
                        <PreferenceSelect
                          label={t('显示已完成任务')}
                          value={resolveCompletedVisibility(preferences.showCompleted)}
                          options={{
                            '1d': t('最近 1 天'),
                            '3d': t('最近 3 天'),
                            '7d': t('最近 7 天'),
                            '30d': t('最近 30 天'),
                            all: t('全部'),
                            off: t('关闭'),
                          }}
                          onChange={(showCompleted: CompletedVisibility) =>
                            updatePreferences({ showCompleted })
                          }
                        />
                      </div>
                    </div>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('启动时打开')}</span>
                        <span className="settings-help">
                          {t('设置宽屏启动时打开的视图。窄屏启动时显示主屏。')}
                        </span>
                      </div>
                      <div className="settings-item-control">
                        <PreferenceSelect
                          label={t('启动时打开')}
                          value={preferences.startView}
                          options={{
                            inbox: t('收件箱'),
                            today: t('今天'),
                            last: t('上次打开的列表'),
                          }}
                          onChange={(startView) =>
                            updatePreferences({ startView })
                          }
                        />
                      </div>
                    </div>
                  </section>

                  <section className="settings-card">
                    <h3>{t('账号安全')}</h3>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('登录密码')}</span>
                        <span className="settings-help">
                          {t('修改当前账号的登录密码，可选择同时退出其他设备')}
                        </span>
                      </div>
                      <Button
                        size="small"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          setShowPasswordForm((v) => !v)
                          setShowRotateRecovery(false)
                          setCurPwd('')
                          setNextPwd('')
                        }}
                      >
                        <KeyRound size={14} />
                        {t('修改密码')}
                      </Button>
                    </div>
                    {showPasswordForm && (
                      <form
                        className="fields settings-subform"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void run(async () => {
                            if (nextPwd.length < 8)
                              throw new Error('新密码至少需要 8 个字符')
                            const [currentSecret, newSecret] = await Promise.all([
                              derivedSecret(user.username, curPwd),
                              derivedSecret(user.username, nextPwd),
                            ])
                            await call('/account/password', 'POST', {
                              currentSecret,
                              newSecret,
                              revokeOtherDevices: revokeOthers,
                            })
                            setShowPasswordForm(false)
                            setCurPwd('')
                            setNextPwd('')
                            setRevokeOthers(false)
                            setNotice('密码已更新。')
                          })
                        }}
                      >
                        <div className="pair">
                          <label>
                            当前密码
                            <FormInput
                              type="password"
                              autoComplete="current-password"
                              required
                              value={curPwd}
                              onChange={(e) => setCurPwd(e.target.value)}
                            />
                          </label>
                          <label>
                            新密码（至少 8 位）
                            <FormInput
                              type="password"
                              autoComplete="new-password"
                              required
                              minLength={8}
                              value={nextPwd}
                              onChange={(e) => setNextPwd(e.target.value)}
                            />
                          </label>
                        </div>
                        <label className="settings-checkbox">
                          <input
                            type="checkbox"
                            checked={revokeOthers}
                            onChange={(e) => setRevokeOthers(e.target.checked)}
                          />
                          <span>同时退出其他已登录设备</span>
                        </label>
                        <div className="settings-inline-actions">
                          <Button size="small" disabled={busy}>
                            保存新密码
                          </Button>
                          <Button
                            type="button"
                            size="small"
                            variant="ghost"
                            onClick={() => setShowPasswordForm(false)}
                          >
                            取消
                          </Button>
                        </div>
                      </form>
                    )}

                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">恢复密钥</span>
                        <span className="settings-help">
                          重新生成恢复密钥后，旧恢复密钥将立即失效
                        </span>
                      </div>
                      <Button
                        size="small"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          setShowRotateRecovery((v) => !v)
                          setShowPasswordForm(false)
                          setCurPwd('')
                          setNewRecovery('')
                        }}
                      >
                        <RefreshCw size={14} />
                        轮换密钥
                      </Button>
                    </div>
                    {showRotateRecovery && (
                      <form
                        className="fields settings-subform"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void run(async () => {
                            const currentSecret = await derivedSecret(
                              user.username,
                              curPwd,
                            )
                            const r = await call<{ recovery: string }>(
                              '/account/recovery/rotate',
                              'POST',
                              { currentSecret },
                            )
                            setNewRecovery(r.recovery)
                            setShowRotateRecovery(false)
                            setCurPwd('')
                            setNotice('已生成新的恢复密钥，请立即保存。')
                          })
                        }}
                      >
                        <label>
                          验证当前密码
                          <FormInput
                            type="password"
                            autoComplete="current-password"
                            required
                            value={curPwd}
                            onChange={(e) => setCurPwd(e.target.value)}
                          />
                        </label>
                        <div className="settings-inline-actions">
                          <Button size="small" disabled={busy}>
                            确认重新生成
                          </Button>
                          <Button
                            type="button"
                            size="small"
                            variant="ghost"
                            onClick={() => setShowRotateRecovery(false)}
                          >
                            取消
                          </Button>
                        </div>
                      </form>
                    )}
                    <CollapseReveal open={Boolean(newRecovery)} position="flow" gap={14}>
                      {displayedRecovery && (
                        <div className="activation-result">
                          <div>
                            <strong>新恢复密钥仅显示一次，请妥善保存</strong>
                            <code>{displayedRecovery}</code>
                          </div>
                          <Button
                            size="small"
                            variant="secondary"
                            onClick={() => void copyText('recovery', displayedRecovery)}
                          >
                            {copiedKey === 'recovery' ? (
                              <Check size={13} />
                            ) : (
                              <Copy size={13} />
                            )}
                            {copiedKey === 'recovery' ? '已复制' : '复制'}
                          </Button>
                        </div>
                      )}
                    </CollapseReveal>
                  </section>

                  <section className="settings-card">
                    <h3>{t('数据备份、迁移与清理')}</h3>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('导出个人待办')}</span>
                        <span className="settings-help">
                          {t('导出当前账号的完整 JSON 备份或可读 Markdown 清单')}
                        </span>
                      </div>
                      <div className="settings-inline-actions">
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => run(() => downloadExport('json'))}
                        >
                          <Download size={14} />
                          {t('导出 JSON')}
                        </Button>
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => run(() => downloadExport('markdown'))}
                        >
                          <Download size={14} />
                          {t('导出 Markdown')}
                        </Button>
                      </div>
                    </div>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('导入 JSON 备份')}</span>
                        <span className="settings-help">
                          {t('从 MinTODO 导出的 JSON 备份恢复或合并列表、事项与偏好设置')}
                        </span>
                      </div>
                      <div className="settings-inline-actions">
                        <input
                          ref={importInputRef}
                          type="file"
                          accept=".json,application/json"
                          className="sr-only"
                          onChange={(e) => {
                            const file = e.target.files?.[0] ?? null
                            e.target.value = ''
                            void handleSelectImportFile(file)
                          }}
                        />
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => importInputRef.current?.click()}
                        >
                          <Upload size={14} />
                          {t('导入 JSON')}
                        </Button>
                      </div>
                    </div>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('清理历史已完成事项')}</span>
                        <span className="settings-help">
                          {preferences.trashRetention === 'off'
                            ? t('移除指定时间前已完成的整组任务')
                            : t('将指定时间前已完成的整组任务移入回收站')}
                        </span>
                      </div>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="small" variant="secondary" disabled={busy}>
                            <Trash2 size={14} />
                            {t('清理历史事项')}
                            <ChevronDown size={14} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-[11.5rem]">
                          <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
                            {t('选择清理时间范围')}
                          </DropdownMenuLabel>
                          <DropdownMenuSeparator />
                          {([30, 60, 90, 180, 365] as const).map((days) => (
                            <DropdownMenuItem
                              key={days}
                              onSelect={() => setArchiveDays(days)}
                            >
                              {t('清理 {days} 天前已完成', { days })}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <AlertDialog
                        open={archiveDays !== null}
                        onOpenChange={(open) => {
                          if (!open && !busy) setArchiveDays(null)
                        }}
                      >
                        <AlertDialogContent className="confirm-dialog-modal">
                          {archiveDays !== null && (
                            <DangerConfirmContent
                              titleNode={
                                <AlertDialogTitle className="confirm-dialog-title">
                                  {t('清理 {days} 天前已完成事项？', { days: archiveDays })}
                                </AlertDialogTitle>
                              }
                              descriptionNode={
                                <AlertDialogDescription className="confirm-dialog-desc">
                                  {t('仅清理整组均已完成且完成时间早于 {days} 天前的任务。', {
                                    days: archiveDays,
                                  })}
                                </AlertDialogDescription>
                              }
                              banner={
                                preferences.trashRetention === 'off'
                                  ? t('当前已关闭回收站，清理后将永久删除且不可恢复')
                                  : t('清理后的事项将移入回收站，保留时长以回收站设置为准')
                              }
                              footer={
                                <>
                                  <AlertDialogCancel className="confirm-dialog-cancel">
                                    {t('取消')}
                                  </AlertDialogCancel>
                                  <AlertDialogAction
                                    className="confirm-dialog-submit"
                                    onClick={() => {
                                      const days = archiveDays
                                      setArchiveDays(null)
                                      void run(async () => {
                                        const res = await call<{ archived: number }>(
                                          '/account/archive-completed',
                                          'POST',
                                          { olderThanDays: days },
                                        )
                                        await sync(user.id)
                                        setNotice(
                                          res.archived
                                            ? preferences.trashRetention === 'off'
                                              ? t('已清理 {count} 组历史已完成事项。', {
                                                  count: res.archived,
                                                })
                                              : t('已将 {count} 组历史已完成事项移入回收站。', {
                                                  count: res.archived,
                                                })
                                            : t('没有早于 {days} 天的已完成事项需要清理。', {
                                                days,
                                              }),
                                        )
                                      })
                                    }}
                                  >
                                    {t('确认清理')}
                                  </AlertDialogAction>
                                </>
                              }
                            />
                          )}
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  </section>

                </>
              )}

              {tab === '设备与通知' && (
                <>
                  <section className="settings-card">
                    <div className="settings-card-head">
                      <div>
                        <div className="settings-inline-actions">
                          <h3>{t('提醒推送')}</h3>
                          {pushStatus !== 'checking' && (
                            <span
                              className={
                                'settings-pill ' +
                                (pushStatus === 'subscribed'
                                  ? 'is-accent'
                                  : pushStatus === 'denied'
                                    ? 'is-danger'
                                    : 'is-warning')
                              }
                            >
                              {t(
                                pushStatus === 'subscribed'
                                  ? '已开启'
                                  : pushStatus === 'denied'
                                    ? '权限被拒'
                                    : pushStatus === 'unsupported'
                                      ? '不支持'
                                      : '未开启',
                              )}
                            </span>
                          )}
                        </div>
                        <p className="settings-help">
                          {t('在已安装的 PWA 中接收到期与定时提醒通知')}
                        </p>
                      </div>
                      <div className="settings-inline-actions">
                        {pushStatus === 'subscribed' ? (
                          <Button
                            size="small"
                            variant="secondary"
                            disabled={busy}
                            onClick={() =>
                              run(async () => {
                                await call('/push', 'DELETE')
                                const registration =
                                  await navigator.serviceWorker?.getRegistration()
                                await (
                                  await registration?.pushManager?.getSubscription()
                                )?.unsubscribe()
                                await refreshPushStatus()
                                setNotice('已关闭此设备的提醒。')
                              })
                            }
                          >
                            <BellOff size={14} />
                            {t('关闭通知')}
                          </Button>
                        ) : (
                          <Button
                            size="small"
                            disabled={busy}
                            onClick={() => run(subscribe)}
                          >
                            <Bell size={14} />
                            {t('开启通知')}
                          </Button>
                        )}
                      </div>
                    </div>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('测试推送通知')}</span>
                        <span className="settings-help">
                          {t(
                            pushStatus === 'subscribed'
                              ? '通过完整 Web Push 链路向当前设备发送测试通知'
                              : pushStatus === 'denied'
                                ? '浏览器通知权限已被拒绝，请在浏览器或系统设置中允许通知后重试'
                                : pushStatus === 'unsupported'
                                  ? '当前浏览器环境不支持 Web Push 通知'
                                  : '请先点击上方“开启通知”并完成推送订阅后再测试',
                          )}
                        </span>
                      </div>
                      <div className="settings-inline-actions">
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={busy || pushStatus !== 'subscribed'}
                          onClick={() => run(() => sendTestPush(0))}
                        >
                          <Send size={14} />
                          {t('测试')}
                        </Button>
                      </div>
                    </div>
                  </section>

                  <section className="settings-card">
                    <div className="settings-card-head">
                      <div>
                        <div className="settings-inline-actions">
                          <h3>{t('本地离线存储')}</h3>
                          {storageStatus !== 'unsupported' && (
                            <span
                              className={
                                'settings-pill ' +
                                (storageStatus === 'persisted'
                                  ? 'is-accent'
                                  : 'is-warning')
                              }
                            >
                              {t(storageStatus === 'persisted' ? '已开启' : '未开启')}
                            </span>
                          )}
                        </div>
                        <p className="settings-help">
                          {t(
                            storageStatus === 'persisted'
                              ? '浏览器已启用持久化存储，待同步离线编辑不易被系统清理'
                              : storageStatus === 'not-persisted'
                                ? '尚未授予持久化存储，浏览器空间紧张时可能清理离线缓存'
                                : '当前浏览器不支持查询持久化存储状态',
                          )}
                        </p>
                      </div>
                      {storageStatus !== 'unsupported' && (
                        <div className="settings-inline-actions">
                          <Button
                            size="small"
                            variant="secondary"
                            disabled={busy || storageStatus !== 'not-persisted'}
                            onClick={() =>
                              run(async () => {
                                const next = await ensurePersistentStorage(true)
                                setStorageStatus(next)
                                setNotice(
                                  next === 'persisted'
                                    ? '已启用持久化本地存储。'
                                    : '浏览器未授予持久化存储，安装 PWA 或开启通知后通常会自动授予。',
                                )
                              })
                            }
                          >
                            <HardDrive size={14} />
                            {t('申请持久存储')}
                          </Button>
                        </div>
                      )}
                    </div>
                  </section>

                  <section className="settings-card">
                    <div className="settings-card-head">
                      <h3>{t('已登录设备')}</h3>
                      <span className="settings-help">
                        {t(`共 ${devices.filter((d) => !d.loggedOut).length} 台活跃设备`)}
                      </span>
                    </div>
                    <div className="settings-list">
                      {devices.map((d) => {
                        const summary = summarizeDeviceLabel(d.label)
                        const isMobile = /iphone|ipad|android|mobile/i.test(
                          d.label,
                        )
                        const isCurrent = Boolean(d.current)
                        const isLoggedOut = Boolean(d.loggedOut)
                        return (
                          <div
                            className={
                              'settings-list-row' +
                              (isCurrent ? ' is-highlighted' : '')
                            }
                            key={d.id}
                          >
                            <span className="settings-list-icon">
                              {isMobile ? (
                                <Smartphone size={18} />
                              ) : (
                                <Monitor size={18} />
                              )}
                            </span>
                            <div className="settings-list-details">
                              <strong title={summary}>
                                <span>{isCurrent ? '当前设备' : summary}</span>
                                {isCurrent ? (
                                  <span className="settings-pill is-accent">
                                    当前设备
                                  </span>
                                ) : isLoggedOut ? (
                                  <span className="settings-pill">
                                    已退出登录
                                  </span>
                                ) : null}
                              </strong>
                              <small>
                                {isCurrent
                                  ? summary
                                  : isLoggedOut
                                    ? d.loggedOutAt
                                      ? `退出于 ${new Date(d.loggedOutAt).toLocaleDateString('zh-CN')}`
                                      : '已退出登录'
                                    : d.until && d.until > Date.now()
                                      ? '已记住设备 · 支持离线缓存'
                                      : '临时会话'}
                              </small>
                            </div>
                            {!isCurrent && (
                              <div className="settings-list-actions">
                                {isLoggedOut ? (
                                  <Button
                                    size="small"
                                    variant="secondary"
                                    disabled={busy}
                                    onClick={() =>
                                      run(async () => {
                                        await call(
                                          '/account/devices/' + d.id,
                                          'DELETE',
                                        )
                                        await loadDevicesAndTokens()
                                      })
                                    }
                                  >
                                    <Trash2 size={14} />
                                    {t('移除')}
                                  </Button>
                                ) : (
                                  <AlertDialog>
                                    <AlertDialogTrigger asChild>
                                      <Button
                                        type="button"
                                        size="small"
                                        variant="danger"
                                        disabled={busy}
                                      >
                                        <LogOut size={14} />
                                        {t('退出登出')}
                                      </Button>
                                    </AlertDialogTrigger>
                                    <AlertDialogContent className="confirm-dialog-modal">
                                      <DangerConfirmContent
                                        icon={<LogOut size={18} />}
                                        titleNode={
                                          <AlertDialogTitle className="confirm-dialog-title">
                                            {t('退出设备「{device}」的登录？', {
                                              device: summary,
                                            })}
                                          </AlertDialogTitle>
                                        }
                                        descriptionNode={
                                          <AlertDialogDescription className="confirm-dialog-desc">
                                            {t(
                                              '该设备的登录状态将立即失效，重新登录后可恢复云端同步。',
                                            )}
                                          </AlertDialogDescription>
                                        }
                                        banner={t(
                                          '若该设备存在未同步的本地更改，退出后将无法自动上传',
                                        )}
                                        footer={
                                          <>
                                            <AlertDialogCancel className="confirm-dialog-cancel">
                                              {t('取消')}
                                            </AlertDialogCancel>
                                            <AlertDialogAction
                                              className="confirm-dialog-submit"
                                              variant="dangerSolid"
                                              onClick={() =>
                                                void run(async () => {
                                                  await call(
                                                    '/account/devices/' + d.id,
                                                    'DELETE',
                                                  )
                                                  await loadDevicesAndTokens()
                                                })
                                              }
                                            >
                                              {t('确认退出')}
                                            </AlertDialogAction>
                                          </>
                                        }
                                      />
                                    </AlertDialogContent>
                                  </AlertDialog>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </section>
                </>
              )}

              {tab === '应用连接' && (
                <>
                  <section className="settings-card">
                    <div className="settings-card-head">
                      <div>
                        <h3>Streamable HTTP MCP 端点</h3>
                        <p className="settings-help">
                          使用 Bearer 应用令牌接入 Agent 读取或更新待办事项
                        </p>
                      </div>
                      <Button
                        size="small"
                        onClick={() => setShowTokenForm((v) => !v)}
                      >
                        <Plus size={14} />
                        创建应用令牌
                      </Button>
                    </div>
                    <div className="settings-endpoint-bar">
                      <code>{mcpUrl}</code>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="mcp-copy-btn"
                        aria-label={copiedKey === 'mcp' ? '已复制' : '复制地址'}
                        title={copiedKey === 'mcp' ? '已复制' : '复制地址'}
                        onClick={() => void copyText('mcp', mcpUrl)}
                      >
                        {copiedKey === 'mcp' ? <Check size={14} /> : <Copy size={14} />}
                      </Button>
                    </div>

                    {showTokenForm && (
                      <form
                        className="fields settings-subform"
                        onSubmit={(e) => {
                          e.preventDefault()
                          const formEl = e.currentTarget
                          const f = new FormData(formEl)
                          const connName = String(f.get('name') ?? '')
                          void run(async () => {
                            const r = await call<{ token: string }>(
                              '/account/tokens',
                              'POST',
                              {
                                name: connName,
                                scope: f.get('scope'),
                                until: f.get('days')
                                  ? Date.now() + Number(f.get('days')) * 86400000
                                  : null,
                              },
                            )
                            setSecret(r.token)
                            setSecretTarget(connName)
                            setSecretScope(String(f.get('scope') ?? 'read'))
                            setShowTokenForm(false)
                            formEl.reset()
                            await loadDevicesAndTokens()
                          })
                        }}
                      >
                        <label>
                          连接名称
                          <FormInput
                            name="name"
                            placeholder="例如，桌面 Agent"
                            required
                          />
                        </label>
                        <div className="pair">
                          <label>
                            权限
                            <select name="scope" defaultValue="read">
                              <option value="read">只读</option>
                              <option value="write_safe">读写（禁止删除）</option>
                              <option value="write">完整读写</option>
                              <option value="calendar">仅日历订阅 (.ics)</option>
                            </select>
                          </label>
                          <label>
                            有效期
                            <select name="days" defaultValue="30">
                              <option value="30">30 天</option>
                              <option value="90">90 天</option>
                              <option value="">长期</option>
                            </select>
                          </label>
                        </div>
                        <div className="settings-inline-actions">
                          <Button size="small" disabled={busy}>
                            <KeyRound size={14} />
                            生成令牌
                          </Button>
                          <Button
                            type="button"
                            size="small"
                            variant="ghost"
                            onClick={() => setShowTokenForm(false)}
                          >
                            取消
                          </Button>
                        </div>
                      </form>
                    )}

                    <CollapseReveal open={Boolean(secret)} position="flow" gap={14}>
                      {displayedSecret && (
                        <div className="activation-result">
                          <div>
                            <strong>
                              请立即保存令牌「{secretTarget}」，仅显示一次
                            </strong>
                            <code>
                              {secretScope === 'calendar'
                                ? `${location.origin}/api/calendar.ics?token=${displayedSecret}`
                                : displayedSecret}
                            </code>
                          </div>
                          <Button
                            size="small"
                            variant="secondary"
                            onClick={() =>
                              void copyText(
                                'token',
                                secretScope === 'calendar'
                                  ? `${location.origin}/api/calendar.ics?token=${displayedSecret}`
                                  : displayedSecret,
                              )
                            }
                          >
                            {copiedKey === 'token' ? <Check size={13} /> : <Copy size={13} />}
                            {copiedKey === 'token' ? '已复制' : '复制'}
                          </Button>
                        </div>
                      )}
                    </CollapseReveal>
                  </section>

                  <section className="settings-card">
                    <div className="settings-card-head">
                      <h3>已授权应用令牌</h3>
                      <span className="settings-help">
                        共 {tokens.length} 个活跃令牌
                      </span>
                    </div>
                    {tokens.length === 0 ? (
                      <p className="settings-empty">暂无应用令牌</p>
                    ) : (
                      <div className="settings-list">
                        {tokens.map((token) => (
                          <div className="settings-list-row" key={token.id}>
                            <span className="settings-list-icon">
                              <KeyRound size={17} />
                            </span>
                            <div className="settings-list-details">
                              <strong>
                                <span>{token.name}</span>
                                <span
                                  className={
                                    'settings-pill' +
                                    (token.scope !== 'read' ? ' is-accent' : '')
                                  }
                                >
                                  {token.scope === 'read'
                                    ? '只读'
                                    : token.scope === 'write_safe'
                                      ? '读写（禁删）'
                                      : token.scope === 'calendar'
                                        ? '日历订阅'
                                        : '完整读写'}
                                </span>
                              </strong>
                              <small>
                                {token.until
                                  ? `有效期至 ${new Date(token.until).toLocaleDateString('zh-CN')}`
                                  : '长期有效'}
                                {' · '}
                                {token.lastUsedAt
                                  ? `最近使用 ${new Date(token.lastUsedAt).toLocaleString('zh-CN')}`
                                  : '尚未使用'}
                                {token.scope === 'write'
                                  ? ' · 读取 / 写入 / 批量 / 删除 / 撤销'
                                  : token.scope === 'write_safe'
                                    ? ' · 读取 / 写入 / 批量 / 恢复（禁删）'
                                    : token.scope === 'calendar'
                                      ? ' · 仅 iCal (.ics) 日历订阅'
                                      : ' · 只读查询 / 日程 / 增量同步'}
                              </small>
                            </div>
                            <div className="settings-list-actions">
                              <AlertDialog>
                                <AlertDialogTrigger asChild>
                                  <Button
                                    type="button"
                                    size="small"
                                    variant="danger"
                                    aria-label={t('撤销 {name}', { name: token.name })}
                                    disabled={busy}
                                  >
                                    <Ban size={14} />
                                    {t('撤销')}
                                  </Button>
                                </AlertDialogTrigger>
                                <AlertDialogContent className="confirm-dialog-modal">
                                  <DangerConfirmContent
                                    icon={<Ban size={18} />}
                                    titleNode={
                                      <AlertDialogTitle className="confirm-dialog-title">
                                        {t('撤销应用令牌「{name}」？', {
                                          name: token.name,
                                        })}
                                      </AlertDialogTitle>
                                    }
                                    descriptionNode={
                                      <AlertDialogDescription className="confirm-dialog-desc">
                                        {t(
                                          '撤销后该令牌将立即失效，使用此令牌的外部应用或 Agent 将无法继续访问你的数据。',
                                        )}
                                      </AlertDialogDescription>
                                    }
                                    banner={t(
                                      '此操作不可撤销 · 如需继续接入请重新创建令牌',
                                    )}
                                    footer={
                                      <>
                                        <AlertDialogCancel className="confirm-dialog-cancel">
                                          {t('取消')}
                                        </AlertDialogCancel>
                                        <AlertDialogAction
                                          className="confirm-dialog-submit"
                                          variant="dangerSolid"
                                          onClick={() =>
                                            void run(async () => {
                                              await call(
                                                '/account/tokens/' + token.id,
                                                'DELETE',
                                              )
                                              setSecret('')
                                              await loadDevicesAndTokens()
                                            })
                                          }
                                        >
                                          {t('确认撤销')}
                                        </AlertDialogAction>
                                      </>
                                    }
                                  />
                                </AlertDialogContent>
                              </AlertDialog>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}

              {tab === '管理员设置' && user.role === 'admin' && (
                <>
                  <section className="settings-card">
                    <form
                      className="fields"
                      onSubmit={(e) => {
                        e.preventDefault()
                        const formEl = e.currentTarget
                        const f = new FormData(formEl)
                        const uname = String(f.get('username') ?? '').trim()
                        const dname = String(f.get('displayName') ?? '').trim()
                        void run(async () => {
                          const r = await call<{
                            code: string
                            username: string
                          }>('/admin/invite', 'POST', {
                            username: uname,
                            displayName: dname || undefined,
                            expiresInHours: 72,
                          })
                          setSecret(r.code)
                          setSecretTarget(r.username)
                          formEl.reset()
                          await loadAdmin()
                        })
                      }}
                    >
                      <div className="settings-card-head">
                        <div>
                          <h3>创建待激活账户</h3>
                          <p className="settings-help">
                            关闭公开注册时，由管理员指定用户名生成一次性激活码（72 小时有效）
                          </p>
                        </div>
                        <Button size="small" disabled={busy}>
                          <KeyRound size={14} />
                          生成激活码
                        </Button>
                      </div>
                      <div className="pair">
                        <label>
                          用户名
                          <FormInput
                            name="username"
                            placeholder="例如 alice"
                            required
                          />
                        </label>
                        <label>
                          显示名称（可选）
                          <FormInput name="displayName" placeholder="例如 Alice" />
                        </label>
                      </div>
                    </form>

                    <CollapseReveal open={Boolean(secret)} position="flow" gap={14}>
                      {displayedSecret && (
                        <div className="activation-result">
                          <div>
                            <strong>
                              激活码仅显示一次，请发送给用户 @{secretTarget}
                            </strong>
                            <code>{displayedSecret}</code>
                          </div>
                          <Button
                            size="small"
                            variant="secondary"
                            onClick={() => void copyText('invite', displayedSecret)}
                          >
                            {copiedKey === 'invite' ? <Check size={13} /> : <Copy size={13} />}
                            {copiedKey === 'invite' ? '已复制' : '复制'}
                          </Button>
                        </div>
                      )}
                    </CollapseReveal>

                    {adminInvites.length > 0 && (
                      <div className="settings-list">
                        {adminInvites.map((inv) => (
                          <div className="settings-list-row" key={inv.id}>
                            <span className="settings-list-icon">
                              <UserRound size={17} />
                            </span>
                            <div className="settings-list-details">
                              <strong>
                                <span>{inv.displayName}</span>
                                <span className="settings-pill is-warning">
                                  待激活
                                </span>
                              </strong>
                              <small>
                                @{inv.username} · 有效期至{' '}
                                {new Date(inv.until).toLocaleString('zh-CN', {
                                  month: '2-digit',
                                  day: '2-digit',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </small>
                            </div>
                            <div className="settings-list-actions">
                              <Button
                                size="small"
                                variant="secondary"
                                disabled={busy}
                                onClick={() =>
                                  run(async () => {
                                    await call(
                                      '/admin/invites/' + encodeURIComponent(inv.id),
                                      'DELETE',
                                    )
                                    await loadAdmin()
                                  })
                                }
                              >
                                取消
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="settings-card">
                    <div className="settings-card-head">
                      <h3>已有用户</h3>
                      <span className="settings-help">
                        共 {adminUsers.length} 位用户
                      </span>
                    </div>
                    <div className="settings-list">
                      {adminUsers.map((entry) => {
                        const isSelf = entry.id === user.id
                        return (
                          <div
                            className={
                              'settings-list-row' +
                              (isSelf ? ' is-highlighted' : '')
                            }
                            key={entry.id}
                          >
                            <span className="settings-list-icon">
                              <UserRound size={17} />
                            </span>
                            <div className="settings-list-details">
                              <strong>
                                <span className={entry.disabled ? 'muted' : ''}>
                                  {entry.displayName}
                                </span>
                                {isSelf && (
                                  <span className="settings-pill is-accent">
                                    当前账号
                                  </span>
                                )}
                                {entry.disabled && (
                                  <span className="settings-pill is-danger">
                                    已禁用
                                  </span>
                                )}
                              </strong>
                              <small>
                                @{entry.username} ·{' '}
                                {entry.role === 'admin' ? '管理员' : '普通用户'}{' '}
                                · {entry.taskCount} 项任务 · {entry.deviceCount}{' '}
                                台设备
                              </small>
                            </div>
                            {!isSelf && (
                              <div className="settings-list-actions">
                                <Button
                                  size="small"
                                  variant={entry.disabled ? 'default' : 'secondary'}
                                  disabled={busy}
                                  onClick={() =>
                                    run(async () => {
                                      await call('/admin/users/' + entry.id, 'PATCH', {
                                        disabled: !entry.disabled,
                                      })
                                      setNotice(
                                        entry.disabled
                                          ? `已启用用户「${entry.displayName}」`
                                          : `已禁用用户「${entry.displayName}」`,
                                      )
                                      await loadAdmin()
                                    })
                                  }
                                >
                                  {entry.disabled ? (
                                    <UserRoundCheck size={13} />
                                  ) : (
                                    <UserRoundX size={13} />
                                  )}
                                  {entry.disabled ? '启用' : '禁用'}
                                </Button>
                                <Button
                                  size="small"
                                  variant="danger"
                                  disabled={busy}
                                  onClick={() => {
                                    setConfirmUsername('')
                                    setAdminPassword('')
                                    setDeleteTarget(entry)
                                  }}
                                >
                                  <Trash2 size={13} />
                                  删除
                                </Button>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </section>

                  {deleteTarget && (
                    <Modal
                      title={`删除用户「${deleteTarget.username}」`}
                      close={() => setDeleteTarget(null)}
                    >
                      <p className="muted">
                        此操作将永久删除该用户的全部待办列表、任务、设备会话与应用令牌，且无法撤销。
                      </p>
                      <form
                        className="fields"
                        style={{ marginTop: 14 }}
                        onSubmit={(e) => {
                          e.preventDefault()
                          void run(async () => {
                            const sec = await derivedSecret(
                              user.username,
                              adminPassword,
                            )
                            await call('/admin/users/' + deleteTarget.id, 'DELETE', {
                              confirmationUsername: confirmUsername,
                              secret: sec,
                            })
                            setDeleteTarget(null)
                            setNotice(`已删除用户 @${deleteTarget.username}`)
                            await loadAdmin()
                          })
                        }}
                      >
                        <label>
                          请输入目标用户名确认（{deleteTarget.username}）
                          <FormInput
                            value={confirmUsername}
                            onChange={(e) => setConfirmUsername(e.target.value)}
                            placeholder={deleteTarget.username}
                            required
                          />
                        </label>
                        <label>
                          当前管理员密码
                          <FormInput
                            type="password"
                            value={adminPassword}
                            onChange={(e) => setAdminPassword(e.target.value)}
                            autoComplete="current-password"
                            required
                          />
                        </label>
                        <div className="settings-inline-actions" style={{ justifyContent: 'flex-end' }}>
                          <Button
                            type="button"
                            variant="secondary"
                            size="small"
                            onClick={() => setDeleteTarget(null)}
                          >
                            取消
                          </Button>
                          <Button
                            type="submit"
                            variant="dangerSolid"
                            size="small"
                            disabled={
                              busy ||
                              confirmUsername.trim().toLowerCase() !==
                                deleteTarget.username.toLowerCase() ||
                              !adminPassword
                            }
                          >
                            确认永久删除
                          </Button>
                        </div>
                      </form>
                    </Modal>
                  )}
                </>
              )}

              {tab === '回收站' && (
                <section className="settings-card">
                  <div className="settings-card-head">
                    <div>
                      <h3>回收站</h3>
                      <p className="settings-help">
                        {(preferences.trashRetention ?? '30d') === 'off'
                          ? '已关闭回收站，删除事项或列表时将直接永久移除'
                          : (preferences.trashRetention ?? '30d') === 'forever'
                            ? '已删除的事项与列表将永久保留在回收站'
                            : `已删除的事项与列表将在回收站保留 ${(preferences.trashRetention ?? '30d') === '7d' ? 7 : (preferences.trashRetention ?? '30d') === '365d' ? 365 : 30} 天`}
                      </p>
                    </div>
                    <div className="settings-trash-retention">
                      <Select
                        value={preferences.trashRetention ?? '30d'}
                        onValueChange={(value) => {
                          void run(async () => {
                            await updatePreferences({
                              trashRetention: value as TrashRetention,
                            })
                            await loadTrash()
                          })
                        }}
                        disabled={busy}
                      >
                        <SelectTrigger aria-label="回收站保存时间" className="settings-select-trigger">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="7d">7 天</SelectItem>
                            <SelectItem value="30d">30 天</SelectItem>
                            <SelectItem value="365d">365 天</SelectItem>
                            <SelectItem value="forever">永久</SelectItem>
                            <SelectItem value="off">关闭</SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  {trashItems.length === 0 ? (
                    <p className="settings-empty">回收站为空</p>
                  ) : (
                    <div className="settings-list">
                      {trashItems.map((item) => (
                        <div className="settings-list-row" key={item.op}>
                          <span className="settings-list-icon">
                            <Trash2 size={17} />
                          </span>
                          <div className="settings-list-details">
                            <strong>{item.title}</strong>
                            <small>
                              共 {item.count} 项 · 删除于{' '}
                              {new Date(item.deletedAt).toLocaleDateString('zh-CN')}
                            </small>
                          </div>
                          <div className="settings-list-actions">
                            <Button
                              size="small"
                              variant="secondary"
                              disabled={busy}
                              onClick={() =>
                                run(async () => {
                                  await call(
                                    '/account/trash/' + item.op + '/restore',
                                    'POST',
                                  )
                                  await loadTrash()
                                  await sync(user.id)
                                  setNotice(`已恢复「${item.title}」`)
                                })
                              }
                            >
                              <RotateCcw size={14} />
                              恢复
                            </Button>
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button
                                  type="button"
                                  size="small"
                                  variant="danger"
                                  disabled={busy}
                                >
                                  <Trash2 size={14} />
                                  永久删除
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent className="confirm-dialog-modal">
                                <DangerConfirmContent
                                  titleNode={<AlertDialogTitle className="confirm-dialog-title">永久删除「{item.title}」？</AlertDialogTitle>}
                                  descriptionNode={
                                    <AlertDialogDescription className="confirm-dialog-desc">
                                      将从回收站彻底移除该记录及其关联数据，无法再次恢复。
                                    </AlertDialogDescription>
                                  }
                                  banner="此操作不可撤销 · 删除后无法恢复"
                                  footer={
                                    <>
                                      <AlertDialogCancel className="confirm-dialog-cancel">取消</AlertDialogCancel>
                                      <AlertDialogAction
                                        className="confirm-dialog-submit"
                                        variant="dangerSolid"
                                        onClick={() =>
                                          void run(async () => {
                                            await call(
                                              '/account/trash/' + item.op,
                                              'DELETE',
                                            )
                                            await loadTrash()
                                          })
                                        }
                                      >
                                        永久删除
                                      </AlertDialogAction>
                                    </>
                                  }
                                />
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}
              {tab === '关于' && (
                <section className="settings-card" aria-label="MinTODO">
                  <Brand />
                  <p className="settings-help">支持离线编辑和多设备同步的自托管待办应用。</p>
                  <div className="settings-item">
                    <span className="settings-item-title">应用版本</span>
                    <span className="settings-help">{__APP_VERSION__}</span>
                  </div>
                  <div className="settings-item">
                    <span className="settings-item-title">项目仓库</span>
                    <Button asChild variant="secondary" size="small">
                      <a href="https://github.com/gouou7/MinTODO" target="_blank" rel="noopener noreferrer">
                        GitHub <ExternalLink size={14} />
                      </a>
                    </Button>
                  </div>
                </section>
              )}
            </div>
          </ScrollArea>
        </div>
      </div>
      {editingProfile && (
        <EditProfileDialog
          user={user}
          close={() => setEditingProfile(false)}
          onSaved={(profile) => {
            onProfileChange(profile)
            setEditingProfile(false)
            setNotice('已保存用户信息。')
          }}
        />
      )}
      {pendingImport && (
        <Modal
          title={t('导入 JSON 备份')}
          close={() => !busy && setPendingImport(null)}
          className="import-preview-modal"
        >
          <div className="import-preview">
            <div className="import-preview-meta">
              <strong className="import-preview-filename">{pendingImport.fileName}</strong>
              {pendingImport.summary.exportedAt && (
                <span className="settings-help">
                  {t('导出时间：{time}', {
                    time: new Date(pendingImport.summary.exportedAt).toLocaleString(),
                  })}
                </span>
              )}
            </div>
            <div className="import-preview-stats">
              <div className="import-stat-chip">
                <strong>{pendingImport.summary.customLists}</strong>
                <span>{t('自建列表')}</span>
              </div>
              <div className="import-stat-chip">
                <strong>{pendingImport.summary.sections}</strong>
                <span>{t('分区')}</span>
              </div>
              <div className="import-stat-chip">
                <strong>{pendingImport.summary.tasks}</strong>
                <span>
                  {t('事项（已完成 {done}）', {
                    done: pendingImport.summary.completedTasks,
                  })}
                </span>
              </div>
              {(pendingImport.summary.smartLists > 0 ||
                pendingImport.summary.templates > 0) && (
                <div className="import-stat-chip">
                  <strong>
                    {pendingImport.summary.smartLists + pendingImport.summary.templates}
                  </strong>
                  <span>{t('智能列表与模板')}</span>
                </div>
              )}
            </div>

            <div className="import-mode-group" role="radiogroup" aria-label={t('导入方式')}>
              <label
                className={
                  'import-mode-option' +
                  (pendingImport.mode === 'merge' ? ' is-selected' : '')
                }
              >
                <input
                  type="radio"
                  name="import-mode"
                  checked={pendingImport.mode === 'merge'}
                  onChange={() =>
                    setPendingImport((prev) => (prev ? { ...prev, mode: 'merge' } : null))
                  }
                />
                <div className="import-mode-copy">
                  <strong>{t('合并到当前账号（推荐）')}</strong>
                  <span>
                    {t(
                      '保留现有全部待办与全局设置；收件箱事项并入当前收件箱，其余列表、智能列表与模板追加导入。',
                    )}
                  </span>
                </div>
              </label>

              <label
                className={
                  'import-mode-option is-danger' +
                  (pendingImport.mode === 'replace' ? ' is-selected' : '')
                }
              >
                <input
                  type="radio"
                  name="import-mode"
                  checked={pendingImport.mode === 'replace'}
                  onChange={() =>
                    setPendingImport((prev) =>
                      prev ? { ...prev, mode: 'replace' } : null,
                    )
                  }
                />
                <div className="import-mode-copy">
                  <strong>{t('覆盖当前账号（完整恢复）')}</strong>
                  <span>
                    {t(
                      '清空当前账号全部列表、事项与回收站，完整还原备份中的工作区、完成时间与偏好设置。',
                    )}
                  </span>
                </div>
              </label>
            </div>

            <CollapseReveal
              open={pendingImport.mode === 'merge' && pendingImport.localConflict}
              position="flow"
              gap={14}
            >
              <div
                className="confirm-dialog-banner"
                role={
                  pendingImport.mode === 'merge' && pendingImport.localConflict
                    ? 'alert'
                    : undefined
                }
              >
                <AlertTriangle size={15} />
                <span>
                  {t(
                    '当前本机存在尚未解决的同步冲突，请先在主界面解决冲突后再执行合并导入。',
                  )}
                </span>
              </div>
            </CollapseReveal>

            <CollapseReveal
              open={pendingImport.mode === 'replace'}
              position="flow"
              gap={14}
            >
              <div className="import-preview">
                <div
                  className="confirm-dialog-banner"
                  role={pendingImport.mode === 'replace' ? 'alert' : undefined}
                >
                  <AlertTriangle size={15} />
                  <span>
                    {pendingImport.localPending > 0 || pendingImport.localConflict
                      ? t(
                          '覆盖后将清空当前账号现有的全部待办、回收站及本机未同步的更改，此操作不可撤销。',
                        )
                      : t(
                          '覆盖后将清空当前账号现有的全部待办与回收站记录，此操作不可撤销。',
                        )}
                  </span>
                </div>
                {pendingImport.hasExistingData && (
                  <label className="settings-checkbox">
                    <input
                      type="checkbox"
                      checked={pendingImport.backupBeforeReplace}
                      onChange={(e) =>
                        setPendingImport((prev) =>
                          prev
                            ? { ...prev, backupBeforeReplace: e.target.checked }
                            : null,
                        )
                      }
                    />
                    <span>{t('覆盖前先自动下载一份当前账号的 JSON 备份')}</span>
                  </label>
                )}
              </div>
            </CollapseReveal>

            <div className="confirm-dialog-actions">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => setPendingImport(null)}
              >
                {t('取消')}
              </Button>
              <Button
                type="button"
                variant={pendingImport.mode === 'replace' ? 'dangerSolid' : 'default'}
                disabled={
                  busy ||
                  (pendingImport.mode === 'merge' && pendingImport.localConflict)
                }
                onClick={() => void run(confirmImport)}
              >
                {pendingImport.mode === 'replace'
                  ? t('确认覆盖恢复')
                  : t('确认合并导入')}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )

  if (pageMode) {
    return (
      <section className="settings-page-shell" aria-label={t('设置')}>
        {content}
      </section>
    )
  }

  return (
    <Modal title={t('设置')} close={close} bare className="settings-modal">
      {content}
    </Modal>
  )
}

function PreferenceSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: Record<T, string>
  onChange: (value: T) => void
}) {
  return (
    <Select value={value} onValueChange={(value) => onChange(value as T)}>
      <SelectTrigger aria-label={label} className="settings-select-trigger">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {(Object.keys(options) as T[]).map((key) => (
            <SelectItem key={key} value={key}>
              {options[key]}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
