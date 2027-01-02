import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  HardDrive,
  Info,
  KeyRound,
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
  UserRoundCog,
  UserRoundPlus,
  UserRoundX,
  X,
} from 'lucide-react'
import {
  api,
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
import { pendingAttachments } from './attachment-cache'
import { MAX_ZIP_BYTES } from '../shared/attachments'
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
import { AccountSecurity } from './components/AccountSecurity'
import { SecurityVerification, useSecurityStatus } from './components/SecurityFields'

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

function AdminVerification({ user, target, close, onVerified }: {
  user: User; target: string; close: () => void; onVerified: (proof: string) => void
}) {
  const { status, error } = useSecurityStatus(user.id)
  if (!status) return <p className={error ? 'error' : 'muted'}>{error || '正在载入安全设置…'}</p>
  return <SecurityVerification user={user} action="admin-delete" target={target} status={status}
    onCancel={close} onVerified={({ proof }) => onVerified(proof)} />
}

export type SettingsTab = '通用' | '账户与安全' | '回收站' | '应用连接' | '管理员设置' | '关于'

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
  const [allowReg, setAllowReg] = useState<boolean | null>(null)
  const [showInviteForm, setShowInviteForm] = useState(false)
  const [trashItems, setTrashItems] = useState<TrashItem[]>([])
  const [secret, setSecret] = useState('')
  const [secretTarget, setSecretTarget] = useState('')
  const [copiedKey, setCopiedKey] = useState('')
  const [showTokenForm, setShowTokenForm] = useState(false)
  const [secretScope, setSecretScope] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ManagedUser | null>(null)
  const [confirmUsername, setConfirmUsername] = useState('')
  const [verifyAdminDelete, setVerifyAdminDelete] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [theme, setTheme] = useState<Theme>(() => getTheme())
  const [storageStatus, setStorageStatus] = useState<StoragePersistence>('unsupported')
  const [pushStatus, setPushStatus] = useState<PushStatus>('checking')
  const addUserButtonRef = useRef<HTMLButtonElement>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const [pendingImport, setPendingImport] = useState<{
    fileName: string
    opId: string
    zip?: File
    payload: BackupPayload
    summary: BackupSummary
    mode: ImportMode
    backupBeforeReplace: boolean
    hasExistingData: boolean
    localPending: number
    localConflict: boolean
  } | null>(null)
  const [archiveDays, setArchiveDays] = useState<number | null>(null)
  const { preference: language, setPreference: setLanguage, locale, t } = useLanguage()
  const displayedNotice = useRetainedText(notice)
  const displayedError = useRetainedText(error)
  const displayedSecret = useRetainedText(secret)

  const call = useCallback(
    <T = any,>(p: string, m = 'GET', b?: unknown) => api<T>(p, m, b, user.id),
    [user.id],
  )

  const loadDevices = useCallback(async () => {
    setDevices(await call<Device[]>('/account/devices'))
  }, [call])

  const loadTokens = useCallback(async () => {
    setTokens(await call<Token[]>('/account/tokens'))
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
    if (tab === '通用') {
      void getStoragePersistence().then(setStorageStatus)
      void refreshPushStatus()
    } else if (tab === '账户与安全') {
      loadDevices().catch((e) => setError(message(e)))
    } else if (tab === '应用连接') {
      loadTokens().catch((e) => setError(message(e)))
    } else if (tab === '管理员设置' && user.role === 'admin') {
      loadAdmin().catch((e) => setError(message(e)))
    } else if (tab === '回收站') {
      loadTrash().catch((e) => setError(message(e)))
    }
  }, [tab, user.role, loadDevices, loadTokens, loadAdmin, loadTrash, refreshPushStatus])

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
      throw Error('当前浏览器不支持推送通知。iPhone 请先添加到主屏幕后再试。')
    if ((await Notification.requestPermission()) !== 'granted')
      throw Error('请在系统设置中允许 MinTODO 发送通知。')
    const registration =
      (await navigator.serviceWorker.getRegistration()) &&
      (await navigator.serviceWorker.ready)
    if (!registration) throw Error('当前环境未注册后台服务，无法启用通知。')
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

  async function downloadExport(format: 'json' | 'markdown' | 'zip', silent = false) {
    const day = new Date().toISOString().slice(0, 10)
    if (navigator.onLine) {
      await syncAll(user.id).catch(() => {})
    }
    if (format === 'zip') {
      const local = await localBackupState(user.id)
      if (!navigator.onLine || local.pending || local.conflict)
        throw new Error('完整 ZIP 备份需要联网并同步所有更改')
    }
    if (format === 'json') {
      const local = await localBackupState(user.id)
      if ((!navigator.onLine || local.pending > 0 || local.conflict) && local.snapshot) {
        const blob = new Blob([JSON.stringify(local.snapshot, null, 2)], {
          type: 'application/json; charset=utf-8',
        })
        triggerBlobDownload(blob, `mintodo-${day}.json`)
        if (!silent) {
          setNotice('已从本机最新缓存导出 JSON 备份（含未同步更改）')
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
    triggerBlobDownload(blob, `mintodo-${day}.${format === 'markdown' ? 'md' : format}`)
    if (!silent) {
      setNotice(format === 'zip' ? '已导出 ZIP 备份' : format === 'json' ? '已导出 JSON 备份' : '已导出 Markdown 清单')
    }
  }

  async function handleSelectImportFile(file: File | null) {
    if (!file) return
    setError('')
    setNotice('')
    try {
      const isZip = /\.zip$/i.test(file.name)
      if (file.size > (isZip ? MAX_ZIP_BYTES : MAX_BACKUP_BYTES))
        throw new Error(isZip ? 'ZIP 备份文件过大（上限 96 MiB）' : '备份文件过大（上限 16 MB）')
      let raw: unknown
      try {
        if (isZip) {
          const { strFromU8, unzipSync } = await import('fflate')
          const files = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter(entry) {
            return entry.name === 'backup.json' && entry.compression === 0 &&
              entry.size === entry.originalSize && entry.size <= MAX_BACKUP_BYTES
          } })
          raw = JSON.parse(strFromU8(files['backup.json']))
        } else {
          raw = JSON.parse(await file.text())
        }
      } catch {
        throw new Error(isZip ? '文件不是有效的 MinTODO ZIP 备份' : '文件不是有效的 JSON 格式')
      }
      const payload = parseAndNormalizeBackup(raw)
      const summary = summarizeBackup(payload)
      const local = await localBackupState(user.id)
      const hasExistingData = local.taskCount > 0 || local.customListCount > 0
      setPendingImport({
        fileName: file.name,
        opId: crypto.randomUUID(),
        ...(isZip ? { zip: file } : {}),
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
        throw new Error('当前本机存在未解决的同步冲突，请先在主界面解决后再合并导入')
      }
    } else if (current.backupBeforeReplace && current.hasExistingData) {
      await downloadExport('zip', true)
    }
    if (current.mode === 'replace' && await pendingAttachments(user.id))
      throw new Error('请先同步待上传或待移除的图片，再覆盖恢复')
    type ImportResult = { ok: true; cursor: number; stats: ImportStats }
    const res = current.zip
      ? await call<ImportResult>(
          '/account/import-zip?' + new URLSearchParams({ opId: current.opId, mode: current.mode }),
          'POST', current.zip.slice(0, current.zip.size, 'application/zip'),
        )
      : await call<ImportResult>('/account/import', 'POST', {
          opId: current.opId, mode: current.mode, data: current.payload,
        })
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
    { id: '账户与安全', Icon: ShieldCheck },
    { id: '回收站', Icon: Trash2 },
    { id: '应用连接', Icon: KeyRound },
    ...(user.role === 'admin'
      ? [{ id: '管理员设置' as const, Icon: UserRoundCog }]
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
                <ArrowLeft size={18} />
              </Button>
            ) : (
              <SettingsIcon size={16} />
            )}
            <span>{t('设置')}</span>
          </div>
          <ScrollArea
            label={t('设置导航')}
            className="settings-nav-scroll"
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
          </ScrollArea>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <button type="button" className="settings-logout-btn" disabled={busy}>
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
                  <section className="settings-card">
                    <h3>{t('外观与显示')}</h3>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('外观主题')}</span>
                        <span className="settings-help">
                          {t('跟随系统外观，或固定使用浅色、深色主题')}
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
                          {t('选择界面显示语言')}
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
                          {t('调整事项列表的行高与间距')}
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
                    <h3>{t('事项与启动')}</h3>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('显示已完成事项')}</span>
                        <span className="settings-help">
                          {t('在列表与「今天」视图中显示已完成事项')}
                        </span>
                      </div>
                      <div className="settings-item-control">
                        <PreferenceSelect
                          label={t('显示已完成事项')}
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
                          {t('宽屏启动时默认打开的视图，窄屏默认打开主屏')}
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
                              ? '向当前设备发送一条测试通知'
                              : pushStatus === 'denied'
                                ? '通知权限已被拒绝，请在浏览器或系统设置中允许后重试'
                                : pushStatus === 'unsupported'
                                  ? '当前浏览器环境不支持 Web Push 通知'
                                  : '请先开启通知后再测试',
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
                              ? '已启用持久化存储，离线数据不易被浏览器自动清理'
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
                            {t('申请持久化存储')}
                          </Button>
                        </div>
                      )}
                    </div>
                  </section>

                  <section className="settings-card">
                    <h3>{t('数据与清理')}</h3>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('导出数据')}</span>
                        <span className="settings-help">
                          {t('仅 ZIP 备份包含图片，Markdown 为事项清单')}
                        </span>
                      </div>
                      <div className="settings-inline-actions">
                        <Button size="small" variant="secondary" disabled={busy}
                          onClick={() => run(() => downloadExport('zip'))}>
                          <Download size={14} data-icon="inline-start" />
                          {t('导出 ZIP')}
                        </Button>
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
                        <span className="settings-item-title">{t('导入备份')}</span>
                        <span className="settings-help">
                          {t('支持 ZIP 和 JSON 备份，可合并到当前账号或覆盖现有数据')}
                        </span>
                      </div>
                      <div className="settings-inline-actions">
                        <input
                          ref={importInputRef}
                          type="file"
                          accept=".zip,.json,application/zip,application/json"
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
                          {t('导入备份')}
                        </Button>
                      </div>
                    </div>
                    <div className="settings-item">
                      <div className="settings-item-copy">
                        <span className="settings-item-title">{t('清理已完成事项')}</span>
                        <span className="settings-help">
                          {preferences.trashRetention === 'off'
                            ? t('永久删除指定时间前已完成的整组事项')
                            : t('将指定时间前已完成的整组事项移入回收站')}
                        </span>
                      </div>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="small" variant="secondary" disabled={busy}>
                            <Trash2 size={14} />
                            {t('清理事项')}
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
                              {t('{days} 天前已完成', { days })}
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
                                  {t('仅清理整组均已完成且完成时间早于 {days} 天前的事项。', {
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

              {tab === '账户与安全' && (
                <>
                  <section className="settings-card settings-profile-card">
                    <div className="settings-profile-left">
                      <UserAvatar user={user} className="settings-profile-avatar" />
                      <div className="settings-profile-meta">
                        <strong>{displayName}</strong>
                        <small>@{user.username} · {t(user.role === 'admin' ? '管理员' : '普通用户')}</small>
                      </div>
                    </div>
                    <Button size="small" variant="secondary" onClick={() => setEditingProfile(true)}>
                      <Pencil size={14} />
                      {t('编辑资料')}
                    </Button>
                  </section>

                  <AccountSecurity user={user} />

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
                                <span>{summary}</span>
                                {isCurrent ? (
                                  <span className="settings-pill is-accent">
                                    {t('当前设备')}
                                  </span>
                                ) : isLoggedOut ? (
                                  <span className="settings-pill">
                                    {t('已退出登录')}
                                  </span>
                                ) : null}
                              </strong>
                              <small>
                                {isLoggedOut
                                  ? d.loggedOutAt
                                    ? `退出于 ${new Date(d.loggedOutAt).toLocaleDateString('zh-CN')}`
                                    : t('已退出登录')
                                  : d.until && d.until > Date.now()
                                    ? t('已记住设备 · 支持离线缓存')
                                    : t('临时会话')}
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
                                        await loadDevices()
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
                                        {t('退出登录')}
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
                                                  await loadDevices()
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
                        <h3>{t('Streamable HTTP MCP 端点')}</h3>
                        <p className="settings-help">
                          {t('使用应用令牌接入 MCP 客户端或 Agent，读写事项数据')}
                        </p>
                      </div>
                      <Button
                        size="small"
                        onClick={() => setShowTokenForm((v) => !v)}
                      >
                        <Plus size={14} />
                        {t('创建应用令牌')}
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
                            await loadTokens()
                          })
                        }}
                      >
                        <label>
                          {t('连接名称')}
                          <FormInput
                            name="name"
                            placeholder={t('例如：桌面 Agent')}
                            required
                          />
                        </label>
                        <div className="pair">
                          <label>
                            {t('权限')}
                            <select name="scope" defaultValue="read">
                              <option value="read">{t('只读')}</option>
                              <option value="write_safe">{t('读写（禁删）')}</option>
                              <option value="write">{t('完整读写')}</option>
                              <option value="calendar">{t('日历订阅 (.ics)')}</option>
                            </select>
                          </label>
                          <label>
                            {t('有效期')}
                            <select name="days" defaultValue="30">
                              <option value="30">{t('30 天')}</option>
                              <option value="90">{t('90 天')}</option>
                              <option value="">{t('长期')}</option>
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
                                    ? t('只读')
                                    : token.scope === 'write_safe'
                                      ? t('读写（禁删）')
                                      : token.scope === 'calendar'
                                        ? t('日历订阅 (.ics)')
                                        : t('完整读写')}
                                </span>
                              </strong>
                              <small>
                                {token.until
                                  ? `有效期至 ${new Date(token.until).toLocaleDateString('zh-CN')}`
                                  : '长期有效'}
                                {' · '}
                                {token.lastUsedAt
                                  ? `上次使用 ${new Date(token.lastUsedAt).toLocaleString('zh-CN')}`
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
                                      '撤销后无法恢复，如需继续接入请重新生成令牌',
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
                                              await loadTokens()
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
                  <section className="settings-card" aria-labelledby="settings-user-management">
                    <div className="settings-card-head">
                      <div className="settings-card-title">
                        <h3 id="settings-user-management">{t('用户管理')}</h3>
                        {allowReg !== null && (
                          <span
                            className={
                              'settings-env-pill' +
                              (allowReg ? ' is-open' : ' is-closed')
                            }
                          >
                            {allowReg ? <Unlock size={12} /> : <Lock size={12} />}
                            {t(
                              allowReg
                                ? '公开注册：已开启'
                                : '公开注册：已关闭',
                            )}
                          </span>
                        )}
                      </div>
                      <Button
                        ref={addUserButtonRef}
                        type="button"
                        size="small"
                        disabled={busy}
                        onClick={() => setShowInviteForm(true)}
                      >
                        <UserRoundPlus size={14} />
                        {t('新增用户')}
                      </Button>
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
                                · {entry.taskCount} 项事项 · {entry.deviceCount}{' '}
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
                                    setVerifyAdminDelete(false)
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

                  {adminInvites.length > 0 && (
                    <section className="settings-card">
                      <h3>{t('待激活账号')}</h3>
                      <div className="settings-list">
                        {adminInvites.map((inv) => (
                          <div className="settings-list-row" key={inv.id}>
                            <span className="settings-list-icon">
                              <UserRound size={17} />
                            </span>
                            <div className="settings-list-details">
                              <strong>
                                <span>{inv.displayName}</span>
                              </strong>
                              <small>
                                @{inv.username} · {t('有效期至 {date}', {
                                  date: new Date(inv.until).toLocaleString(locale, {
                                    month: '2-digit',
                                    day: '2-digit',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  }),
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
                                {t('撤销')}
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {deleteTarget && (
                    <Modal
                      title={`删除用户「${deleteTarget.username}」`}
                      close={() => setDeleteTarget(null)}
                    >
                      {verifyAdminDelete ? (
                        <AdminVerification user={user} target={deleteTarget.id} close={() => setDeleteTarget(null)}
                          onVerified={proof => void run(async () => {
                            await call('/admin/users/' + deleteTarget.id, 'DELETE', { confirmationUsername: confirmUsername, proof })
                            setDeleteTarget(null)
                            setNotice(`已删除用户 @${deleteTarget.username}`)
                            await loadAdmin()
                          })} />
                      ) : (
                        <form className="fields security-flow" onSubmit={event => { event.preventDefault(); setVerifyAdminDelete(true) }}>
                          <p className="muted">将永久删除该用户的全部列表、事项、设备会话与应用令牌，删除后无法恢复。</p>
                          <label>
                            输入用户名「{deleteTarget.username}」以确认
                            <FormInput value={confirmUsername} onChange={e => setConfirmUsername(e.target.value)}
                              placeholder={deleteTarget.username} required />
                          </label>
                          <div className="settings-inline-actions">
                            <Button type="submit" variant="dangerSolid" disabled={confirmUsername.trim().toLowerCase() !== deleteTarget.username.toLowerCase()}>
                              确认永久删除
                            </Button>
                            <Button type="button" variant="ghost" onClick={() => setDeleteTarget(null)}>取消</Button>
                          </div>
                        </form>
                      )}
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
                          ? '已关闭回收站，删除事项或列表时将直接永久删除'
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
                                      将从回收站彻底删除该记录及关联数据。
                                    </AlertDialogDescription>
                                  }
                                  banner="删除后无法恢复"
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
      {tab === '管理员设置' && user.role === 'admin' && showInviteForm && (
        <AddUserDialog
          userId={user.id}
          close={() => setShowInviteForm(false)}
          triggerRef={addUserButtonRef}
          onCreated={() => void loadAdmin().catch((e) => setError(message(e)))}
        />
      )}
      {editingProfile && (
        <EditProfileDialog
          user={user}
          close={() => setEditingProfile(false)}
          onSaved={(profile) => {
            onProfileChange(profile)
            setEditingProfile(false)
            setNotice('已保存资料')
          }}
        />
      )}
      {pendingImport && (
        <Modal
          title={t('导入备份')}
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
                    setPendingImport((prev) => (prev ? { ...prev, mode: 'merge', opId: prev.mode === 'merge' ? prev.opId : crypto.randomUUID() } : null))
                  }
                />
                <div className="import-mode-copy">
                  <strong>{t('合并到当前账号（推荐）')}</strong>
                  <span>
                    {t(
                      '保留现有全部事项与偏好设置；收件箱事项并入当前收件箱，其余列表、智能列表与模板追加导入。',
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
                      prev ? { ...prev, mode: 'replace', opId: prev.mode === 'replace' ? prev.opId : crypto.randomUUID() } : null,
                    )
                  }
                />
                <div className="import-mode-copy">
                  <strong>{t('覆盖当前账号（完整恢复）')}</strong>
                  <span>
                    {t(
                      '清空当前账号全部列表、事项与回收站，完整还原备份中的工作区、完成记录与偏好设置。',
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
                    '当前本机存在未解决的同步冲突，请先在主界面解决后再合并导入',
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
                          '覆盖将清空现有事项、图片、回收站及本机未同步更改，且无法撤销。',
                        )
                      : t(
                          '覆盖将清空现有事项、图片和回收站记录，且无法撤销。',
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
                    <span>{t('覆盖前先自动下载一份当前账号的 ZIP 备份')}</span>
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

function AddUserDialog({ userId, close, triggerRef, onCreated }: {
  userId: string
  close: () => void
  triggerRef: RefObject<HTMLButtonElement | null>
  onCreated: () => void
}) {
  const [invite, setInvite] = useState<{ username: string; code: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const usernameRef = useRef<HTMLInputElement>(null)
  const copyButtonRef = useRef<HTMLButtonElement>(null)
  const { t } = useLanguage()

  useEffect(() => {
    if (invite) copyButtonRef.current?.focus()
  }, [invite])

  async function createInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    setError('')
    setBusy(true)
    try {
      const result = await api<{ username: string; code: string }>('/admin/invite', 'POST', {
        username: String(form.get('username') ?? '').trim(),
        displayName: String(form.get('displayName') ?? '').trim() || undefined,
        expiresInHours: 72,
      }, userId)
      setInvite(result)
      onCreated()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  async function copyInvite(code: string) {
    setError('')
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
    } catch {
      setError('复制失败，请手动选中复制')
    }
  }

  return (
    <Modal
      title={t('新增用户')}
      close={busy ? undefined : close}
      initialFocusRef={usernameRef}
      restoreFocusRef={triggerRef}
    >
      {invite ? (
        <div className="fields">
          <div className="activation-result">
            <div>
              <strong>{t('激活码仅显示一次，请发送给用户 @{username}', { username: invite.username })}</strong>
              <code>{invite.code}</code>
            </div>
            <Button ref={copyButtonRef} size="small" variant="secondary" onClick={() => void copyInvite(invite.code)}>
              {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
              {t(copied ? '已复制' : '复制')}
            </Button>
          </div>
          {error && <p className="settings-banner is-error" role="alert">{t(error)}</p>}
          <div className="confirm-dialog-actions">
            <Button type="button" size="small" onClick={close}>
              <Check data-icon="inline-start" />
              {t('完成')}
            </Button>
          </div>
        </div>
      ) : (
        <form className="fields" onSubmit={createInvite}>
          <p className="settings-help">{t('为指定用户名生成一次性激活码，有效期 72 小时')}</p>
          <label>
            {t('用户名')}
            <FormInput ref={usernameRef} name="username" autoComplete="off" required disabled={busy} />
          </label>
          <label>
            {t('显示名称（可选）')}
            <FormInput name="displayName" autoComplete="off" disabled={busy} />
          </label>
          {error && <p className="settings-banner is-error" role="alert">{t(error)}</p>}
          <div className="confirm-dialog-actions">
            <Button type="button" size="small" variant="ghost" disabled={busy} onClick={close}>
              <X data-icon="inline-start" />
              {t('取消')}
            </Button>
            <Button type="submit" size="small" disabled={busy}>
              <KeyRound data-icon="inline-start" />
              {t('生成激活码')}
            </Button>
          </div>
        </form>
      )}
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
