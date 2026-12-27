import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { ClipboardEvent, CSSProperties, FocusEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { PaneResizeHandle } from './components/PaneResizeHandle'
import { revealInScrollArea, ScrollArea } from './components/ScrollArea'
import { useLanguage } from './lib/i18n'
import { PWA_SYNC_EVENT } from './lib/usePwaShell'
import { Temporal } from '@js-temporal/polyfill'
import { toast } from 'sonner'
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bell,
  CalendarDays,
  CalendarRange,
  Check,
  CheckCheck,
  ChevronRight,
  Circle,
  CircleCheck,
  Cloud,
  CloudOff,
  Eye,
  EyeOff,
  FileImage,
  FileText,
  FolderClosed,
  FolderInput,
  Hash,
  Image as ImageIcon,
  Inbox,
  Keyboard,
  Layers2,
  ListFilter,
  ListPlus,
  MapPin,
  Pin,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  Search,
  Settings as SettingsIcon,
  Tag,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import {
  ancestors,
  catchUpDue,
  equal,
  calendarDue,
  dueLabel,
  children,
  defaultSectionId,
  entries,
  isOverdue,
  nextOrder,
  priorityRank,
  progress,
  subtree,
  today,
} from '../shared/model'
import type {
  Entity,
  Fields,
  Input,
  List as TaskList,
  Section,
  Task,
  Workspace,
} from '../shared/model'
import {
  edit,
  effectivePreferences,
  savePreference,
  resolveConflict,
  sync,
  undoLast,
  useWorkspace,
  type User,
} from './cache'
import {
  Brand,
  Collapsible,
  DangerConfirmModal,
  localZone,
  message,
  Modal,
  Ring,
} from './components/Common'
import { Button } from './components/ui/button'
import { completionDay, matchesDate, newlyCompleted, relativeDue, smartGroup, smartGroups } from './lib/taskViews'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from './components/ui/tooltip'
import { Input as TextInput } from './components/ui/input'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from './components/ui/popover'
import { dropBatchCommand, hitDropTarget, type DragSource } from './lib/workspaceDrop'
import { useWorkspaceDrag } from './lib/useWorkspaceDrag'
import { useSwipeBack } from './lib/useSwipeBack'
import { useWorkspaceHistory } from './lib/useWorkspaceHistory'
import { parseTaskInput, reschedule, textLines } from './lib/taskInput'
import { SmartListDialog, TaskActionDialog, type TaskAction } from './components/TaskActions'
import { LIST_ICON_OPTIONS, getListIcon } from './lib/listIcons'
import type { ListIcon } from '../shared/model'
import { BatchTaskMenuItems, ListMenuItems, SectionMenuItems, SmartListMenuItems, TaskMenuItems, WorkspaceActionMenu, type ListSort, type MenuAnchor } from './components/WorkspaceMenus'
import { SidebarAccountSwitcher } from './components/AccountSwitcher'
import { UserAvatar } from './components/UserAvatar'
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from './components/ui/command'
import { resolveCompletedVisibility, type SmartList, type TaskTemplate, type TrashRetention } from '../shared/preferences'
import Details, { type Target } from './Details'
import type { SettingsTab } from './Settings'
const LazySettings = lazy(() =>
  import('./Settings').then((m) => ({ default: m.Settings })),
)
import {
  capturePositions,
  MOTION,
  motionDuration,
  playFlip,
} from './lib/motion'

const EMPTY_WORKSPACE: Workspace = {}
const EMPTY_RETAINED: ReadonlyMap<string, Task> = new Map()
const ALL_TAGS = '__all_tags__'
const LEFT_PANE_MIN = 192
const RIGHT_PANE_MIN = 300
const TASK_PANE_MIN = 456

const smart = [
  { id: 'today', name: '今天', Icon: CalendarDays },
  { id: 'scheduled', name: '计划', Icon: CalendarRange },
  { id: 'all', name: '全部', Icon: Layers2 },
  { id: 'done', name: '已完成', Icon: CircleCheck },
]
type Collection = { kind: 'list' | 'section'; row?: TaskList | Section; intent?: 'rename' | 'delete' }
type MenuTarget = { kind: 'list' | 'task' | 'smart' | 'section'; id: string }
type DraftState = {
  sectionId: string | null
  parentId: string | null
  title: string
  listId: string
  afterId?: string
  ignoredTokens: Set<string>
  key: number
}
type CopiedTaskItem = {
  title: string
  notes: string
  tags: string[]
  priority?: Task['priority']
  due: string | null
  time: string | null
  location: string
  repeat: Task['repeat']
  parentIndex: number | null
}
type CopiedTaskTree = CopiedTaskItem[]

const IS_APPLE_PLATFORM =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
      navigator.platform ||
      navigator.userAgent,
  )
const MOD_KEY = IS_APPLE_PLATFORM ? '⌘' : 'Ctrl'
const ALT_KEY = IS_APPLE_PLATFORM ? '⌥' : 'Alt'
const SHIFT_KEY = IS_APPLE_PLATFORM ? '⇧' : 'Shift'

type ShortcutToken = string | { sep: '+' | '/' }
const SHORTCUT_GROUPS: { title: string; items: { label: string; keys: ShortcutToken[] }[] }[] = [
  {
    title: '导航与操作',
    items: [
      { label: '移动选择', keys: ['↑', '↓'] },
      { label: '打开详情', keys: ['Enter'] },
      { label: '完成 / 重开', keys: ['Space'] },
      { label: '折叠 / 展开子事项', keys: ['←', '→'] },
    ],
  },
  {
    title: '创建与整理',
    items: [
      { label: '新建事项', keys: ['N'] },
      { label: '重命名', keys: ['F2'] },
      { label: '制作副本', keys: [MOD_KEY, { sep: '+' }, 'D'] },
      { label: '缩进 / 提升层级', keys: ['Tab', { sep: '/' }, SHIFT_KEY, { sep: '+' }, 'Tab'] },
      { label: '上下排序', keys: [ALT_KEY, { sep: '+' }, '↑', '↓'] },
      { label: '改期 / 移动', keys: ['D', { sep: '/' }, 'M'] },
    ],
  },
  {
    title: '搜索与命令',
    items: [
      { label: '命令面板', keys: [MOD_KEY, { sep: '+' }, 'K'] },
      { label: '搜索当前视图', keys: ['/'] },
    ],
  },
]

function isEditableElement(el: HTMLElement | null) {
  return (
    !!el &&
    (el.tagName === 'INPUT' ||
      el.tagName === 'TEXTAREA' ||
      el.tagName === 'SELECT' ||
      el.isContentEditable)
  )
}

export function WorkspaceView({
  user,
  accounts,
  syncEnabled = true,
  onAuth,
  onProfileChange,
  onSwitchAccount,
  onLoginOther,
  leave,
}: {
  user: User
  accounts: User[]
  syncEnabled?: boolean
  onAuth: () => void
  onProfileChange: (user: User) => void
  onSwitchAccount: (account: User) => Promise<void>
  onLoginOther: () => Promise<void>
  leave: (logout: boolean) => Promise<void>
}) {
  const { locale, t } = useLanguage()
  const { data, error, offline, imagesPending, imageTaskIds, retrySync } = useWorkspace(user.id, onAuth, syncEnabled)
  const preferences = effectivePreferences(data)
  const [displayPrefs, setDisplayPrefs] = useState(() => ({
    density: readLocalPreference('density', 'standard'),
    sidebar: readLocalPreference('sidebar', 'open'),
  }))
  const [objectMenu, setObjectMenu] = useState<(MenuTarget & { anchor: MenuAnchor }) | null>(null)
  const closeObjectMenu = useCallback(() => setObjectMenu(null), [])
  const [palette, setPalette] = useState(false)
  const [help, setHelp] = useState(false)
  const [focusMode, setFocusMode] = useState(false)
  const [smartEditor, setSmartEditor] = useState<SmartList | 'new' | null>(null)
  const [templateListId, setTemplateListId] = useState<string | null>(null)
  const [removingSmart, setRemovingSmart] = useState<SmartList | null>(null)
  const [taskAction, setTaskAction] = useState<TaskAction | null>(null)
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [marked, setMarked] = useState<Set<string>>(new Set())
  const [copiedTrees, setCopiedTrees] = useState<CopiedTaskTree[]>([])
  const [rename, setRename] = useState<{ id: string; title: string } | null>(null)
  const [listSorts, setListSorts] = useState<Record<string, ListSort>>({})
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const isMobileViewport = viewportWidth <= 680
  const [paneWidths, setPaneWidths] = useState(() => ({
    left: Number(readLocalPreference('leftPaneWidth', '')),
    right: Number(readLocalPreference('rightPaneWidth', '')),
  }))
  const [lastViewedTaskId, setLastViewedTaskId] = useState<string | null>(null)
  useEffect(() => {
    const update = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  const [view, setView] = useState('inbox'),
    [detail, setDetail] = useState<Target | null>(null),
    [detailClosing, setDetailClosing] = useState(false),
    [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null),
    [settingsClosing, setSettingsClosing] = useState(false),
    [manage, setManage] = useState<Collection | null>(null)
  const [query, setQuery] = useState(''),
    [tag, setTag] = useState(''),
    [temporarilyExpanded, setTemporarilyExpanded] = useState<Set<string>>(new Set()),
    [closedGroups, setClosedGroups] = useState<Set<string>>(new Set()),
    [feedback, setFeedback] = useState(''),
    [showFilters, setShowFilters] = useState(false)
  const [closedSections, setClosedSections] = useState<Set<string>>(() => {
    try {
      const ids = JSON.parse(readLocalPreference('closedSections', '[]'))
      return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [])
    } catch { return new Set() }
  })
  const [dragExpanded, setDragExpanded] = useState<Set<string>>(new Set())
  const [enteringIds, setEnteringIds] = useState<Set<string>>(() => new Set())
  const [draft, setDraft] = useState<DraftState | null>(null)

  const searchRef = useRef<HTMLInputElement>(null),
    paletteSearchRef = useRef<HTMLInputElement>(null),
    workspaceRef = useRef<HTMLDivElement>(null),
    draftKey = useRef(0),
    draftRowRef = useRef<HTMLDivElement>(null),
    draftInputRef = useRef<HTMLInputElement>(null),
    relocatingDraftRef = useRef(false),
    mainRef = useRef<HTMLDivElement>(null),
    canvasRef = useRef<HTMLDivElement>(null),
    viewHeadingRef = useRef<HTMLHeadingElement>(null),
    homeSearchRef = useRef<HTMLButtonElement>(null),
    homeOrigin = useRef<HTMLElement | null>(null),
    lastFocusedTaskRef = useRef<string | null>(null),
    detailStackRef = useRef<Target[]>([]),
    detailCloseTimerRef = useRef<number | null>(null),
    settingsCloseTimerRef = useRef<number | null>(null),
    flipBeforeRef = useRef<Map<string, number> | null>(null),
    undoToastIdRef = useRef<string | number | null>(null),
    submittingDraftRef = useRef(false),
    draftCommitRef = useRef<Promise<boolean> | null>(null),
    markedAnchor = useRef<string | null>(null),
    detailsGuard = useRef<((action: () => void) => void) | null>(null),
    suppressSwipeClick = useRef(0),
    restoreScroll = useRef(new Map<string, number>())

  const observedView = useRef<{ id: string; workspace: Workspace; retained: ReadonlyMap<string, Task> } | null>(null)
  const startApplied = useRef(false)
  const navigation = useWorkspaceHistory(restorePage, guardHistoryNavigation)
  useEffect(() => {
    const preload = () => {
      void import('./Settings')
    }
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(preload, { timeout: 2000 })
      return () => window.cancelIdleCallback(id)
    }
    const timer = window.setTimeout(preload, 800)
    return () => window.clearTimeout(timer)
  }, [])
  const onHome = isMobileViewport && navigation.page.kind === 'home'
  const previousNarrow = useRef(isMobileViewport)
  const w = data?.view ?? EMPTY_WORKSPACE,
    all = entries(w),
    lists = all.filter((v): v is TaskList => v.kind === 'list')
      .sort((a, b) => Number(b.inbox) - Number(a.inbox)),
    inbox = lists.find((v) => v.inbox)
  const currentSmart = preferences.smartLists?.find(item => item.id === view)
  const tasks = all.filter((v): v is Task => v.kind === 'task'),
    selected =
      lists.find((l) => l.id === view) ||
      (view === 'inbox' ? inbox : undefined),
    name =
      (selected?.inbox ? t('收件箱') : selected?.title) ??
      (smart.find((v) => v.id === view)?.name ? t(smart.find((v) => v.id === view)!.name) : undefined) ??
      currentSmart?.title ??
      (view === 'inbox' ? t('收件箱') : t('列表不可用'))
  const sections = all.filter(
    (v): v is Section => v.kind === 'section' && v.listId === selected?.id,
  )
  const sortBy = selected ? listSorts[selected.id] ?? 'manual' : 'manual'
  const templateList = lists.find(list => list.id === templateListId)
  const [now, setNow] = useState(() => today(localZone))
  useEffect(() => {
    const timer = setInterval(() => setNow(today(localZone)), 60000)
    return () => clearInterval(timer)
  }, [])

  // Cleanup all timers on unmount.
  useEffect(() => {
    return () => {
      if (detailCloseTimerRef.current !== null)
        window.clearTimeout(detailCloseTimerRef.current)
      if (settingsCloseTimerRef.current !== null)
        window.clearTimeout(settingsCloseTimerRef.current)
    }
  }, [])

  // Focus inline draft input whenever a draft is opened or relocated.
  useEffect(() => {
    if (!draft) return
    const raf = requestAnimationFrame(focusDraft)
    return () => cancelAnimationFrame(raf)
  }, [draft?.key, draft?.parentId])

  function focusDraft() {
    const input = draftInputRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    if (!revealInScrollArea(input)) input.scrollIntoView({ block: 'nearest' })
  }

  const filtering = !!query.trim() || !!tag
  const flat = (!selected && view !== 'all') || filtering
  const completedMode = resolveCompletedVisibility(preferences.showCompleted)
  const isCompletedVisible = (taskId: string) => {
    if (completedMode === 'off') return false
    if (completedMode === 'all') return true
    const at = data?.completionTimes?.[taskId]
    if (!at) return false
    const days = completedMode === '1d' ? 1 : completedMode === '3d' ? 3 : completedMode === '7d' ? 7 : 30
    return Date.now() - Date.parse(at) <= days * 86400000
  }
  const collapsed = new Set(preferences.collapsedTaskIds)
  const previousView = observedView.current
  let currentRetained = previousView?.id === view ? previousView.retained : EMPTY_RETAINED
  if (previousView?.id === view && previousView.workspace !== w) {
    // Keep newly completed rows mounted in the same render that applies the completion.
    const next = new Map(currentRetained)
    for (const id of next.keys()) {
      const t = w[id]
      if (t?.kind !== 'task' || !progress(w, t).complete) next.delete(id)
    }
    for (const t of newlyCompleted(previousView.workspace, w)) {
      if (view === 'all' || t.listId === selected?.id || currentSmart ||
          ((view === 'today' || view === 'scheduled') && matchesDate(view, t, localZone, now))) {
        next.set(t.id, t)
      }
    }
    currentRetained = next
  }
  const displayW = currentRetained.size ? { ...w } : w
  for (const [id, earlier] of currentRetained) {
    const task = w[id]
    if (task?.kind === 'task' && progress(w, task).complete && task.repeat &&
        earlier.parentId && !task.parentId && w[earlier.parentId]?.kind === 'task' &&
        task.listId === earlier.listId && task.sectionId === earlier.sectionId) {
      displayW[id] = { ...task, parentId: earlier.parentId }
    }
  }
  useLayoutEffect(() => {
    observedView.current = { id: view, workspace: w, retained: currentRetained }
  }, [w, view, currentRetained])

  useEffect(() => {
    if (isMobileViewport || startApplied.current || !data?.initialized ||
        (!data.preferences && !error && navigator.onLine)) return
    startApplied.current = true
    if (new URLSearchParams(location.search).has('task')) return
    const last = readLocalPreference('lastView', 'inbox')
    const initial = preferences.startView === 'last' ? last : preferences.startView
    if (smart.some(item => item.id === initial) || preferences.smartLists?.some(item => item.id === initial) || w[initial]?.kind === 'list')
      setView(initial === inbox?.id ? 'inbox' : initial)
  }, [data, inbox?.id, preferences.startView, user.id, w, error, isMobileViewport])


  function readLocalPreference(key: string, fallback: string) {
    try { return localStorage.getItem('mintodo.' + user.id + '.' + key) ?? fallback }
    catch { return fallback }
  }
  function writeLocalPreference(key: string, value: string) {
    try { localStorage.setItem('mintodo.' + user.id + '.' + key, value) }
    catch { /* display preferences remain usable until reload */ }
  }
  useEffect(() => {
    writeLocalPreference('closedSections', JSON.stringify([...closedSections]))
  }, [closedSections])
  function setDisplay(key: keyof typeof displayPrefs, value: string) {
    setDisplayPrefs(previous => ({ ...previous, [key]: value }))
    writeLocalPreference(key, value)
  }
  function resizePane(side: 'left' | 'right', width: number) {
    setPaneWidths(previous => ({ ...previous, [side]: width }))
    writeLocalPreference(`${side}PaneWidth`, String(width))
  }
  useEffect(() => {
    delete document.documentElement.dataset.motion
    delete document.documentElement.dataset.scrollbar
  }, [])
  function focusSearch() {
    if (onHome) {
      setPalette(true)
      return
    }
    if (isMobileViewport) setShowFilters(true)
    requestAnimationFrame(() => searchRef.current?.focus())
  }
  function updatePreferences(change: Parameters<typeof savePreference>[1]) {
    void savePreference(user.id, change).catch(e => setFeedback(message(e)))
  }
  function reveal(ids: string[]) {
    if (ids.length) setTemporarilyExpanded(previous => new Set([...previous, ...ids]))
  }
  function changeCollapsed(ids: string[], closed: boolean) {
    if (!ids.length) return
    setTemporarilyExpanded(previous => new Set([...previous].filter(id => !ids.includes(id))))
    updatePreferences({ collapsed: ids.map(id => [id, closed]) })
  }
  useEffect(() => {
    const suppressClick = (event: MouseEvent) => {
      if (performance.now() > suppressSwipeClick.current || event.detail === 0) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('click', suppressClick, true)
    return () => {
      window.removeEventListener('click', suppressClick, true)
    }
  }, [])
  function prepareContextMenu(target: MenuTarget) {
    if (target.kind === 'task' && marked.size > 0 && !marked.has(target.id)) {
      setMarked(new Set())
      markedAnchor.current = null
    }
  }
  function startTouchLongPress(target: MenuTarget, event: ReactPointerEvent<HTMLElement>, source: DragSource | null = null) {
    if (event.pointerType !== 'touch' || !event.isPrimary) return
    const origin = event.target instanceof Element ? event.target : null
    const startX = event.clientX
    const startY = event.clientY
    const focus = origin?.closest<HTMLElement>('button, [tabindex]') ?? event.currentTarget.querySelector('button')
    drag.startTouchHold(source, event, () => {
      prepareContextMenu(target)
      setObjectMenu({ ...target, anchor: { x: startX, y: startY, align: 'start', focus } })
    })
  }
  function objectMenuHandlers(target: MenuTarget) {
    return {
      onPointerDown(event: ReactPointerEvent<HTMLElement>) {
        startTouchLongPress(target, event)
      },
      onContextMenu(event: ReactMouseEvent<HTMLElement>) {
        const source = event.target instanceof Element ? event.target : null
        if (event.defaultPrevented || source?.closest('input, textarea, select, [contenteditable="true"]')) return
        event.preventDefault()
        event.stopPropagation()
        const pointer = event.nativeEvent
        if (drag.dragging() || drag.holdingTouch() || ('pointerType' in pointer && pointer.pointerType === 'touch')) return
        prepareContextMenu(target)
        const focus = source?.closest<HTMLElement>('button, [tabindex]') ?? event.currentTarget.querySelector('button')
        setObjectMenu({ ...target, anchor: { x: event.clientX, y: event.clientY, align: 'start', focus } })
      },
    }
  }
  function branchOpen(id: string) {
    return !collapsed.has(id) || temporarilyExpanded.has(id) || dragExpanded.has(id)
  }

  const markEntering = useCallback((id: string) => {
    setEnteringIds((prev) => new Set(prev).add(id))
    window.setTimeout(() => {
      setEnteringIds((prev) => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }, motionDuration(650, 120))
  }, [])

  const dismissUndoToast = useCallback(() => {
    if (undoToastIdRef.current !== null) {
      toast.dismiss(undoToastIdRef.current)
      undoToastIdRef.current = null
    }
  }, [])

  const closeDetailImmediate = useCallback((restoreFocus = true) => {
    if (detailCloseTimerRef.current !== null) {
      window.clearTimeout(detailCloseTimerRef.current)
      detailCloseTimerRef.current = null
    }
    const closedId = detail?.id ?? focusedTaskId ?? null
    const focusId = lastFocusedTaskRef.current ?? closedId
    setDetailClosing(false)
    setDetail(null)
    setFocusedTaskId(null)
    detailStackRef.current = []
    if (restoreFocus && closedId) {
      setSelectedTaskId(prev => prev ?? closedId)
      markedAnchor.current = closedId
    }
    if (restoreFocus && focusId) {
      requestAnimationFrame(() => {
        const active = document.activeElement
        if (active && active !== document.body && !active.closest('.details')) return
        const btn = canvasRef.current?.querySelector<HTMLButtonElement>(
          `[data-task-row="${focusId}"] .task-label`,
        )
        btn?.focus()
      })
    }
  }, [detail?.id, focusedTaskId])

  const closeSettingsImmediate = useCallback(() => {
    if (settingsCloseTimerRef.current !== null) {
      window.clearTimeout(settingsCloseTimerRef.current)
      settingsCloseTimerRef.current = null
    }
    setSettingsClosing(false)
    setSettingsTab(null)
  }, [])

  const closeSettings = useCallback(() => {
    if (!settingsTab || settingsClosing) return
    if (!isMobileViewport) {
      closeSettingsImmediate()
      return
    }
    const duration = motionDuration(MOTION.panel, 0)
    if (!duration) {
      closeSettingsImmediate()
      return
    }
    setSettingsClosing(true)
    settingsCloseTimerRef.current = window.setTimeout(
      () => closeSettingsImmediate(),
      duration,
    )
  }, [settingsTab, settingsClosing, isMobileViewport, closeSettingsImmediate])

  const openSettings = useCallback((tab: SettingsTab = '通用') => {
    if (settingsCloseTimerRef.current !== null) {
      window.clearTimeout(settingsCloseTimerRef.current)
      settingsCloseTimerRef.current = null
    }
    setSettingsClosing(false)
    setSettingsTab(tab)
  }, [])

  const closeDetail = useCallback(() => {
    if (!detail || detailClosing) return
    const closedId = detail.id
    setFocusedTaskId(null)
    setSelectedTaskId(prev => prev ?? closedId)
    markedAnchor.current = closedId
    const duration = motionDuration(MOTION.panel, 0)
    if (!duration) { closeDetailImmediate(); return }
    setDetailClosing(true)
    detailCloseTimerRef.current = window.setTimeout(
      () => closeDetailImmediate(),
      duration,
    )
  }, [detail, detailClosing, closeDetailImmediate])

  function pick(v: string, after?: () => void) {
    const next = v === inbox?.id ? 'inbox' : v
    const show = () => {
      switchView(next)
      writeLocalPreference('lastView', next)
      after?.()
    }
    const managed = isMobileViewport || navigation.page.kind !== 'home'
    const navigate = () => {
      if (managed) {
        if (detail) closeDetailImmediate(false)
        navigation.openList(next, show)
      } else show()
    }
    const leaveView = () => {
      if ((next !== view || managed || after) && detailsGuard.current) detailsGuard.current(navigate)
      else navigate()
    }
    if (draft?.title.trim() || draftCommitRef.current) {
      void commitDraft(false).then(ok => { if (ok) leaveView() })
    } else leaveView()
  }
  function switchView(v: string) {
    startApplied.current = true
    if (v === inbox?.id) v = 'inbox'
    if (v === view) return
    if (mainRef.current) restoreScroll.current.set(view, mainRef.current.scrollTop)
    setView(v)
    if (!isMobileViewport && motionDuration(150, 0) > 0) mainRef.current?.animate([{ opacity: .82 }, { opacity: 1 }], 150)
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = restoreScroll.current.get(v) ?? 0
    })
    setFocusedTaskId(null)
    setSelectedTaskId(null)
    setMarked(new Set())
    markedAnchor.current = null
    setRename(null)
    setObjectMenu(null)
    setLastViewedTaskId(null)
    setTemporarilyExpanded(new Set())
    setClosedGroups(new Set())
    setDraft(null)
    closeDetailImmediate(false)
    setQuery('')
    setTag('')
    setShowFilters(false)
  }

  function openTarget(next: Target) {
    if (detailCloseTimerRef.current !== null) {
      window.clearTimeout(detailCloseTimerRef.current)
      detailCloseTimerRef.current = null
      setDetailClosing(false)
    }
    if (navigation.page.kind === 'home' && !isMobileViewport && detail && detail.id !== next.id) {
      detailStackRef.current.push(detail)
    }
    if (!detail || detailClosing) {
      lastFocusedTaskRef.current = next.id
    }
    navigation.openDetail(next)
    if (!next.fresh) {
      setLastViewedTaskId(next.id)
      setFocusedTaskId(next.id)
      setSelectedTaskId(null)
      markedAnchor.current = next.id
    }
    setDetail(next)
  }

  function open(t: Task, guarded = true) {
    const action = () => openTarget({
      id: t.id,
      listId: t.listId,
      parentId: t.parentId,
      sectionId: t.sectionId,
    })
    if (guarded && detail?.id !== t.id && detailsGuard.current) detailsGuard.current(action)
    else action()
  }

  function quickAddFromHome() {
    if (!inbox) return
    pick('inbox', () => {
      setQuery('')
      setTag('')
      setShowFilters(false)
      openInlineDraft(null, null, inbox.id)
    })
  }

  function restorePage(page: typeof navigation.page) {
    if (page.kind === 'home') {
      closeDetailImmediate(false)
      if (isMobileViewport) {
        const origin = homeOrigin.current
        requestAnimationFrame(() => (origin?.isConnected ? origin : homeSearchRef.current)?.focus({ preventScroll: true }))
      }
      return
    }
    if (data?.initialized && !validView(page.view)) {
      navigation.back('home')
      return
    }
    switchView(page.view)
    if (page.kind === 'detail' && (page.target.fresh || w[page.target.id]?.kind === 'task')) {
      if (detailCloseTimerRef.current !== null) {
        window.clearTimeout(detailCloseTimerRef.current)
        detailCloseTimerRef.current = null
      }
      setDetailClosing(false)
      setLastViewedTaskId(page.target.id)
      if (!page.target.fresh) setFocusedTaskId(page.target.id)
      setDetail(page.target)
    } else if (page.kind === 'detail') navigation.back('list')
    else if (detail) closeDetail()
  }

  function validView(id: string) {
    return id === 'inbox' || w[id]?.kind === 'list' ||
      smart.some(item => item.id === id) || preferences.smartLists?.some(item => item.id === id)
  }

  function leaveRemovedList() {
    if (!isMobileViewport) pick('inbox')
    else {
      if (!onHome) navigation.back('home')
      switchView('inbox')
    }
  }

  function guardHistoryNavigation(page: typeof navigation.page) {
    const dismiss = dismissWorkspaceOverlay()
    if (dismiss) return () => dismiss()
    if (detail && (detail.fresh || w[detail.id]?.kind === 'task') &&
        (page.kind !== 'detail' || page.target.id !== detail.id) && detailsGuard.current)
      return detailsGuard.current
    if (draft && (page.kind !== 'list' || page.view !== view)) {
      return (proceed: () => void) => { void commitDraft(false).then(ok => { if (ok) proceed() }) }
    }
  }

  useEffect(() => {
    const enteringNarrow = isMobileViewport && !previousNarrow.current
    previousNarrow.current = isMobileViewport
    if (enteringNarrow && navigation.page.kind === 'home') {
      navigation.openList(view)
      for (const target of detailStackRef.current) navigation.openDetail(target)
      if (detail) navigation.openDetail(detail)
      detailStackRef.current = []
    }
  }, [isMobileViewport])

  useEffect(() => {
    if (!isMobileViewport || navigation.page.kind !== 'list' || detail || draft) return
    const frame = requestAnimationFrame(() => {
      if (!workspaceRef.current?.querySelector('.main')?.contains(document.activeElement)) {
        viewHeadingRef.current?.focus({ preventScroll: true })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [isMobileViewport, navigation.page.kind, view, detail, draft])

  // Auto-expand ancestors and scroll selected task into view when detail changes.
  useEffect(() => {
    if (!detail?.id) return
    const t = w[detail.id]
    if (t?.kind !== 'task') return
    const chain = ancestors(w, t)
    reveal(chain.map(a => a.id))
    const raf = requestAnimationFrame(() => {
      const row = canvasRef.current?.querySelector<HTMLElement>(
        `[data-task-row="${detail.id}"]`,
      )
      row?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(raf)
  }, [detail?.id])

  // FLIP animation playback after order changes.
  useLayoutEffect(() => {
    const before = flipBeforeRef.current
    if (!before) return
    flipBeforeRef.current = null
    playFlip(canvasRef.current, before)
  })

  const captureForFlip = useCallback(() => {
    flipBeforeRef.current = capturePositions(canvasRef.current)
  }, [])

  useEffect(() => {
    const activate = (event?: MessageEvent) => {
      const fromMsg =
        event?.data?.type === 'open-task'
          ? { account: event.data.account, task: event.data.task }
          : null
      const params = new URLSearchParams(location.search),
        account = fromMsg?.account ?? params.get('account'),
        id = fromMsg?.task ?? params.get('task'),
        t = id ? w[id] : null
      if (t?.kind === 'task' && account === user.id) {
        const targetView = t.listId === inbox?.id ? 'inbox' : t.listId
        if (!fromMsg) {
          params.delete('account')
          params.delete('task')
          const search = params.toString()
          history.replaceState(history.state, '', location.pathname + (search ? '?' + search : '') + location.hash)
        }
        pick(targetView, () => {
          setQuery('')
          setTag('')
          revealTaskGroup(t.listId, t.sectionId)
          reveal(ancestors(w, t).map(a => a.id))
          open(t, false)
        })
      }
    }
    activate()
    navigator.serviceWorker?.addEventListener('message', activate)
    return () =>
      navigator.serviceWorker?.removeEventListener('message', activate)
  }, [data, user.id])

  async function dispatch(command: Input, original?: Fields) {
    try {
      await edit(user.id, command, original)
      setFeedback('')
      void sync(user.id).catch(() => {})
      return true
    } catch (e) {
      setFeedback(message(e))
      return false
    }
  }

  const dataRef = useRef(data)
  dataRef.current = data

  const handleUndo = useCallback(async () => {
    const current = dataRef.current
    if (!current?.undo) return
    const targetId = current.undo.id
    dismissUndoToast()
    try {
      await undoLast(current)
      markEntering(targetId)
      void sync(user.id).catch(() => {})
    } catch (e) {
      setFeedback(message(e))
    }
  }, [user.id, dismissUndoToast, markEntering])

  const showUndoToast = useCallback(
    (msg: string, undoLabel = '撤销上次勾选') => {
      if (undoToastIdRef.current !== null) {
        toast.dismiss(undoToastIdRef.current)
      }
      const id = toast.custom(
        () => (
          <div className="sonner-undo-toast" role="status" aria-live="polite">
            <span className="sonner-toast-icon" aria-hidden="true">
              <CheckCheck className="size-4" />
            </span>
            <span className="sonner-undo-text">{msg}</span>
            <button
              type="button"
              className="sonner-undo-btn"
              aria-label={undoLabel}
              onClick={() => void handleUndo()}
            >
              <Undo2 className="size-3.5" />
              撤销
            </button>
          </div>
        ),
        {
          duration: MOTION.toast,
        },
      )
      undoToastIdRef.current = id
    },
    [handleUndo],
  )

  const handleToggleTask = useCallback(
    async (t: Task, completed: boolean) => {
      const subCount = Math.max(0, subtree(w, t).length - 1)
      const ok = await dispatch({
        action: 'toggle',
        id: t.id,
        completed,
      })
      if (!ok) return
      const actionWord = completed ? '已完成' : '已重开'
      const msg =
        subCount > 0
          ? `${actionWord}「${t.title}」及 ${subCount} 个子项`
          : `${actionWord}「${t.title}」`
      showUndoToast(msg)
    },
    [w, user.id, showUndoToast],
  )

  const inputZone = localZone
  const initialDue = view === 'today' || view === 'scheduled' ? now : null
  function createCommand(title: string, listId: string, sectionId: string | null, parentId: string | null,
    explicit: Fields = {}, extraTags: string[] = [], ignore = new Set<string>(), order?: number): Input {
    const parsed = parseTaskInput(title, now, inputZone, ignore, explicit)
    return { action: 'create', id: crypto.randomUUID(), values: {
      listId, sectionId, parentId, zone: inputZone, due: initialDue,
      ...parsed.fields, title: parsed.title,
      tags: [...new Set([...(tag ? [tag] : []), ...extraTags, ...parsed.tags])],
      ...(order === undefined ? {} : { order }),
    } }
  }

  async function dispatchBatch(commands: Input[]) {
    if (!commands.length) return false
    if (commands.length === 1) return dispatch(commands[0])
    if (commands.length > 500) { setFeedback('每次最多操作 500 个事项'); return false }
    const items = commands.flatMap(({ action, commands: _nested, ...command }) =>
      action === 'batch' ? [] : [{ action, ...command }])
    return dispatch({ action: 'batch', id: commands[0].id, commands: items })
  }

  // Open an inline draft row (Apple Reminders style).
  function openInlineDraft(
    sectionId: string | null,
    parentId: string | null = null,
    listId?: string,
    afterId?: string,
  ) {
    const parent = parentId ? w[parentId] : null
    const destinationList = parent?.kind === 'task' ? parent.listId : listId ?? (selected ?? inbox)?.id
    if (!destinationList) return
    if (parent?.kind === 'task') sectionId = parent.sectionId
    if (!parentId && sectionId === null) {
      const firstSec = Object.values(w)
        .filter((e): e is Section => e.kind === 'section' && e.listId === destinationList)
        .sort((a, b) => a.order - b.order)[0]
      sectionId = firstSec?.id ?? null
    }
    const openDraft = () => {
      if (parent?.kind === 'task') reveal([...ancestors(w, parent).map(t => t.id), parent.id])
      revealTaskGroup(destinationList, sectionId)
      setDraft({ sectionId, parentId, title: '', listId: destinationList, afterId, ignoredTokens: new Set(), key: ++draftKey.current })
    }
    if (draftCommitRef.current) {
      void draftCommitRef.current.then(ok => { if (ok) openDraft() })
    } else if (draft?.listId === destinationList && draft.sectionId === sectionId &&
        draft.parentId === parentId && draft.afterId === afterId) {
      draftInputRef.current?.focus()
    } else openDraft()
  }

  function revealTaskGroup(listId: string, sectionId: string | null) {
    setClosedGroups(previous => new Set([...previous].filter(id => id !== listId && id !== 'root')))
    if (sectionId) setGroupClosed(sectionId, false)
  }

  function groupClosed(id: string) {
    return (w[id]?.kind === 'section' ? closedSections : closedGroups).has(id)
  }

  function setGroupClosed(id: string, closed: boolean) {
    const update = w[id]?.kind === 'section' ? setClosedSections : setClosedGroups
    update(previous => {
      if (previous.has(id) === closed) return previous
      const next = new Set(previous)
      if (closed) next.add(id)
      else next.delete(id)
      return next
    })
  }

  function openDefaultDraft() {
    if (view !== 'done') openInlineDraft(null)
  }

  function blurDraft(e: FocusEvent<HTMLElement>) {
    if (relocatingDraftRef.current) return
    if (!draft || (e.relatedTarget as HTMLElement | null)?.closest?.('[data-draft-focus]')) return
    if (draft.title.trim()) void commitDraft(false)
    else setDraft(current => current?.key === draft.key ? null : current)
  }

  function addFromBlank(event: ReactMouseEvent<HTMLDivElement>, sectionId: string | null) {
    if (event.target !== event.currentTarget || drag.dragging() || window.getSelection()?.toString()) return
    if (draft?.title.trim() || draftCommitRef.current) void commitDraft(false)
    else openInlineDraft(sectionId)
  }

  async function commitDraft(keepOpen: boolean): Promise<boolean> {
    if (draftCommitRef.current) {
      const ok = await draftCommitRef.current
      if (ok && !keepOpen) setDraft(current => current?.key === draft?.key ? null : current)
      return ok
    }
    if (!draft || !inbox) return true
    if (submittingDraftRef.current) return false
    const title = draft.title.trim()
    if (!title) {
      if (!keepOpen) setDraft(null)
      return true
    }
    submittingDraftRef.current = true
    const save = async () => {
      const commands = draftCommands([title])
      if (!await dispatchBatch(commands)) return false
      markEntering(commands[0].id)
      setDraft(current => current?.key !== draft.key ? current : keepOpen
        ? {
            ...current,
            sectionId: !current.parentId && current.sectionId === null
              ? (sections[0]?.id ?? defaultSectionId(current.listId))
              : current.sectionId,
            title: '',
            ignoredTokens: new Set(),
            afterId: draft.afterId ? commands[0].id : undefined,
          }
        : null)
      if (keepOpen && draftKey.current === draft.key) {
        requestAnimationFrame(focusDraft)
      }
      return true
    }
    draftCommitRef.current = save()
    try {
      return await draftCommitRef.current
    } finally {
      draftCommitRef.current = null
      submittingDraftRef.current = false
    }
  }

  function draftCommands(lines: string[]) {
    if (!draft || !inbox) return []
    const parent = draft.parentId ? w[draft.parentId] : null
    const listId = parent?.kind === 'task' ? parent.listId : draft.listId
    const sectionId = parent?.kind === 'task' ? parent.sectionId : draft.sectionId
    const after = draft.afterId ? w[draft.afterId] : null
    const next = after && all.find(row => row.kind === 'task' && row.order > after.order &&
      row.parentId === draft.parentId && row.listId === listId && row.sectionId === sectionId)
    return lines.map((line, index) => createCommand(line, listId, sectionId, draft.parentId, {}, [], lines.length === 1 ? draft.ignoredTokens : new Set(),
      after ? after.order + ((next ? next.order - after.order : 1000) * (index + 1)) / (lines.length + 1) : undefined))
  }

  async function handleDraftPaste(e: ClipboardEvent<HTMLInputElement>) {
    const lines = textLines(e.clipboardData.getData('text/plain'))
    if (!draft || lines.length < 2 || submittingDraftRef.current) return
    e.preventDefault()
    submittingDraftRef.current = true
    try {
      const commands = draftCommands(lines)
      if (await dispatchBatch(commands)) {
        setDraft(current => current?.key === draft.key
          ? { ...current, title: '', ignoredTokens: new Set(), afterId: draft.afterId ? commands.at(-1)?.id : undefined }
          : current)
        toast.success('已添加 ' + lines.length + ' 项')
        requestAnimationFrame(focusDraft)
      }
    } finally { submittingDraftRef.current = false }
  }

  // Indent / outdent an existing task via Tab / Shift+Tab.
  const indentExistingTask = useCallback(
    async (t: Task, outdent: boolean) => {
      if (flat) return
      if (outdent) {
        if (!t.parentId) return
        const parent = w[t.parentId]
        if (parent?.kind !== 'task') return
        const prevParentId = t.parentId
        const prevOrder = t.order
        const newParentId = parent.parentId
        const targetSiblings = all
          .filter(
            (e): e is Task =>
              e.kind === 'task' &&
              e.listId === t.listId &&
              e.sectionId === t.sectionId &&
              e.parentId === newParentId &&
              e.id !== t.id,
          )
          .sort((a, b) => a.order - b.order)
        const pIdx = targetSiblings.findIndex((s) => s.id === parent.id)
        const nextSib = targetSiblings[pIdx + 1]
        const order = nextSib
          ? (parent.order + nextSib.order) / 2
          : parent.order + 1000
        captureForFlip()
        if (
          await dispatch({
            action: 'edit',
            id: t.id,
            values: { parentId: newParentId, order },
          })
        ) {
          toast('已提升层级', {
            action: {
              label: '撤销',
              onClick: () =>
                void dispatch({
                  action: 'edit',
                  id: t.id,
                  values: { parentId: prevParentId, order: prevOrder },
                }),
            },
          })
        }
        return
      }

      // Indent: become the last child of the previous sibling.
      const siblings = all
        .filter(
          (e): e is Task =>
            e.kind === 'task' &&
            e.listId === t.listId &&
            e.sectionId === t.sectionId &&
            e.parentId === t.parentId &&
            matches(e),
        )
        .sort((a, b) => a.order - b.order)
      const idx = siblings.findIndex((s) => s.id === t.id)
      if (idx <= 0) return
      const newParent = siblings[idx - 1]
      const descIds = new Set(subtree(w, t).map((x) => x.id))
      if (descIds.has(newParent.id)) {
        toast.error('不能将事项缩进到自身子事项下')
        return
      }
      const prevParentId = t.parentId
      const prevOrder = t.order
      const existingChildren = children(w, newParent.id)
      const lastOrder = existingChildren.length
        ? Math.max(...existingChildren.map((c) => c.order))
        : 0
      reveal([newParent.id])
      captureForFlip()
      if (
        await dispatch({
          action: 'edit',
          id: t.id,
          values: { parentId: newParent.id, order: lastOrder + 1000 },
        })
      ) {
        toast(`已设为「${newParent.title}」的子事项`, {
          action: {
            label: '撤销',
            onClick: () =>
              void dispatch({
                action: 'edit',
                id: t.id,
                values: { parentId: prevParentId, order: prevOrder },
              }),
          },
        })
      }
    },
    [all, w, flat, currentRetained, view, completedMode, captureForFlip],
  )

  function canIndentDraft() {
    if (!draft || flat) return false
    const sibs = visible.filter(t =>
      t.listId === draft.listId && t.parentId === draft.parentId && t.sectionId === draft.sectionId)
    return !!(draft.afterId ? sibs.find(t => t.id === draft.afterId) : sibs.at(-1))
  }

  function canOutdentDraft() {
    if (!draft || flat || !draft.parentId) return false
    return w[draft.parentId]?.kind === 'task'
  }

  function shiftDraftLevel(outdent: boolean, syncFocus = false): boolean {
    if (!draft || flat) return false
    let nextDraft: DraftState | null = null
    if (outdent) {
      if (!draft.parentId) return false
      const parent = w[draft.parentId]
      if (parent?.kind !== 'task') return false
      nextDraft = { ...draft, parentId: parent.parentId, afterId: parent.id }
    } else {
      // Indent draft under the last visible sibling in the same container.
      const sibs = visible.filter(t =>
        t.listId === draft.listId && t.parentId === draft.parentId && t.sectionId === draft.sectionId)
      const prevSib = draft.afterId ? sibs.find(t => t.id === draft.afterId) : sibs.at(-1)
      if (!prevSib) return false
      reveal([prevSib.id])
      nextDraft = { ...draft, parentId: prevSib.id, afterId: undefined }
    }
    const input = draftInputRef.current
    const selStart = input?.selectionStart ?? null
    const selEnd = input?.selectionEnd ?? null
    relocatingDraftRef.current = true
    try {
      if (syncFocus) {
        flushSync(() => setDraft(nextDraft))
        const nextInput = draftInputRef.current
        if (nextInput) {
          nextInput.focus({ preventScroll: true })
          if (selStart !== null && selEnd !== null) {
            try { nextInput.setSelectionRange(selStart, selEnd) } catch { /* Selection unsupported on input type */ }
          }
        }
      } else {
        setDraft(nextDraft)
      }
    } finally {
      requestAnimationFrame(() => { relocatingDraftRef.current = false })
    }
    return true
  }

  const draftSwipeHandlersRef = useRef({ canIndentDraft, canOutdentDraft, shiftDraftLevel })
  draftSwipeHandlersRef.current = { canIndentDraft, canOutdentDraft, shiftDraftLevel }

  useEffect(() => {
    const el = draftRowRef.current
    if (!draft || !el) return
    let touchId: number | null = null
    let startX = 0
    let startY = 0
    let dx = 0
    let locked = false
    let rejected = false

    const findTouch = (list: TouchList) => {
      if (touchId === null) return null
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === touchId) return list[i]
      }
      return null
    }
    const clearVisual = () => {
      el.style.transition = ''
      el.style.transform = ''
    }
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const touch = e.touches[0]
      touchId = touch.identifier
      startX = touch.clientX
      startY = touch.clientY
      dx = 0
      locked = false
      rejected = false
    }
    const onTouchMove = (e: TouchEvent) => {
      if (rejected) return
      const touch = findTouch(e.touches)
      if (!touch) return
      const curDx = touch.clientX - startX
      const curDy = touch.clientY - startY
      if (!locked) {
        if (Math.hypot(curDx, curDy) < 10) return
        if (Math.abs(curDy) >= Math.abs(curDx) * 0.85) {
          rejected = true
          return
        }
        locked = true
      }
      if (e.cancelable) e.preventDefault()
      dx = curDx
      const allowed = dx > 0
        ? draftSwipeHandlersRef.current.canIndentDraft()
        : draftSwipeHandlersRef.current.canOutdentDraft()
      const visualX = allowed
        ? Math.max(-28, Math.min(28, dx * 0.55))
        : Math.max(-12, Math.min(12, dx * 0.22))
      el.style.transition = 'none'
      el.style.transform = `translate3d(${visualX.toFixed(1)}px, 0, 0)`
    }
    const finish = (cancelled: boolean, e?: TouchEvent) => {
      if (e && touchId !== null && !findTouch(e.changedTouches)) return
      const wasLocked = locked
      const finalDx = dx
      touchId = null
      locked = false
      rejected = false
      dx = 0
      if (!cancelled && wasLocked) {
        if (finalDx >= 36) {
          clearVisual()
          if (draftSwipeHandlersRef.current.shiftDraftLevel(false, true)) {
            try { navigator.vibrate?.(8) } catch { /* Optional haptic */ }
          }
          return
        }
        if (finalDx <= -36) {
          clearVisual()
          if (draftSwipeHandlersRef.current.shiftDraftLevel(true, true)) {
            try { navigator.vibrate?.(8) } catch { /* Optional haptic */ }
          }
          return
        }
      }
      el.style.transition = 'transform 160ms var(--ease-out)'
      el.style.transform = 'translate3d(0, 0, 0)'
      window.setTimeout(clearVisual, 180)
    }
    const onTouchEnd = (e: TouchEvent) => finish(false, e)
    const onTouchCancel = (e: TouchEvent) => finish(true, e)

    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', onTouchCancel, { passive: true })
    return () => {
      clearVisual()
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchCancel)
    }
  }, [draft?.key, draft?.parentId, draft?.afterId])

  function handleDraftKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      void commitDraft(true)
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setDraft(null)
      return
    }
    if (e.key === 'ArrowDown' && draft) {
      const firstChip = document.querySelector<HTMLButtonElement>('[data-draft-preview] button')
      if (firstChip) { e.preventDefault(); firstChip.focus() }
    }
    if (e.key === 'Tab' && draft) {
      e.preventDefault()
      shiftDraftLevel(e.shiftKey)
    }
  }

  const stats = new Map(tasks.map((t) => [t.id, progress(w, t)]))
  function matches(t: Task, v = view, countsOnly = false) {
    const completed = stats.get(t.id)!.complete
    if (v === 'done') return completed
    const custom = preferences.smartLists?.find(item => item.id === v)
    if (custom) {
      const due = calendarDue(t, localZone)
      return (!custom.listId || t.listId === custom.listId) &&
        (!custom.tag || t.tags.includes(custom.tag)) &&
        (!custom.priority || custom.priority === 'any' || (t.priority ?? 'none') === custom.priority) &&
        (custom.date === 'any' || (custom.date === 'none' ? !due
          : !!due && (custom.date === 'today' ? due <= now : due > now))) &&
        (custom.status === 'any' || (custom.status === 'done' ? completed
          : !completed || (!countsOnly && v === view && currentRetained.has(t.id))))
    }
    const keep = !countsOnly && v === view && currentRetained.has(t.id)
    if (v === 'today' || v === 'scheduled') {
      if (keep) return true
      if (completed && (countsOnly || !isCompletedVisible(t.id))) return false
      return completed && v === 'today'
        ? completionDay(data?.completionTimes?.[t.id], localZone) === now
        : matchesDate(v, t, localZone, now)
    }
    if (v !== 'all' && t.listId !== (v === 'inbox' ? inbox?.id : v)) return false
    if (!completed || keep || (!countsOnly && isCompletedVisible(t.id))) return true
    if (countsOnly || !t.parentId) return false
    const root = ancestors(displayW, t)[0]
    return !!root && (!stats.get(root.id)?.complete || currentRetained.has(root.id))
  }
  const visible = tasks.map(t => displayW[t.id] as Task).filter(t =>
    matches(t) && (!tag || t.tags.includes(tag)) &&
    (!query.trim() || [t.title, t.notes, t.location, ...t.tags].join(' ')
      .toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
  )
  const doneOrder = (t: Task) => Number(!!stats.get(t.id)?.complete && !currentRetained.has(t.id))
  if (view === 'scheduled' || view === 'today')
    visible.sort((a, b) => doneOrder(a) - doneOrder(b) || dueLabel(a, localZone).localeCompare(dueLabel(b, localZone)) || a.order - b.order)
  if (view === 'done')
    visible.sort((a, b) => (data?.completionTimes?.[b.id] ?? '').localeCompare(data?.completionTimes?.[a.id] ?? ''))
  const pinned = new Set(preferences.pinnedTaskIds)
  const compareTree = (a: Task, b: Task) => doneOrder(a) - doneOrder(b) ||
    Number(pinned.has(b.id)) - Number(pinned.has(a.id)) ||
    (sortBy === 'title' ? a.title.localeCompare(b.title, 'zh-CN')
      : sortBy === 'due' ? (dueLabel(a, localZone) || '9999').localeCompare(dueLabel(b, localZone) || '9999')
        : sortBy === 'priority' ? priorityRank[b.priority ?? 'none'] - priorityRank[a.priority ?? 'none']
          : 0) || a.order - b.order ||
      (a.previousId === b.id ? 1 : b.previousId === a.id ? -1 : 0)
  if (!flat || (selected && sortBy !== 'manual')) visible.sort(compareTree)
  else if (view !== 'done' && view !== 'scheduled' && view !== 'today')
    visible.sort((a, b) => doneOrder(a) - doneOrder(b))
  const visibleIds = new Set(visible.map(t => t.id))
  const menuEntity = objectMenu ? w[objectMenu.id] : undefined
  const menuList = objectMenu?.kind === 'list' && menuEntity?.kind === 'list' ? menuEntity : undefined
  const menuTask = objectMenu?.kind === 'task' && menuEntity?.kind === 'task' ? menuEntity : undefined
  const menuSection = objectMenu?.kind === 'section' && menuEntity?.kind === 'section' ? menuEntity : undefined
  const menuSmart = objectMenu?.kind === 'smart' ? preferences.smartLists?.find(item => item.id === objectMenu.id) : undefined
  const menuTitle = (menuList ?? menuTask ?? menuSection ?? menuSmart)?.title
  const dialogOpen = Boolean(manage || settingsTab || palette || help || taskAction || smartEditor || templateList || removingSmart)
  const modalOpen = dialogOpen || Boolean(menuTitle)
  function dismissWorkspaceOverlay() {
    if (manage) return () => setManage(null)
    if (settingsTab) return () => setSettingsTab(null)
    if (palette) return () => setPalette(false)
    if (help) return () => setHelp(false)
    if (taskAction) return () => setTaskAction(null)
    if (smartEditor) return () => setSmartEditor(null)
    if (templateList) return () => setTemplateListId(null)
    if (removingSmart) return () => setRemovingSmart(null)
    if (menuTitle) return () => setObjectMenu(null)
  }
  const canDragTasks = !flat && sortBy === 'manual'
  const drag = useWorkspaceDrag({
    canDrag(source) {
      const item = w[source.id]
      if (!item || dialogOpen) return false
      if (item.kind === 'task') return canDragTasks && !onHome && visibleIds.has(item.id) &&
        displayW[item.id] === item && rename?.id !== item.id
      return item.kind === 'section' ? !flat && !onHome : !item.inbox
    },
    resolve(source, point, ringX) {
      const root = workspaceRef.current
      if (!root) return null
      const sources = dragSourcesFor(source)
      return hitDropTarget(root, source, point.x, point.y, ringX, destination =>
        displayW[destination.id] === w[destination.id] && !!dropBatchCommand(w, pinned, sources, destination))
    },
    onStart() {
      setObjectMenu(null)
    },
    onEnd() {
      setDragExpanded(new Set())
    },
    reveal(id) {
      if (w[id]?.kind === 'task' && !branchOpen(id))
        setDragExpanded(previous => new Set([...previous, id]))
    },
    async commit(source, { destination }) {
      const sources = dragSourcesFor(source)
      const command = dropBatchCommand(w, pinned, sources, destination)
      if (!command) return
      if (source.kind === 'task') captureForFlip()
      if (await dispatch(command) && source.kind === 'task') {
        if (sources.length > 1) {
          setMarked(new Set())
          markedAnchor.current = null
        }
        const target = w[destination.id]
        if (target?.kind === 'task')
          reveal([...ancestors(w, target).map(t => t.id), ...(destination.kind === 'inside' ? [target.id] : [])])
        else if (destination.kind === 'inside') {
          if (target?.kind === 'section') revealTaskGroup(target.listId, target.id)
          if (target?.kind === 'list') revealTaskGroup(target.id, null)
        }
      }
    },
  })
  const dragPreview = drag.preview
  const insideTarget = dragPreview?.target?.destination.kind === 'inside' ? dragPreview.target.destination.id : null
  const dropLine = dragPreview?.target?.line

  function sectionStats(tasks: Task[]) {
    let done = 0
    for (const task of tasks) {
      if (stats.get(task.id)?.complete) done++
    }
    return { total: tasks.length, done }
  }

  function foldableGroup(id: string, title: string, items: React.ReactNode, count?: number, doneCount?: number) {
    const closed = groupClosed(id)
    const group = w[id]
    const section = group?.kind === 'section' ? group : null
    return <section className={'task-section' + (closed ? ' is-collapsed' : '')} data-task-group={group?.id}
      data-drop-inside={insideTarget === id ? '' : undefined} key={id}>
      <header data-drop-task={group?.id} data-sort-section={section?.id}
        data-drag-origin={dragPreview?.source.id === section?.id && !!section ? '' : undefined}
        {...(section ? objectMenuHandlers({ kind: 'section', id: section.id }) : {})}
        onPointerDown={section ? e => {
          startTouchLongPress({ kind: 'section', id: section.id }, e, section)
          drag.start(section, e)
        } : undefined}>
        <h2>
          <button type="button" className="group-toggle" data-drag-surface={section ? '' : undefined}
            aria-expanded={!closed} onClick={() => setGroupClosed(id, !closed)}>
            <span className="group-toggle-main">
              <span className="group-title">{title}</span>
              {count !== undefined && <small className="section-count" aria-hidden="true">{count}</small>}
            </span>
            <span className="group-toggle-end" aria-hidden="true">
              {closed && count !== undefined && count > 0 && doneCount !== undefined && (
                <span className="section-collapsed-summary">
                  {t('{done}/{total} 已完成', { done: doneCount, total: count })}
                </span>
              )}
              <span className="group-fold-box">
                <ChevronRight className={closed ? '' : 'turned'} />
              </span>
            </span>
          </button>
        </h2>
      </header>
      <Collapsible open={!closed}>
        <div className="section-rule" aria-hidden="true" />
        {items}
        <div className="section-end-pad" aria-hidden="true" />
      </Collapsible>
    </section>
  }
  const markedVisibleTasks = visible.filter(t => marked.has(t.id))
  const selectedTasks = markedVisibleTasks.filter(t =>
    !ancestors(w, t).some(parent => marked.has(parent.id)))
  const allMarkedComplete = markedVisibleTasks.length > 0 && markedVisibleTasks.every(t => stats.get(t.id)?.complete)
  const allMarkedPinned = markedVisibleTasks.length > 0 && markedVisibleTasks.every(t => pinned.has(t.id))
  const allVisibleMarked = visible.length > 0 && visible.every(t => marked.has(t.id))
  const multiSelect = marked.size > 0
  const dragSourcesFor = (source: DragSource): DragSource[] =>
    source.kind === 'task' && marked.has(source.id) && selectedTasks.length > 1
      ? selectedTasks
      : [source]
  function visibleRowIds() {
    return Array.from(canvasRef.current?.querySelectorAll<HTMLElement>('[data-task-row]') ?? [])
      .filter(row => !row.closest('[inert]'))
      .map(row => row.dataset.taskRow!)
  }
  function exitMultiSelect(keepSelection = true) {
    if (!marked.size) return
    const anchor = markedAnchor.current
    setMarked(new Set())
    if (keepSelection && anchor && visibleIds.has(anchor) && anchor !== focusedTaskId) {
      setSelectedTaskId(anchor)
    }
  }
  function selectTask(id: string, opts: { range?: boolean; ctrl?: boolean; fromBox?: boolean } = {}) {
    const ids = visibleRowIds()
    const currentAnchor = markedAnchor.current ?? selectedTaskId ?? focusedTaskId
    setSelectedTaskId(null)
    if (opts.range) {
      const anchor = currentAnchor && ids.includes(currentAnchor) ? currentAnchor : null
      if (anchor) {
        const start = ids.indexOf(anchor), end = ids.indexOf(id)
        if (start >= 0 && end >= 0) {
          const rangeIds = ids.slice(Math.min(start, end), Math.max(start, end) + 1)
          setMarked(previous => {
            const next = opts.ctrl ? new Set(previous) : new Set<string>()
            rangeIds.forEach(value => next.add(value))
            return next
          })
          markedAnchor.current = anchor
          return
        }
      }
      setMarked(new Set([id]))
      markedAnchor.current = id
      return
    }
    if (opts.ctrl && marked.size === 0) {
      const next = new Set<string>()
      if (currentAnchor && currentAnchor !== id && visibleIds.has(currentAnchor)) {
        next.add(currentAnchor)
      }
      next.add(id)
      setMarked(next)
      markedAnchor.current = id
      return
    }
    setMarked(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      if (next.size === 0) markedAnchor.current = null
      else markedAnchor.current = id
      return next
    })
  }
  function toggleSelectAllVisible() {
    const allIds = visible.map(t => t.id)
    const allMarked = allIds.length > 0 && allIds.every(id => marked.has(id))
    setMarked(allMarked ? new Set() : new Set(allIds))
    if (allMarked) markedAnchor.current = null
    else if (allIds.length) markedAnchor.current = allIds[0]
  }
  async function toggleBatchComplete() {
    if (!selectedTasks.length) return
    const nextCompleted = !allMarkedComplete
    if (await dispatchBatch(selectedTasks.map(t => ({ action: 'toggle', completed: nextCompleted, id: t.id })))) {
      showUndoToast((nextCompleted ? '已完成 ' : '已重开 ') + markedVisibleTasks.length + ' 项')
      setMarked(new Set())
      markedAnchor.current = null
    }
  }
  function toggleBatchPin() {
    if (!markedVisibleTasks.length) return
    const nextPinned = !allMarkedPinned
    for (const task of markedVisibleTasks) {
      if (pinned.has(task.id) !== nextPinned) {
        updatePreferences({ pinned: [task.id, nextPinned] })
      }
    }
  }
  function focusTask(t: Task) {
    setFocusedTaskId(t.id)
    setSelectedTaskId(null)
    markedAnchor.current = t.id
    open(t)
  }
  useEffect(() => {
    if (focusedTaskId && w[focusedTaskId]?.kind !== 'task') setFocusedTaskId(null)
    if (selectedTaskId && w[selectedTaskId]?.kind !== 'task') setSelectedTaskId(null)
    if (marked.size > 0) {
      let stale = false
      for (const id of marked) {
        if (w[id]?.kind !== 'task') { stale = true; break }
      }
      if (stale) {
        setMarked(previous => {
          const next = new Set([...previous].filter(id => w[id]?.kind === 'task'))
          if (next.size === 0) markedAnchor.current = null
          return next
        })
      }
    }
  }, [w, focusedTaskId, selectedTaskId, marked])
  function editTitle(task: Task) {
    setRename({ id: task.id, title: task.title })
    setObjectMenu(null)
  }
  async function commitTitle(id: string, title: string) {
    if (rename?.id !== id) return
    setRename(null)
    const task = w[id]
    if (title.trim() && task?.kind === 'task' && title.trim() !== task.title)
      await dispatch({ action: 'edit', id, values: { title: title.trim() } }, { title: task.title })
    requestAnimationFrame(() => canvasRef.current?.querySelector<HTMLButtonElement>('[data-task-row="' + id + '"] .task-label')?.focus())
  }
  function actionFor(action: TaskAction['kind'], tasks: Task[]) {
    if (tasks.length) setTaskAction({ kind: action, tasks })
  }
  async function removeTasks(tasks: Task[], nextSelectedId?: string | null) {
    if (await dispatchBatch(tasks.map(t => ({ action: 'remove', id: t.id })))) {
      showUndoToast('已删除 ' + tasks.length + ' 项', '撤销删除')
      setMarked(new Set())
      markedAnchor.current = null
      if (nextSelectedId !== undefined) {
        setSelectedTaskId(nextSelectedId)
        markedAnchor.current = nextSelectedId
      }
      return true
    }
    return false
  }
  async function applyTaskAction(value: { due: string | null; time?: string | null; destination: string; tag: string }) {
    if (!taskAction) return false
    const { kind, tasks } = taskAction
    if (kind === 'remove') return removeTasks(tasks)
    const target = w[value.destination]
    if (kind === 'move' && (!target || target.kind === 'task')) return false
    const commands: Input[] = tasks.map(task => {
      const t = w[task.id]
      if (t?.kind !== 'task') return { action: 'edit', id: task.id, values: {} }
      const values = kind === 'date' ? reschedule(t, value.due, value.time)
        : kind === 'tag' ? { tags: [...new Set([...t.tags, value.tag])] }
          : target.kind === 'list' ? { listId: target.id, sectionId: null, parentId: null }
            : target.kind === 'section' ? { listId: target.listId, sectionId: target.id, parentId: null } : {}
      return { action: 'edit', id: t.id, values }
    })
    if (!await dispatchBatch(commands)) return false
    setMarked(new Set())
    return true
  }
  function requestDelete(items: Task[], nextSelectedId?: string | null) {
    if (items.length > 1 || items.some(t => children(w, t.id).length))
      actionFor('remove', items)
    else if (items.length) void removeTasks(items, nextSelectedId)
  }
  function snapshotTaskTrees(roots: Task[]): CopiedTaskTree[] {
    const rootSet = new Set(roots.map(r => r.id))
    const deduped = roots.filter(t => !ancestors(w, t).some(parent => rootSet.has(parent.id)))
    return deduped.map(root => {
      const tree = subtree(w, root)
      const ids = new Map(tree.map((item, i) => [item.id, i]))
      return tree.map(item => ({
        title: item.title,
        notes: item.notes,
        tags: [...item.tags],
        priority: item.priority,
        due: item.due,
        time: item.time,
        location: item.location,
        repeat: item.repeat,
        parentIndex: item.id === root.id ? null : (ids.get(item.parentId!) ?? null),
      }))
    })
  }
  function buildPasteCommands(
    trees: CopiedTaskTree[],
    target: { listId: string; sectionId: string | null; parentId: string | null; afterId?: string },
  ): { commands: Input[]; rootIds: string[] } {
    if (!trees.length) return { commands: [], rootIds: [] }
    const resolvedSectionId =
      target.parentId !== null
        ? target.sectionId
        : target.sectionId ??
          (all
            .filter((e): e is Section => e.kind === 'section' && e.listId === target.listId)
            .sort((a, b) => a.order - b.order)[0]?.id ??
            defaultSectionId(target.listId))
    const after = target.afterId ? w[target.afterId] : null
    const nextSibling =
      after?.kind === 'task'
        ? all
            .filter(
              (row): row is Task =>
                row.kind === 'task' &&
                row.order > after.order &&
                row.parentId === target.parentId &&
                row.listId === target.listId &&
                row.sectionId === resolvedSectionId,
            )
            .sort((a, b) => a.order - b.order)[0]
        : undefined
    const commands: Input[] = []
    const rootIds: string[] = []
    trees.forEach((tree, treeIndex) => {
      const ids = tree.map(() => crypto.randomUUID())
      const rootOrder =
        after?.kind === 'task'
          ? after.order + ((nextSibling ? nextSibling.order - after.order : 1000) * (treeIndex + 1)) / (trees.length + 1)
          : undefined
      tree.forEach((item, i) => {
        if (item.parentIndex === null) rootIds.push(ids[i])
        commands.push({
          action: 'create',
          id: ids[i],
          values: {
            title: item.title,
            notes: item.notes,
            tags: [...item.tags],
            ...(item.priority && item.priority !== 'none' ? { priority: item.priority } : {}),
            due: item.due,
            time: item.time,
            location: item.location,
            repeat: item.repeat,
            zone: localZone,
            listId: target.listId,
            sectionId: resolvedSectionId,
            parentId: item.parentIndex === null ? target.parentId : ids[item.parentIndex],
            ...(item.parentIndex === null && rootOrder !== undefined ? { order: rootOrder } : {}),
          },
        })
      })
    })
    return { commands, rootIds }
  }
  function copyTasks(roots: Task[]) {
    if (!roots.length) return
    const trees = snapshotTaskTrees(roots)
    if (!trees.length) return
    setCopiedTrees(trees)
    const plain = trees.map(tree => tree[0].title).join('\n')
    try {
      void navigator.clipboard?.writeText(plain)
    } catch {
      // Clipboard write is optional; in-app clipboard still works.
    }
    toast.success(trees.length > 1 ? `已复制 ${trees.length} 项` : '已复制事项')
  }
  async function pasteTasks(target: { listId: string; sectionId: string | null; parentId: string | null; afterId?: string }) {
    if (!copiedTrees.length) return
    const { commands, rootIds } = buildPasteCommands(copiedTrees, target)
    if (!commands.length) return
    if (commands.length > 500) {
      setFeedback('每次最多粘贴 500 个事项')
      return
    }
    if (await dispatchBatch(commands)) {
      rootIds.forEach(id => markEntering(id))
      if (target.parentId) reveal([...ancestors(w, w[target.parentId] as Task).map(a => a.id), target.parentId])
      toast.success(copiedTrees.length > 1 ? `已粘贴 ${copiedTrees.length} 项` : '已粘贴事项')
    }
  }
  async function duplicateTasks(roots: Task[]) {
    if (!roots.length) return
    const rootSet = new Set(roots.map(r => r.id))
    const deduped = roots.filter(t => !ancestors(w, t).some(parent => rootSet.has(parent.id)))
    if (!deduped.length) return
    const allCommands: Input[] = []
    const allRootIds: string[] = []
    const sameContainer = deduped.every(
      t => t.listId === deduped[0].listId && t.sectionId === deduped[0].sectionId && t.parentId === deduped[0].parentId,
    )
    if (sameContainer) {
      const last = deduped[deduped.length - 1]
      const { commands, rootIds } = buildPasteCommands(snapshotTaskTrees(deduped), {
        listId: last.listId,
        sectionId: last.sectionId,
        parentId: last.parentId,
        afterId: last.id,
      })
      allCommands.push(...commands)
      allRootIds.push(...rootIds)
    } else {
      for (const root of deduped) {
        const { commands, rootIds } = buildPasteCommands(snapshotTaskTrees([root]), {
          listId: root.listId,
          sectionId: root.sectionId,
          parentId: root.parentId,
          afterId: root.id,
        })
        allCommands.push(...commands)
        allRootIds.push(...rootIds)
      }
    }
    if (!allCommands.length) return
    if (allCommands.length > 500) {
      setFeedback('每次最多制作 500 个事项的副本')
      return
    }
    if (await dispatchBatch(allCommands)) {
      allRootIds.forEach(id => markEntering(id))
      if (marked.size > 0) {
        setMarked(new Set())
        markedAnchor.current = null
      }
      toast.success(deduped.length > 1 ? `已制作 ${deduped.length} 个副本` : '已制作副本')
    }
  }
  function saveTemplate(task: Task) {
    const tree = subtree(w, task)
    if (tree.length > 500) { setFeedback('模板最多包含 500 个事项'); return }
    const start = Temporal.PlainDate.from(task.due ?? now)
    const ids = new Map(tree.map((item, i) => [item.id, i]))
    updatePreferences({ template: {
      id: crypto.randomUUID(), title: task.title,
      items: tree.map(item => ({
        title: item.title, notes: item.notes, tags: item.tags,
        ...(item.priority && item.priority !== 'none' ? { priority: item.priority } : {}),
        parent: item.id === task.id ? null : ids.get(item.parentId!)!,
        time: item.time, offset: item.due ? start.until(Temporal.PlainDate.from(item.due)).days : null,
      })),
    } })
    toast.success('已保存为模板')
  }
  async function applyTemplate(template: TaskTemplate) {
    const target = templateList
    if (!target) return
    const ids = template.items.map(() => crypto.randomUUID())
    if (await dispatchBatch(template.items.map((item, i) => ({
      action: 'create', id: ids[i], values: {
        title: item.title, notes: item.notes, tags: item.tags,
        ...(item.priority ? { priority: item.priority } : {}),
        zone: localZone, listId: target.id, parentId: item.parent === null ? null : ids[item.parent],
        due: item.offset === null ? null : Temporal.PlainDate.from(now).add({ days: item.offset }).toString(),
        time: item.time,
      },
    })))) {
      setTemplateListId(null)
      toast.success('已在「' + target.title + '」中创建事项')
    }
  }
  function showTask(task: Task) {
    pick(task.listId, () => {
      setQuery('')
      setTag('')
      revealTaskGroup(task.listId, task.sectionId)
      reveal(ancestors(w, task).map(t => t.id))
      open(task, false)
    })
  }
  async function shift(row: Entity, dir: number) {
    if (row.kind === 'task' && listSorts[row.listId] && listSorts[row.listId] !== 'manual')
      setListSorts(previous => ({ ...previous, [row.listId]: 'manual' }))
    if (row.kind === 'list' && row.inbox) return
    const siblings = all.filter(
      (e) =>
        e.kind === row.kind &&
        (e.kind === 'list'
          ? !e.inbox
          : e.kind === 'section'
            ? row.kind === 'section' && e.listId === row.listId
            : row.kind === 'task' &&
              e.listId === row.listId &&
              e.sectionId === row.sectionId &&
              e.parentId === row.parentId),
    )
    const i = siblings.findIndex((e) => e.id === row.id)
    const order = nextOrder(siblings, i, dir)
    if (order === null) return
    if (row.kind === 'task') captureForFlip()
    await dispatch({
      action: 'edit',
      id: row.id,
      kind: row.kind,
      values: { order },
    })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      const el = e.target as HTMLElement | null
      const editing = isEditableElement(el)

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && (!modalOpen || palette)) {
        e.preventDefault()
        setPalette(value => !value)
        return
      }
      if (modalOpen) return
      const inDetails = Boolean(el?.closest('.details'))
      const domRowId = el?.closest<HTMLElement>('[data-task-row]')?.dataset.taskRow ?? null
      const activeId = selectedTaskId ?? focusedTaskId ?? domRowId
      const activeEntity = activeId && visibleIds.has(activeId) ? w[activeId] : null
      const activeTask = activeEntity?.kind === 'task' ? activeEntity : null
      const listShortcutsBlocked = editing || manage || settingsTab || inDetails || (isMobileViewport && narrowPage === 'detail')

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (!editing && data?.undo) {
          e.preventDefault()
          void handleUndo()
        }
        return
      }
      if (!listShortcutsBlocked && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        const key = e.key.toLowerCase()
        if (key === 'c' && !window.getSelection()?.toString()) {
          const targets = multiSelect ? selectedTasks : activeTask ? [activeTask] : []
          if (targets.length) {
            e.preventDefault()
            copyTasks(targets)
          }
          return
        }
        if (key === 'v' && copiedTrees.length > 0 && view !== 'done') {
          if (activeTask && !flat) {
            e.preventDefault()
            void pasteTasks({
              listId: activeTask.listId,
              sectionId: activeTask.sectionId,
              parentId: activeTask.parentId,
              afterId: activeTask.id,
            })
            return
          }
          const destList = selected ?? inbox
          if (destList) {
            e.preventDefault()
            void pasteTasks({ listId: destList.id, sectionId: null, parentId: null })
            return
          }
        }
        if (key === 'd' && view !== 'done') {
          const targets = multiSelect ? selectedTasks : activeTask ? [activeTask] : []
          if (targets.length) {
            e.preventDefault()
            void duplicateTasks(targets)
          }
          return
        }
      }

      if (e.key === 'Escape') {
        if (mobileSettingsPage && !document.querySelector('[role="alertdialog"], [role="dialog"]')) {
          e.preventDefault()
          closeSettings()
          return
        }
        if (manage || settingsTab) return
        if (draft) {
          e.preventDefault()
          setDraft(null)
          return
        }
        if (marked.size) {
          e.preventDefault()
          exitMultiSelect(true)
          return
        }
        if (detail && (!dockDetails || inDetails)) return
        if (showFilters) {
          e.preventDefault()
          setShowFilters(false)
          return
        }
        if (isMobileViewport && !onHome && !editing) {
          e.preventDefault()
          navigation.back()
        }
        return
      }

      if (listShortcutsBlocked) return

      // Alt + Up/Down reorders active task row.
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        if (activeTask) {
          e.preventDefault()
          void shift(activeTask, e.key === 'ArrowUp' ? -1 : 1)
        }
        return
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === '?') { e.preventDefault(); setHelp(true); return }
      if (e.key === '/') {
        e.preventDefault()
        focusSearch()
        return
      }

      const onForeignControl = Boolean(
        el && el.closest('button, a, [role="button"]') && !el.closest('[data-task-row] .task-label'),
      )

      if (e.key.toLowerCase() === 'n' && (onHome || view !== 'done')) {
        e.preventDefault()
        if (onHome) quickAddFromHome()
        else if (activeTask && !flat) openInlineDraft(activeTask.sectionId, activeTask.parentId, activeTask.listId, activeTask.id)
        else openDefaultDraft()
        return
      }

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const ids = visibleRowIds()
        if (!ids.length) return
        e.preventDefault()
        const currentId = selectedTaskId ?? focusedTaskId
        const idx = currentId ? ids.indexOf(currentId) : -1
        const nextIdx =
          idx < 0
            ? e.key === 'ArrowDown'
              ? 0
              : ids.length - 1
            : (idx + (e.key === 'ArrowDown' ? 1 : -1) + ids.length) % ids.length
        const nextId = ids[nextIdx]
        setSelectedTaskId(nextId)
        markedAnchor.current = nextId
        if (document.activeElement instanceof HTMLElement && document.activeElement.closest('[data-task-row]')) {
          document.activeElement.blur()
        }
        requestAnimationFrame(() => {
          canvasRef.current?.querySelector<HTMLElement>(`[data-task-row="${nextId}"]`)?.scrollIntoView({ block: 'nearest' })
        })
        return
      }

      if ((e.key === 'Delete' || (IS_APPLE_PLATFORM && e.key === 'Backspace')) && !onForeignControl) {
        if (marked.size > 0 && selectedTasks.length > 0) {
          e.preventDefault()
          requestDelete(selectedTasks)
          return
        }
        if (activeTask) {
          e.preventDefault()
          const ids = visibleRowIds()
          const idx = ids.indexOf(activeTask.id)
          const nextId = ids[idx + 1] ?? ids[idx - 1] ?? null
          requestDelete([activeTask], nextId)
          return
        }
      }

      if (e.key === ' ' && !onForeignControl) {
        if (marked.size > 0 && selectedTasks.length > 0) {
          e.preventDefault()
          void toggleBatchComplete()
          return
        }
        if (activeTask) {
          e.preventDefault()
          const p = stats.get(activeTask.id)
          if (p) void handleToggleTask(activeTask, !p.complete)
          return
        }
      }

      if (activeTask) {
        if (e.key === 'F2') { e.preventDefault(); editTitle(activeTask); return }
        if (e.key.toLowerCase() === 'd') {
          e.preventDefault()
          actionFor('date', marked.size > 0 ? markedVisibleTasks : [activeTask])
          return
        }
        if (e.key.toLowerCase() === 'm') {
          e.preventDefault()
          actionFor('move', marked.size > 0 ? selectedTasks : [activeTask])
          return
        }
        if (e.key === 'Enter' && !onForeignControl) {
          e.preventDefault()
          focusTask(activeTask)
          return
        }
        if (e.key === 'Tab' && !flat && !onForeignControl && (e.shiftKey ? !!activeTask.parentId : visible.some(t => t.order < activeTask.order && t.parentId === activeTask.parentId && t.listId === activeTask.listId && t.sectionId === activeTask.sectionId))) {
          e.preventDefault()
          void indentExistingTask(activeTask, e.shiftKey)
          return
        }
        if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !flat) {
          const subs = children(w, activeTask.id)
          if (subs.length > 0) {
            e.preventDefault()
            changeCollapsed([activeTask.id], e.key === 'ArrowLeft')
          }
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function renderDraftRow(depth = 0) {
    if (!draft) return null
    const { chips } = parseTaskInput(draft.title, now, inputZone, draft.ignoredTokens)
    return (
      <Popover open={chips.length > 0}>
        <PopoverAnchor asChild>
          <div
            ref={draftRowRef}
            data-draft-row
            data-draft-focus
            className="task-row draft-row"
            style={{ '--task-depth': Math.min(depth, 6) } as React.CSSProperties}
            onPointerDown={e => {
              if (e.target !== draftInputRef.current) e.preventDefault()
            }}
          >
            <span className="task-lead-slot">
              <span className="progress-ring draft-ring" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="20" height="20">
                  <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2" />
                </svg>
              </span>
            </span>
            <input
              ref={draftInputRef}
              className="draft-input"
              data-draft-focus
              aria-label="行内新建事项"
              placeholder={draft.parentId ? '输入子事项标题…' : '输入事项标题…'}
              value={draft.title}
              onChange={e => {
                const title = e.target.value
                setDraft(previous => previous ? { ...previous, title, ignoredTokens: new Set() } : null)
              }}
              onKeyDown={handleDraftKeyDown}
              onPaste={e => void handleDraftPaste(e)}
              onBlur={blurDraft}
            />
          </div>
        </PopoverAnchor>
        <PopoverContent align="start" sideOffset={5} aria-label="识别结果" data-draft-preview data-draft-focus
          className="flex w-auto max-w-[min(24rem,calc(100vw-24px))] flex-wrap gap-1.5 p-2"
          onOpenAutoFocus={e => e.preventDefault()} onCloseAutoFocus={e => e.preventDefault()}
          onEscapeKeyDown={e => {
            e.preventDefault()
            if (e.target !== draftInputRef.current && (e.target as Element)?.closest('[data-draft-preview]')) {
              e.stopPropagation()
              draftInputRef.current?.focus()
            }
          }}
          onBlur={blurDraft}>
          {chips.map(chip => {
            const key = chip.field + ':' + chip.index
            const enabled = !draft.ignoredTokens.has(key)
            return <Button type="button" size="small" variant="outline" key={key} aria-pressed={enabled}
              onPointerDown={e => e.preventDefault()}
              onClick={() => setDraft(previous => {
                if (!previous) return null
                const ignoredTokens = new Set(previous.ignoredTokens)
                if (ignoredTokens.has(key)) ignoredTokens.delete(key)
                else ignoredTokens.add(key)
                return { ...previous, ignoredTokens }
              })}>{chip.text} {enabled ? '×' : '+'}</Button>
          })}
        </PopoverContent>
      </Popover>
    )
  }

  function renderTask(t: Task, depth = 0): React.ReactNode {
    const p = stats.get(t.id)!,
      subs = children(displayW, t.id).filter(c => visibleIds.has(c.id)).sort(compareTree),
      isOpen = branchOpen(t.id),
      hasChildDraft = draft?.parentId === t.id,
      date = calendarDue(t, localZone),
      overdue = !p.complete && isOverdue(t, localZone, now),
      parentList = w[t.listId],
      trailParts = flat
        ? [
            ...(parentList?.kind === 'list' && !selected
              ? [parentList.title]
              : []),
            ...ancestors(w, t).map((v) => v.title),
          ]
        : [],
      trail = trailParts.join(' / '),
      isEntering = enteringIds.has(t.id)

    return (
      <div
        key={t.id}
        data-task-node={t.id}
        data-drag-origin={
          dragPreview && (dragPreview.source.id === t.id ||
            (dragPreview.source.kind === 'task' && marked.has(dragPreview.source.id) && marked.has(t.id)))
            ? ''
            : undefined
        }
        className={
          'task-node' +
          (isEntering ? ' is-entering' : '')
        }
      >
        <div className="task-node-inner">
          <div
            data-task-row={t.id}
            data-parent-id={t.parentId ?? ''}
            data-section-id={t.sectionId ?? ''}
            className={
              'task-row' +
              (p.complete ? ' is-complete' : '') +
              (focusedTaskId === t.id ? ' is-focused' : '') +
              (selectedTaskId === t.id ? ' is-selected' : '') +
              (marked.has(t.id) ? ' is-marked' : '')
            }
            aria-selected={multiSelect ? marked.has(t.id) : (selectedTaskId === t.id || focusedTaskId === t.id || undefined)}
            data-drop-inside={insideTarget === t.id ? '' : undefined}
            data-draggable={canDragTasks && rename?.id !== t.id ? '' : undefined}
            style={{ '--task-depth': Math.min(depth, 6) } as React.CSSProperties}
            {...objectMenuHandlers({ kind: 'task', id: t.id })}
            onPointerDown={e => {
              startTouchLongPress({ kind: 'task', id: t.id }, e, t)
              drag.start(t, e)
            }}
          >
            <span className={'task-lead-slot' + (multiSelect ? ' is-multi' : '')}>
              <Ring
                percent={p.percent}
                complete={p.complete}
                hasSubtasks={children(w, t.id).length > 0}
                hidden={multiSelect}
                label={
                  t.title +
                  '，' +
                  p.done +
                  '/' +
                  p.total +
                  '，' +
                  (p.complete ? '重开' : '完成')
                }
                onClick={() => void handleToggleTask(t, !p.complete)}
              />
              <button
                type="button"
                className={'task-select-box' + (marked.has(t.id) ? ' is-checked' : '')}
                aria-label={(marked.has(t.id) ? '取消选择 ' : '选择 ') + t.title}
                aria-pressed={marked.has(t.id)}
                aria-hidden={!multiSelect || undefined}
                tabIndex={multiSelect ? 0 : -1}
                data-no-drag
                onClick={e => {
                  e.stopPropagation()
                  if (!multiSelect) return
                  selectTask(t.id, { range: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, fromBox: true })
                }}
              >
                <Check strokeWidth={2.6} />
              </button>
            </span>
            {rename?.id === t.id ? <input autoFocus className="row-rename" aria-label="事项标题"
              value={rename.title} maxLength={500} onChange={e => setRename({ id: t.id, title: e.target.value })}
              onBlur={e => void commitTitle(t.id, e.currentTarget.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Escape') { e.stopPropagation(); setRename(null) }
                if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
              }} /> :
              <div className="task-copy">
                <button className="task-label" data-drag-surface title={t.title} onClick={e => {
                  if (e.shiftKey) { selectTask(t.id, { range: true, ctrl: e.ctrlKey || e.metaKey }); return }
                  if (e.ctrlKey || e.metaKey) { selectTask(t.id, { ctrl: true }); return }
                  if (multiSelect) {
                    if (isMobileViewport) { selectTask(t.id, { fromBox: true }); return }
                    setMarked(new Set())
                    focusTask(t)
                    return
                  }
                  focusTask(t)
                }} onDoubleClick={e => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey || multiSelect) return
                  editTitle(t)
                }}>
                  <span className="task-name">{t.title}</span>
                  {t.priority && t.priority !== 'none' && (
                    <span
                      className={'priority-badge is-' + t.priority}
                      aria-label={t.priority === 'high' ? '高优先级' : t.priority === 'medium' ? '中优先级' : '低优先级'}
                    >
                      {t.priority === 'high' ? '高' : t.priority === 'medium' ? '中' : '低'}
                    </span>
                  )}
                  {!focusMode && (trail || t.repeat || t.notes.trim() || imageTaskIds.has(t.id) || t.remindAt || pinned.has(t.id)) &&
                    <span className="task-meta">
                      {trail && <span className="task-trail" title={trail}>{trail}</span>}
                      {pinned.has(t.id) && <Pin aria-label="已置顶" />}
                      {t.repeat && <Repeat aria-label="重复事项" />}
                      {(() => {
                        const hasText = Boolean(t.notes.trim())
                        const hasImage = imageTaskIds.has(t.id)
                        if (hasText && hasImage) return <span className="inline-flex" title="有备注与图片" aria-hidden="true"><FileImage /></span>
                        if (hasText) return <span className="inline-flex" title="有备注" aria-hidden="true"><FileText /></span>
                        if (hasImage) return <span className="inline-flex" title="有图片" aria-hidden="true"><ImageIcon /></span>
                        return null
                      })()}
                      {t.remindAt && <Bell aria-label="已设提醒" />}
                    </span>}
                </button>
                {!focusMode && (t.tags.length > 0 || t.location) && <span className="task-tags task-meta">
                  {t.location && <span className="task-location" title={t.location}><MapPin /><span>{t.location}</span></span>}
                  {t.tags.slice(0,2).map(label => <button key={label} aria-label={'筛选标签 ' + label}
                    onClick={() => { setTag(tag === label ? '' : label); setShowFilters(true) }} title={label}><Hash /><span>{label}</span></button>)}
                  {t.tags.length > 2 && <span className="task-tags-more">+{t.tags.length - 2}</span>}
                </span>}
              </div>}
            {date && <button className={'row-date' + (overdue ? ' overdue' : '')}
              title={relativeDue(t, localZone, now)}
              aria-label={'改期 ' + t.title + '，' + relativeDue(t, localZone, now)}
              onClick={() => actionFor('date', [t])}><span>{relativeDue(t, localZone, now)}</span></button>}
            {children(w, t.id).length > 0 && (
              <span
                className={'count-pill' + (!flat && subs.length > 0 && isOpen ? ' is-open' : '')}
                title={p.done + '/' + p.total}
              >
                {p.done}/{p.total}
              </span>
            )}
            <span className="task-fold-slot">
              {!flat && subs.length > 0 && (
                <button
                  type="button"
                  className={'disclosure task-fold-btn' + (isOpen ? ' is-open' : '')}
                  aria-label={(isOpen ? '折叠' : '展开') + ' ' + t.title}
                  aria-expanded={isOpen}
                  data-no-drag
                  onClick={(e) => {
                    e.stopPropagation()
                    changeCollapsed([t.id], isOpen)
                  }}
                >
                  <span className="task-fold-box" aria-hidden="true">
                    <ChevronRight />
                  </span>
                </button>
              )}
            </span>
          </div>
          {!flat && (subs.length > 0 || hasChildDraft) && (
            <Collapsible
              open={isOpen || hasChildDraft}
              skipAnimation={subs.length > 50}
            >
              <div
                className="task-children"
                style={{ '--guide-depth': Math.min(depth, 5) } as CSSProperties}
              >
                {renderSiblings(subs, depth + 1)}
                {hasChildDraft && !draft?.afterId && renderDraftRow(depth + 1)}
              </div>
            </Collapsible>
          )}
        </div>
      </div>
    )
  }

  function rootDraftHere(listId: string, sectionId: string | null) {
    return draft?.listId === listId && draft.sectionId === sectionId && !draft.parentId && !draft.afterId
  }

  function renderSiblings(rows: Task[], depth = 0) {
    return rows.map(t => <Fragment key={t.id}>
      {renderTask(t, depth)}
      {draft?.afterId === t.id && renderDraftRow(depth)}
    </Fragment>)
  }

  const conflict = data?.conflict && data.queue[0]
  const activeTaskExists = detail?.fresh || (detail && w[detail.id])
  useEffect(() => {
    if (detail && !activeTaskExists && !modalOpen) {
      if (navigation.page.kind === 'detail') navigation.back('list')
      else closeDetailImmediate()
    }
  }, [detail, activeTaskExists, modalOpen, closeDetailImmediate])
  const detailActive = !!(detail && (detail.fresh || w[detail.id]))
  const detailOpen = detailActive && !detailClosing
  const sidebarOpen = displayPrefs.sidebar !== 'closed' && !focusMode
  const dockDetails = viewportWidth > 1160
  const floatingDetails = detailOpen && !dockDetails && !isMobileViewport
  function closeFloatingDetails() {
    if (navigation.page.kind === 'detail') navigation.back('list')
    else if (detailsGuard.current) detailsGuard.current(closeDetail)
    else closeDetail()
  }
  function handleWorkspaceClick(event: ReactMouseEvent<HTMLDivElement>) {
    const target = event.target
    if (!(target instanceof Element)) return
    const dismissDrawer = floatingDetails && !dialogOpen && event.currentTarget.contains(target) &&
      target.closest('.main, .sidebar-column') && !target.closest(
        'button, a, input, textarea, select, label, summary, [contenteditable], [role="button"], ' +
        '[role="separator"], [data-task-row], [data-draft-focus], [data-slot="scroll-area-scrollbar"]',
      )
    if (dismissDrawer) {
      event.stopPropagation()
      if (draft) void commitDraft(false).then(ok => { if (ok) closeFloatingDetails() })
      else closeFloatingDetails()
    } else if (draft?.title.trim() && !target.closest('[data-draft-focus], [data-blank-add]')) {
      void commitDraft(false)
    }
  }
  const paneRoom = viewportWidth - TASK_PANE_MIN
  const preferredLeft = paneWidths.left || (dockDetails ? 264 : viewportWidth > 960 ? 236 : 214)
  const preferredRight = paneWidths.right || (dockDetails ? 356 : 380)
  const rightLimit = Math.min(560, dockDetails ? paneRoom - (sidebarOpen ? LEFT_PANE_MIN : 0) : viewportWidth - 96)
  const rightWidth = Math.max(RIGHT_PANE_MIN, Math.min(preferredRight, rightLimit))
  const leftLimit = Math.max(LEFT_PANE_MIN, Math.min(440, paneRoom - (dockDetails && detailOpen ? rightWidth : 0)))
  const leftWidth = Math.max(LEFT_PANE_MIN, Math.min(preferredLeft, leftLimit))
  const rightDragLimit = Math.max(RIGHT_PANE_MIN, dockDetails && sidebarOpen ? Math.min(rightLimit, paneRoom - leftWidth) : rightLimit)
  const lastViewedTask = lastViewedTaskId ? w[lastViewedTaskId] : undefined
  const settingsOpen = Boolean(settingsTab) && !settingsClosing
  const mobileSettingsPage = isMobileViewport && settingsOpen
  const narrowPage = detailOpen ? 'detail' : onHome ? 'home' : 'list'
  const mainInert = isMobileViewport && (narrowPage !== 'list' || settingsOpen)
  const swipeBack = useSwipeBack({
    rootRef: workspaceRef,
    getMode() {
      if (isMobileViewport) {
        if (settingsOpen) return 'settings'
        if (narrowPage === 'detail') {
          return navigation.previousPage?.kind === 'detail' ? 'subdetail' : 'detail'
        }
        return narrowPage === 'list' ? 'list' : null
      }
      return floatingDetails ? 'drawer' : null
    },
    getDepth: () => navigation.depth(),
    isBlocked: () =>
      Boolean(
        manage ||
        palette ||
        help ||
        taskAction ||
        smartEditor ||
        templateList ||
        removingSmart ||
        menuTitle ||
        (!isMobileViewport && settingsTab),
      ) ||
      drag.dragging() ||
      drag.holdingMenu(),
    onTrackStart: () => drag.cancelTouchHold(),
    onSuppressClick: () => { suppressSwipeClick.current = performance.now() + 350 },
    onCommit(mode, expectedDepth) {
      if (mode === 'settings') {
        closeSettingsImmediate()
        return
      }
      if (mode === 'drawer') {
        closeFloatingDetails()
        return
      }
      navigation.back(undefined, expectedDepth)
    },
  })
  const pendingCount = (data?.queue.length ?? 0) + (data?.preferenceQueue?.length ?? 0) + imagesPending
  const hasUnsavedChanges = pendingCount > 0 || Boolean(draft?.title.trim())

  useEffect(() => {
    const onPwaSync = () => {
      if (offline) {
        toast.info(t('当前离线，更改已保存在本机'))
        return
      }
      void sync(user.id)
        .then(() => toast.success(t('已同步最新数据')))
        .catch(() => toast.error(t('同步失败，请稍后重试')))
    }
    window.addEventListener(PWA_SYNC_EVENT, onPwaSync)
    return () => window.removeEventListener(PWA_SYNC_EVENT, onPwaSync)
  }, [offline, user.id])

  useEffect(() => {
    if (!hasUnsavedChanges) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [hasUnsavedChanges])
  const [syncOpen, setSyncOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const isSynced = Boolean(data?.initialized && !pendingCount && !offline && !error && !data?.conflict)
  const syncLabel = offline ? t('离线 · 本机保存') : data?.conflict ? t('同步冲突')
    : pendingCount ? t(`${pendingCount} 项待同步`)
      : error ? t('同步异常') : data?.initialized ? t('已同步') : t('正在连接')
  const syncTone = data?.conflict || error ? 'is-error' : offline || pendingCount > 0 ? 'is-warning' : 'is-normal'

  async function triggerManualSync() {
    if (offline || syncing) return
    setSyncing(true)
    try {
      const ok = await retrySync()
      if (ok) toast.success(t('已同步最新数据'))
      else toast.error(t('同步失败，请稍后重试'))
    } finally {
      setSyncing(false)
    }
  }

  async function retryBannerSync() {
    if (syncing) return
    setSyncing(true)
    try {
      const ok = await retrySync()
      if (ok) toast.success(t('已同步最新数据'))
      else toast.error(t('同步失败，请稍后重试'))
    } finally {
      setSyncing(false)
    }
  }

  useEffect(() => {
    if (settingsTab) setSyncOpen(false)
  }, [settingsTab])

  const syncControl = (
    <Popover open={syncOpen} onOpenChange={setSyncOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className={'sync-trigger ' + syncTone + (syncing ? ' is-syncing' : '')}
              aria-label={syncLabel}
            >
              {offline ? <CloudOff aria-hidden="true" /> : <Cloud aria-hidden="true" />}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{syncLabel}</TooltipContent>
      </Tooltip>
      <PopoverContent className="sync-popover" side="top" align="start" sideOffset={8}>
        <div className="sync-popover-head">
          <span className={'sync-popover-badge ' + syncTone} aria-hidden="true">
            {offline ? <CloudOff size={15} /> : <Cloud size={15} />}
          </span>
          <div className="sync-popover-title-wrap">
            <strong className="sync-popover-title">{syncLabel}</strong>
            <span className="sync-popover-sub">
              {offline ? t('当前处于离线状态') : data?.initialized ? t('云端数据已连接') : t('正在建立连接')}
            </span>
          </div>
        </div>
        <div className="sync-popover-meta">
          <div>
            <span>{t('网络状态')}</span>
            <strong>{offline ? t('离线') : t('在线')}</strong>
          </div>
          <div>
            <span>{t('待同步队列')}</span>
            <strong>{pendingCount > 0 ? t(`${pendingCount} 项`) : t('无')}</strong>
          </div>
        </div>
        {(error || data?.conflict) && (
          <p className="sync-popover-error" role="alert">
            {data?.conflict ? t('存在同步冲突，请在弹窗中处理。') : error}
          </p>
        )}
        <Button
          type="button"
          size="small"
          variant="default"
          className="sync-popover-btn"
          disabled={offline || syncing}
          onClick={() => void triggerManualSync()}
        >
          <RefreshCw size={14} className={syncing ? 'sync-spin' : undefined} />
          {syncing ? t('正在同步…') : t('立即同步')}
        </Button>
      </PopoverContent>
    </Popover>
  )
  const allTags = [...new Set(tasks.flatMap((t) => t.tags))].sort()
  const emptyState = !visible.length && !draft ? (
    <div className="empty">
      <div className="empty-icon">{view === 'done' ? <CheckCheck /> : <Inbox />}</div>
      <h2>{t(filtering ? '没有匹配的事项' : view === 'today' ? '今天没有事项'
        : view === 'done' ? '暂无已完成事项' : '暂无事项')}</h2>
      {!filtering && view !== 'done' && <p>{t('新建事项或在空白处添加')}</p>}
    </div>
  ) : null

  return (
    <div
      ref={workspaceRef}
      onClickCapture={handleWorkspaceClick}
      className={
        'workspace density-' +
        displayPrefs.density +
        (sidebarOpen ? '' : ' sidebar-collapsed') +
        (detailOpen ? ' with-details' : '') +
        (mobileSettingsPage ? ' with-settings' : '')
      }
      data-page={narrowPage}
      style={{ '--left-pane-width': `${leftWidth}px`, '--right-pane-width': `${rightWidth}px` } as CSSProperties}
    >
      <div className="sidebar-column">
      <div className="sidebar-clip">
      <nav
        id="workspace-navigation"
        className="sidebar"
        aria-label="工作区导航"
        inert={(isMobileViewport ? (!onHome || settingsOpen) : !sidebarOpen) || undefined}
      >
        <div className="brand-row">
          <Brand />
          <Button size="icon" variant="ghost" className="desktop-only" aria-label="收起侧栏"
            onClick={() => setDisplay('sidebar', 'closed')}><PanelLeftClose /></Button>
          <div className="brand-row-actions mobile-only">
            <Button
              type="button"
              size="icon"
              className="home-quick-add-btn"
              disabled={!inbox}
              onClick={e => { homeOrigin.current = e.currentTarget; quickAddFromHome() }}
              aria-label="快速添加事项"
            >
              <Plus />
            </Button>
          </div>
        </div>
        <button
          type="button"
          ref={homeSearchRef}
          className="sidebar-search-trigger"
          onClick={e => {
            if (onHome) homeOrigin.current = e.currentTarget
            setPalette(true)
          }}
        >
          <Search size={15} aria-hidden="true" />
          <span><span className="desktop-only">{t('搜索或命令…')}</span><span className="mobile-only">{t('搜索事项、列表或命令…')}</span></span>
          <kbd className="desktop-only">{MOD_KEY} K</kbd>
        </button>
        <ScrollArea label="工作区导航" className="scroll-area-fill" viewportProps={{ className: 'nav-scroll', 'data-drag-scroll': true }}>
        <div className="nav-group nav-block">
          <h2 className="sr-only">工作区</h2>
          {smart.map(({ id, name, Icon }) => {
            const count = tasks.filter((t) => matches(t, id, true)).length
            return (
              <button
                className={'nav-item ' + (!isMobileViewport && view === id ? 'active' : '')}
                data-smart-view={id}
                key={id}
                onClick={e => { if (onHome) homeOrigin.current = e.currentTarget; pick(id) }}
              >
                <span className="nav-block-top">
                  <Icon aria-hidden="true" />
                  <small>{count}</small>
                </span>
                <span className="nav-block-label">{t(name)}</span>
              </button>
            )
          })}
        </div>
        <div className="nav-group">
          <header>
            <h2>{t('我的列表')}</h2>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-label={t('新建列表')}
                  onClick={() => setManage({ kind: 'list' })}
                >
                  <Plus />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t('新建列表')}</TooltipContent>
            </Tooltip>
          </header>
          {lists.map((l) => {
            const listCount = tasks.filter((t) => matches(t, l.inbox ? 'inbox' : l.id, true)).length
            return (
            <div
              className={'list-nav ' + (!isMobileViewport && selected?.id === l.id ? 'active' : '')}
              data-drop-task={l.id}
              data-sort-list={l.inbox ? undefined : l.id}
              data-drop-inside={insideTarget === l.id ? '' : undefined}
              data-drag-origin={dragPreview?.source.id === l.id ? '' : undefined}
              {...objectMenuHandlers({ kind: 'list', id: l.id })}
              onPointerDown={e => {
                startTouchLongPress({ kind: 'list', id: l.id }, e, l.inbox ? null : l)
                drag.start(l, e)
              }}
              key={l.id}
            >
              <button className="nav-item" data-drag-surface={l.inbox ? undefined : ''}
                onClick={e => { if (onHome) homeOrigin.current = e.currentTarget; pick(l.id) }}>
                {(() => {
                  const Icon = getListIcon(l.icon, l.inbox)
                  return <Icon />
                })()}
                <span>{l.inbox ? t('收件箱') : l.title}</span>
                {listCount > 0 && <small className="list-count" aria-hidden="true">{listCount}</small>}
                <ChevronRight className="nav-chevron mobile-only" aria-hidden="true" />
              </button>
            </div>
            )
          })}
        </div>
        <div className="nav-group">
          <header>
            <h2>智能列表</h2>
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" aria-label="新建智能列表" onClick={() => setSmartEditor('new')}><Plus /></button>
              </TooltipTrigger>
              <TooltipContent>新建智能列表</TooltipContent>
            </Tooltip>
          </header>
          {preferences.smartLists?.map(item => (
            <div key={item.id} className={'list-nav ' + (!isMobileViewport && view === item.id ? 'active' : '')}
              {...objectMenuHandlers({ kind: 'smart', id: item.id })}>
              <button type="button" className="nav-item"
                onClick={e => { if (onHome) homeOrigin.current = e.currentTarget; pick(item.id) }}>
                <ListFilter /><span>{item.title}</span>
                {isMobileViewport && <small className="list-count" aria-hidden="true">{tasks.filter(t => matches(t, item.id, true)).length}</small>}
                <ChevronRight className="nav-chevron mobile-only" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
        </ScrollArea>
        <div className="side-bottom">
          <div className="profile">
            <UserAvatar user={user} className="avatar" />
            <span className="profile-name">
              {user.displayName || user.username}
            </span>
          </div>
          <div className="side-footer-actions">
            {syncControl}
            <SidebarAccountSwitcher
              current={user}
              accounts={accounts}
              onSwitch={onSwitchAccount}
              onLoginOther={onLoginOther}
              dismissOn={Boolean(settingsTab)}
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="icon" variant="ghost" aria-label="打开设置" onClick={() => openSettings('通用')}>
                  <SettingsIcon />
                </Button>
              </TooltipTrigger>
              <TooltipContent>设置</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </nav>
      </div>
      {!isMobileViewport && sidebarOpen && <PaneResizeHandle side="left" workspace={workspaceRef} width={leftWidth}
        min={LEFT_PANE_MIN} max={leftLimit} controls="workspace-navigation" onResize={width => resizePane('left', width)} />}
      </div>
      <main
        className="main"
        data-filters={showFilters || undefined}
        inert={mainInert || undefined}
      >
        <header className="view-toolbar">
          <div className="heading">
            <div className="view-heading-start">
            <Button className="mobile-only" size="icon" variant="ghost" aria-label="返回主屏"
              onClick={() => navigation.back()}><ArrowLeft /></Button>
            {!sidebarOpen && (
              <Button className="desktop-only" size="icon" variant="ghost" aria-label="展开侧栏" aria-controls="workspace-navigation"
                onClick={() => { setFocusMode(false); setDisplay('sidebar', 'open') }}><PanelLeftOpen /></Button>
            )}
            <div className="heading-copy"
              {...(selected ? {
                tabIndex: 0, 'aria-haspopup': 'menu', 'aria-expanded': menuList?.id === selected.id,
                ...objectMenuHandlers({ kind: 'list', id: selected.id }),
              } as const : {})}>
              <h1 ref={viewHeadingRef} tabIndex={-1} title={name}>{name}</h1>
              {view === 'today' && <span className="date-line">
                {Temporal.PlainDate.from(now).toLocaleString(locale, { month: 'long', day: 'numeric', weekday: 'short' })}
              </span>}
              {visible.length > 0 && (
                <span className="view-count-pill desktop-only" aria-hidden="true">
                  {t(`${visible.length} 项`)}
                </span>
              )}
            </div>
            </div>
            <div className="view-heading-search">
            <div className="search view-search" role="search">
              <Search aria-hidden="true" />
              <TextInput ref={searchRef} type="search" aria-label={t('搜索事项')} placeholder={t('搜索当前视图…')}
                value={query} onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault()
                    e.stopPropagation()
                    setQuery('')
                  }
                }} />
            </div>
            <Button
              variant="secondary"
              size="icon"
              aria-label={t('筛选')}
              className={'view-filter-btn' + (showFilters || tag || query.trim() ? ' is-filter-active' : '')}
              aria-expanded={showFilters}
              onClick={() => setShowFilters(!showFilters)}
            >
              <ListFilter />
            </Button>
            </div>
            <div className="view-heading-actions">
            {selected && (
              <Button variant="secondary" size="small" className="toolbar-add-btn"
                aria-label={t('新建分区')} title={t('新建分区')} onClick={() => setManage({ kind: 'section' })}>
                <ListPlus /><span className="desktop-only">{t('新建分区')}</span>
              </Button>
            )}
            {view !== 'done' && (
              <Button
                variant="default"
                size="small"
                className="toolbar-add-btn"
                aria-label={t('添加事项')}
                disabled={!inbox}
                onClick={openDefaultDraft}
              >
                <Plus />
                <span className="desktop-only">{t('新建事项')}</span>
              </Button>
            )}
            {!detailActive && lastViewedTask?.kind === 'task' && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button className="desktop-only" variant="ghost" size="icon" aria-label={t('展开事项详情')}
                    onClick={() => open(lastViewedTask)}><PanelRightOpen /></Button>
                </TooltipTrigger>
                <TooltipContent>{t('展开事项详情')}</TooltipContent>
              </Tooltip>
            )}
            </div>
          </div>
        </header>
        <ScrollArea
          label="事项列表"
          className="scroll-area-fill canvas-scroll-area"
          viewportProps={{
            className: 'canvas-surface',
            'data-drag-scroll': true,
            ref: mainRef,
          }}
        >
        <div className={emptyState ? 'canvas is-empty' : 'canvas'} ref={canvasRef}
          data-selection-mode={marked.size > 0 ? '' : undefined}
          onPointerDown={e => {
            const target = e.target instanceof Element ? e.target : null
            if (!selected || !target || target.closest('[data-task-row], header, button, input, textarea')) return
            if (target === e.currentTarget || target.closest('[data-blank-add], .task-section, .empty'))
              startTouchLongPress({ kind: 'list', id: selected.id }, e)
          }}
          onContextMenu={e => {
            const target = e.target instanceof Element ? e.target : null
            if (!selected || !target || target.closest('[data-task-row], header, button, input, textarea')) return
            if (target === e.currentTarget || target.closest('[data-blank-add], .task-section, .empty'))
              objectMenuHandlers({ kind: 'list', id: selected.id }).onContextMenu(e)
          }}>
          <Collapsible open={showFilters}>
            <div className="filters">
              <Tag />
              <Select
                value={tag || ALL_TAGS}
                onValueChange={(v) => setTag(v === ALL_TAGS ? '' : v)}
              >
                <SelectTrigger aria-label={t('筛选标签')} className="w-40 h-8">
                  <SelectValue placeholder={t('全部标签')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={ALL_TAGS}>{t('全部标签')}</SelectItem>
                    {allTags.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          </Collapsible>
          {feedback && (
            <div className="notice" role="alert">
              {feedback}
              <button aria-label="关闭提示" onClick={() => setFeedback('')}>
                <X />
              </button>
            </div>
          )}
          {(offline || error) && (() => {
            const bannerText = error || '暂时无法同步，将保留本机更改。'
            const isWarning = offline || bannerText === '暂时无法同步，将保留本机更改。'
            return (
              <div
                className={'sync-banner ' + (isWarning ? 'is-warning' : 'is-error')}
                role="alert"
              >
                <span className="sync-banner-main">
                  {isWarning
                    ? <CloudOff className="sync-banner-icon" aria-hidden="true" />
                    : <AlertCircle className="sync-banner-icon" aria-hidden="true" />}
                  <span>{t(bannerText)}</span>
                </span>
                <button
                  type="button"
                  className="sync-banner-retry"
                  disabled={syncing}
                  onClick={() => void retryBannerSync()}
                >
                  {syncing ? t('正在同步…') : t('重试')}
                </button>
              </div>
            )
          })()}
          {conflict && (
            <div className="conflict" role="alert">
              <strong>同步冲突</strong>
              <p>{data.conflict}</p>
              <details>
                <summary>查看两个版本</summary>
                {conflict.delta.map(d => {
                  const local = d.after, remote = data.confirmed[d.id]
                  const labels: Record<string, string> = {
                    title: '标题', notes: '备注', due: '截止日期', time: '时间', zone: '时区', remindAt: '提醒',
                    location: '地点', tags: '标签', repeat: '重复', done: '完成状态', parentId: '父事项',
                    listId: '列表', sectionId: '分区', order: '排序',
                  }
                  const a = (local ?? {}) as Fields, b = (remote ?? {}) as Fields
                  function value(field: string, source: Fields) {
                    const item = source[field]
                    if (Array.isArray(item)) return item.join('、') || '空'
                    if (field === 'done') return item ? '已完成' : '未完成'
                    if (typeof item === 'string' && ['listId','parentId','sectionId'].includes(field))
                      return w[item]?.title ?? '已移除'
                    return item == null || item === '' ? '空' : String(item)
                  }
                  return <div className="conflict-item" key={d.id}>
                    <strong>{local?.title ?? remote?.title ?? d.before?.title}</strong>
                    {!local || !remote ? <p>{local ? '服务器已删除' : '本机已删除'}</p> :
                      <dl>{Object.entries(labels).filter(([field]) => !equal(a[field], b[field])).map(([field, label]) =>
                        <Fragment key={field}><dt>{label}</dt><dd>本机 · {value(field, a)}</dd><dd>服务器 · {value(field, b)}</dd></Fragment>
                      )}</dl>}
                  </div>
                })}
              </details>
              {[true, false].map((v) => (
                <Button
                  key={String(v)}
                  size="small"
                  variant="outline"
                  onClick={async () => {
                    try {
                      await resolveConflict(user.id, v)
                      await sync(user.id)
                    } catch (e) {
                      setFeedback(message(e))
                    }
                  }}
                >
                  {v ? '保留本机修改' : '采用服务器版本'}
                </Button>
              ))}
            </div>
          )}
          <div
            className="view-transition-stage view-transition"
            key={view + '|' + tag + '|' + (query.trim() ? 'q' : '')}
          >
          {flat ? (
            <>
              {smartGroups[view] ? smartGroups[view].map(group => {
                const rows = visible.filter(t => smartGroup(view, t, stats.get(t.id)!.complete,
                  data?.completionTimes?.[t.id], currentRetained.has(t.id), localZone, now) === group)
                const s = sectionStats(rows)
                return rows.length > 0 && foldableGroup(group, group, rows.map(t => renderTask(t)), s.total, s.done)
              }) : visible.map(t => renderTask(t))}
              {draft && renderDraftRow()}
            </>
          ) : view === 'all' ? (
            <>{lists.map(list => {
              const listTasks = visible.filter(t => t.listId === list.id && !t.parentId)
              if (!listTasks.length && draft?.listId !== list.id) return null
              const ls = sectionStats(listTasks)
              return foldableGroup(list.id, list.title, <>
                {renderSiblings(listTasks.filter(t => !t.sectionId))}
                {rootDraftHere(list.id, null) && renderDraftRow()}
                {all.filter((section): section is Section => section.kind === 'section' && section.listId === list.id)
                  .map(section => {
                    const rows = listTasks.filter(t => t.sectionId === section.id)
                    const hasDraft = rootDraftHere(list.id, section.id)
                    const ss = sectionStats(rows)
                    return (rows.length > 0 || hasDraft) && foldableGroup(section.id, section.title, <>
                      {renderSiblings(rows)}
                      {hasDraft && renderDraftRow()}
                    </>, ss.total, ss.done)
                  })}
              </>, ls.total, ls.done)
            })}</>
          ) : (
            (visible.some(t => !t.parentId && t.sectionId === null) || (!!selected && rootDraftHere(selected.id, null))
              ? [null, ...sections]
              : sections
            ).map((section) => {
              const secId = section?.id ?? null
              const groupId = secId ?? 'root'
              const closed = groupClosed(groupId)
              const roots = visible.filter(
                (t) => !t.parentId && t.sectionId === secId,
              )
              const hasDraftHere = !!selected && rootDraftHere(selected.id, secId)
              if (!section && !roots.length && !hasDraftHere) return null
              const { total: rootCount, done: doneCount } = sectionStats(roots)
              const isEmptySection = rootCount === 0 && !hasDraftHere
              return (
                <section
                  className={'task-section' + (closed ? ' is-collapsed' : '')}
                  data-task-group={secId ?? ''}
                  data-drop-inside={insideTarget && insideTarget === (section?.id ?? selected?.id) ? '' : undefined}
                  key={section?.id ?? 'unsectioned'}
                >
                  {(section || rootCount > 0 || hasDraftHere) && (
                    <header data-drop-task={section?.id ?? selected?.id}
                      data-sort-section={section?.id}
                      data-drag-origin={section && dragPreview?.source.id === section.id ? '' : undefined}
                      {...(section ? objectMenuHandlers({ kind: 'section', id: section.id }) : {})}
                      onPointerDown={section ? e => {
                        startTouchLongPress({ kind: 'section', id: section.id }, e, section)
                        drag.start(section, e)
                      } : undefined}>
                      <h2>
                        <button type="button" className="group-toggle" data-drag-surface={section ? '' : undefined}
                          aria-expanded={!closed}
                          onClick={() => setGroupClosed(groupId, !closed)}>
                          <span className="group-toggle-main">
                            <span className="group-title">{section?.title ?? '事项'}</span>
                            <small className="section-count" aria-hidden="true">{rootCount}</small>
                          </span>
                          <span className="group-toggle-end" aria-hidden="true">
                            {closed && rootCount > 0 && (
                              <span className="section-collapsed-summary">
                                {t('{done}/{total} 已完成', { done: doneCount, total: rootCount })}
                              </span>
                            )}
                            <span className="group-fold-box">
                              <ChevronRight className={closed ? '' : 'turned'} />
                            </span>
                          </span>
                        </button>
                      </h2>
                    </header>
                  )}
                  <Collapsible open={!closed}>
                    {(section || rootCount > 0 || hasDraftHere) && (
                      <div className="section-rule" aria-hidden="true" />
                    )}
                    {renderSiblings(roots)}
                    {hasDraftHere && renderDraftRow(0)}
                    {section && view !== 'done' && (
                      <div
                        className={'section-blank-add' + (isEmptySection ? ' is-empty' : '')}
                        data-blank-add={section.id}
                        onMouseDown={(e) => {
                          if (draft && e.target === e.currentTarget) e.preventDefault()
                        }}
                        onClick={e => addFromBlank(e, section.id)}
                      >
                        {isEmptySection && (
                          <span className="section-empty-prompt" aria-hidden="true">
                            <span className="section-empty-plus"><Plus /></span>
                            <span>{t('添加事项到 {name}', { name: section.title })}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </Collapsible>
                </section>
              )
            })
          )}
          {view === 'done' ? (emptyState && <div className="canvas-empty-slot">{emptyState}</div>) : (
            <div
              className={'canvas-blank-zone' + (emptyState ? ' canvas-empty-slot' : '')}
              data-blank-add="root"
              data-task-end-gap
              onMouseDown={(e) => {
                if (draft && e.target === e.currentTarget) e.preventDefault()
              }}
              onClick={e => addFromBlank(e, flat ? null : sections.at(-1)?.id ?? null)}
            >
              {emptyState ?? (!draft && (
                <span className="blank-hint" aria-hidden="true">
                  {t('在空白处添加事项')}
                </span>
              ))}
            </div>
          )}
          </div>
        </div>
        </ScrollArea>
        {multiSelect && (
          <div className="batch-actions-dock" role="toolbar" aria-label="批量操作">
            <span className="batch-count">已选 {markedVisibleTasks.length} 项</span>
            <button type="button" className="batch-text-btn" onClick={toggleSelectAllVisible}>
              {allVisibleMarked ? '全不选' : '全选'}
            </button>
            <span className="batch-divider" aria-hidden="true" />
            <div className="batch-btn-group">
              <button type="button" className="batch-pill-btn" onClick={() => void toggleBatchComplete()}>
                {allMarkedComplete ? <RotateCcw /> : <Check />}
                <span>{allMarkedComplete ? '重开' : '完成'}</span>
              </button>
              <button type="button" className="batch-pill-btn" onClick={() => actionFor('date', markedVisibleTasks)}>
                <CalendarDays />
                <span>改期</span>
              </button>
              <button type="button" className="batch-pill-btn" onClick={() => actionFor('move', selectedTasks)}>
                <FolderInput />
                <span>移动</span>
              </button>
              <button type="button" className="batch-pill-btn" onClick={() => actionFor('tag', markedVisibleTasks)}>
                <Tag />
                <span>标签</span>
              </button>
            </div>
            <span className="batch-divider" aria-hidden="true" />
            <button type="button" className="batch-pill-btn is-danger" onClick={() => requestDelete(selectedTasks)}>
              <Trash2 />
              <span>删除</span>
            </button>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className="batch-close-btn"
                  aria-label="退出多选"
                  onClick={() => exitMultiSelect(true)}
                >
                  <X />
                </button>
              </TooltipTrigger>
              <TooltipContent>退出多选 (Esc)</TooltipContent>
            </Tooltip>
          </div>
        )}
      </main>
      {dragPreview && createPortal(
        <div className="drag-overlay" aria-hidden="true">
          {dropLine && <div className="drag-drop-line"
            style={{ left: dropLine.x, top: dropLine.y, width: dropLine.width }} />}
          <div className="drag-preview" style={{
            left: dragPreview.touch
              ? Math.max(8, Math.min(dragPreview.point.x - 60, window.innerWidth - 208))
              : Math.max(8, Math.min(dragPreview.point.x + 12, window.innerWidth - 208)),
            top: dragPreview.touch
              ? Math.max(8, dragPreview.point.y - 48)
              : Math.max(8, Math.min(dragPreview.point.y + 12, window.innerHeight - 48)),
          }}>
            {dragPreview.source.kind === 'task' && marked.has(dragPreview.source.id) && selectedTasks.length > 1
              ? `${dragPreview.source.title} 等 ${selectedTasks.length} 项`
              : dragPreview.source.title}
          </div>
        </div>, document.body,
      )}
      {palette && <Modal title="命令面板" close={() => setPalette(false)} initialFocusRef={paletteSearchRef}>
        <Command label="搜索命令"><CommandInput ref={paletteSearchRef} placeholder="搜索事项、列表或命令…" />
          <CommandList><CommandEmpty>没有匹配的结果</CommandEmpty>
            <CommandGroup heading="操作">
              {([
                ['快速添加', Plus, () => {
                  if (onHome) quickAddFromHome()
                  else if (view === 'done') pick('inbox', () => openInlineDraft(null, null, inbox?.id))
                  else openDefaultDraft()
                }],
                ...(!onHome ? [['搜索当前视图', Search, focusSearch] as const] : []),
                ['快捷键', Keyboard, () => setHelp(true)],
                [focusMode ? '退出专注模式' : '专注模式', focusMode ? EyeOff : Eye, () => setFocusMode(value => !value)],
                ['设置', SettingsIcon, () => openSettings('通用')],
              ] as const).map(([label, Icon, action]) => (
                <CommandItem key={label} onSelect={() => { setPalette(false); action() }}>
                  <span className="command-item-main"><Icon size={15} /><span>{label}</span></span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="列表">
              {[
                ...smart.map(v => ({
                  id: v.id,
                  title: v.name,
                  Icon: v.id === 'today' ? CalendarDays : v.id === 'scheduled' ? CalendarRange : v.id === 'all' ? Layers2 : CheckCheck,
                })),
                ...lists.map(l => ({
                  id: l.id,
                  title: l.title,
                  Icon: getListIcon(l.icon, l.inbox),
                })),
                ...(preferences.smartLists ?? []).map(s => ({
                  id: s.id,
                  title: s.title,
                  Icon: ListFilter,
                })),
              ].map(({ id, title, Icon }) => (
                <CommandItem key={id} value={'list:' + id} keywords={[title]}
                  onSelect={() => { setPalette(false); pick(id) }}>
                  <span className="command-item-main"><Icon size={15} /><span>{title}</span></span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="事项">
              {tasks.map(t => {
                const done = progress(w, t).complete
                return (
                  <CommandItem key={t.id} value={'task:' + t.id}
                    className="justify-between"
                    keywords={[t.title, w[t.listId]?.title ?? '', ...t.tags]}
                    onSelect={() => { setPalette(false); showTask(t) }}>
                    <span className="command-item-main">
                      {done ? <CircleCheck size={15} /> : <Circle size={15} />}
                      <span>{t.title}</span>
                    </span>
                    <small>{w[t.listId]?.title}</small>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </Modal>}
      {help && <Modal title="快捷键" className="shortcuts-modal" close={() => setHelp(false)}>
        <ScrollArea label="快捷键列表" viewportProps={{ className: 'shortcut-groups' }}>
          {SHORTCUT_GROUPS.map(group => (
            <section className="shortcut-group" key={group.title}>
              <h3 className="shortcut-group-title">{group.title}</h3>
              <dl className="shortcut-list">
                {group.items.map(item => (
                  <div className="shortcut-row" key={item.label}>
                    <dd>{item.label}</dd>
                    <dt>
                      <span className="shortcut-keys">
                        {item.keys.map((token, idx) =>
                          typeof token === 'string'
                            ? <kbd key={idx}>{token}</kbd>
                            : <span className="shortcut-sep" key={idx} aria-hidden="true">{token.sep}</span>,
                        )}
                      </span>
                    </dt>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </ScrollArea>
      </Modal>}
      {taskAction && <TaskActionDialog action={taskAction} today={now} workspace={w}
        trashRetention={preferences.trashRetention ?? '30d'}
        close={() => setTaskAction(null)} apply={applyTaskAction} />}
      {objectMenu && menuTitle && (
        <WorkspaceActionMenu anchor={objectMenu.anchor} title={menuTitle} close={closeObjectMenu}>
          {menuList && <ListMenuItems
            sort={listSorts[menuList.id] ?? 'manual'}
            icon={menuList.icon}
            canPaste={copiedTrees.length > 0}
            pasteCount={copiedTrees.length}
            onSort={sort => pick(menuList.id, () => setListSorts(previous => ({ ...previous, [menuList.id]: sort })))}
            onFold={closed => pick(menuList.id, () => {
              const branches = tasks.filter(task => task.listId === menuList.id && children(w, task.id).length > 0)
              changeCollapsed(branches.map(task => task.id), closed)
            })}
            onPaste={() => void pasteTasks({ listId: menuList.id, sectionId: null, parentId: null })}
            onTemplate={() => setTemplateListId(menuList.id)}
            onIcon={menuList.inbox ? undefined : nextIcon => {
              void dispatch({ action: 'edit', kind: 'list', id: menuList.id, values: { icon: nextIcon } })
            }}
            onRename={menuList.inbox ? undefined : () => setManage({ kind: 'list', row: menuList, intent: 'rename' })}
            onDelete={menuList.inbox ? undefined : () => setManage({ kind: 'list', row: menuList, intent: 'delete' })}
          />}
          {menuTask && (multiSelect && marked.has(menuTask.id) ? (
            <BatchTaskMenuItems
              count={markedVisibleTasks.length}
              allComplete={allMarkedComplete}
              allPinned={allMarkedPinned}
              allSelected={allVisibleMarked}
              canPaste={copiedTrees.length > 0}
              pasteCount={copiedTrees.length}
              onToggleComplete={() => void toggleBatchComplete()}
              onDate={() => actionFor('date', markedVisibleTasks)}
              onMove={() => actionFor('move', selectedTasks)}
              onTag={() => actionFor('tag', markedVisibleTasks)}
              onCopy={() => copyTasks(selectedTasks)}
              onPaste={view !== 'done' ? () => void pasteTasks({
                listId: menuTask.listId,
                sectionId: menuTask.sectionId,
                parentId: menuTask.parentId,
                afterId: menuTask.id,
              }) : undefined}
              onDuplicate={view !== 'done' ? () => void duplicateTasks(selectedTasks) : undefined}
              onTogglePin={toggleBatchPin}
              onToggleSelectAll={toggleSelectAllVisible}
              onExit={() => exitMultiSelect(true)}
              onDelete={() => requestDelete(selectedTasks)}
            />
          ) : (
            <TaskMenuItems
              selected={marked.has(menuTask.id)} pinned={pinned.has(menuTask.id)}
              canPaste={copiedTrees.length > 0}
              pasteCount={copiedTrees.length}
              onOpen={() => focusTask(menuTask)}
              onAdd={view !== 'done' ? () => {
                const add = () => openInlineDraft(menuTask.sectionId, menuTask.id, menuTask.listId)
                if (!flat) add()
                else pick(menuTask.listId, () => {
                  setQuery('')
                  setTag('')
                  add()
                })
              } : undefined}
              onDate={() => actionFor('date', [menuTask])}
              onMove={() => actionFor('move', [menuTask])}
              onCopy={() => copyTasks([menuTask])}
              onPaste={view !== 'done' ? () => void pasteTasks({
                listId: menuTask.listId,
                sectionId: menuTask.sectionId,
                parentId: menuTask.parentId,
                afterId: menuTask.id,
              }) : undefined}
              onDuplicate={view !== 'done' ? () => void duplicateTasks([menuTask]) : undefined}
              onSelect={() => selectTask(menuTask.id, { fromBox: true })}
              onPin={() => updatePreferences({ pinned: [menuTask.id, !pinned.has(menuTask.id)] })}
              onSaveTemplate={() => saveTemplate(menuTask)}
              onSkip={menuTask.repeat && !stats.get(menuTask.id)?.complete ? async () => {
                if (await dispatch({ action: 'skip', id: menuTask.id })) showUndoToast('已跳过本次', '撤销跳过')
              } : undefined}
              onCatchUp={menuTask.repeat && menuTask.due && !stats.get(menuTask.id)?.complete && isOverdue(menuTask, localZone, now) ? async () => {
                const nextDue = catchUpDue(menuTask, now)
                if (nextDue && nextDue !== menuTask.due && await dispatch({ action: 'edit', id: menuTask.id, values: reschedule(menuTask, nextDue) }))
                  showUndoToast('已追平至 ' + nextDue, '撤销追平')
              } : undefined}
              onDelete={() => requestDelete([menuTask])}
              confirmDelete={children(w, menuTask.id).length > 0}
            />
          ))}
          {menuSection && <SectionMenuItems
            canPaste={copiedTrees.length > 0}
            pasteCount={copiedTrees.length}
            onPaste={() => void pasteTasks({ listId: menuSection.listId, sectionId: menuSection.id, parentId: null })}
            onRename={() => setManage({ kind: 'section', row: menuSection, intent: 'rename' })}
            onDelete={() => setManage({ kind: 'section', row: menuSection, intent: 'delete' })}
          />}
          {menuSmart && <SmartListMenuItems onEdit={() => setSmartEditor(menuSmart)} onRemove={() => setRemovingSmart(menuSmart)} />}
        </WorkspaceActionMenu>
      )}
      {smartEditor && <SmartListDialog value={smartEditor === 'new' ? undefined : smartEditor}
        workspace={w} close={() => setSmartEditor(null)} save={record => {
          updatePreferences({ smartList: record })
          setSmartEditor(null)
          pick(record.id)
        }} />}
      {removingSmart && (
        <DangerConfirmModal
          title={`移除智能列表「${removingSmart.title}」？`}
          description="移除后不会删除任何事项，原列表数据保持不变。"
          confirmLabel="确认移除"
          close={() => setRemovingSmart(null)}
          onConfirm={() => {
            updatePreferences({ smartList: { id: removingSmart.id, remove: true } })
            if (view === removingSmart.id) leaveRemovedList()
            setRemovingSmart(null)
          }}
        />
      )}
      {templateList && <Modal title="从模板新建" close={() => setTemplateListId(null)}>
        <p>创建到「{templateList.title}」</p>
        {!(preferences.templates?.length) && <p>在事项菜单中选择「保存为模板」。</p>}
        {preferences.templates?.map(template => <div className="settings-row" key={template.id}>
          <span>{template.title}（{template.items.length}）</span>
          <Button size="small" variant="outline" onClick={() => void applyTemplate(template)}>使用模板</Button>
          <Button size="small" variant="ghost" onClick={() => updatePreferences({ template: { id: template.id, remove: true } })}>移除</Button>
        </div>)}
      </Modal>}
      <div className="details-column">
      <div className="details-clip">
      {swipeBack.activeMode === 'subdetail' && navigation.previousPage?.kind === 'detail' && (
        <div className="details-underlay" inert aria-hidden="true">
          <Details
            w={w}
            target={navigation.previousPage.target}
            dispatch={dispatch}
            notice=""
            offline={offline}
            close={() => {}}
            open={() => {}}
          />
        </div>
      )}
      {detailActive && detail && (
        <Details
          accountId={user.id}
          w={w}
          target={detail}
          dispatch={dispatch}
          notice={feedback}
          offline={offline}
          closing={detailClosing || mobileSettingsPage}
          close={navigation.page.kind === 'detail' ? () => navigation.back('list') : closeDetail}
          back={isMobileViewport ? () => navigation.back() : undefined}
          open={(next) => openTarget(next)}
          onToggleTask={(t, completed) => void handleToggleTask(t, completed)}
          onBeforeReorder={captureForFlip}
          guardRef={detailsGuard}
          onAddSubtasks={(task, lines) => {
            reveal([...ancestors(w, task).map(t => t.id), task.id])
            return dispatchBatch(lines.map(line => createCommand(line, task.listId, task.sectionId, task.id)))
          }}
          onSaveTemplate={saveTemplate}
          onRemove={t => requestDelete([t])}
        />
      )}
      </div>
      {!isMobileViewport && detailOpen && <PaneResizeHandle side="right" workspace={workspaceRef} width={rightWidth}
        min={RIGHT_PANE_MIN} max={rightDragLimit} controls="workspace-details" onResize={width => resizePane('right', width)} />}
      </div>
      {isMobileViewport ? (
        <div className="settings-column" inert={!settingsOpen || undefined}>
          {settingsTab && (
            <Suspense fallback={null}>
              <LazySettings
                user={user}
                onProfileChange={onProfileChange}
                initialTab={settingsTab}
                close={closeSettings}
                leave={leave}
                preferences={preferences}
                updatePreferences={updatePreferences}
                display={displayPrefs}
                setDisplay={setDisplay}
                pageMode
              />
            </Suspense>
          )}
        </div>
      ) : settingsTab && (
        <Suspense fallback={null}>
          <LazySettings
            user={user}
            onProfileChange={onProfileChange}
            initialTab={settingsTab}
            close={closeSettingsImmediate}
            leave={leave}
            preferences={preferences}
            updatePreferences={updatePreferences}
            display={displayPrefs}
            setDisplay={setDisplay}
          />
        </Suspense>
      )}
      {manage && (
        <CollectionDialog
          value={manage}
          workspace={w}
          trashRetention={preferences.trashRetention ?? '30d'}
          close={() => setManage(null)}
          save={dispatch}
          listId={selected?.id || inbox?.id || ''}
          pick={pick}
          leaveRemovedList={leaveRemovedList}
          shift={shift}
        />
      )}
    </div>
  )
}
function CollectionDialog({
  value,
  workspace,
  trashRetention,
  close,
  save,
  listId,
  pick,
  leaveRemovedList,
  shift,
}: {
  value: Collection
  workspace: Workspace
  trashRetention: TrashRetention
  close: () => void
  save: (c: Input) => Promise<boolean>
  listId: string
  pick: (v: string) => void
  leaveRemovedList: () => void
  shift: (r: Entity, d: number) => Promise<void>
}) {
  const { row, kind, intent } = value,
    [title, set] = useState(row?.title ?? ''),
    [icon, setIcon] = useState<ListIcon>(row?.kind === 'list' && row.icon ? row.icon : 'folder-closed'),
    [remove, setRemove] = useState(intent === 'delete'),
    [error, setError] = useState('')
  const noun = kind === 'list' ? '列表' : '分区'
  const showIconPicker = kind === 'list' && intent !== 'rename' && !(row?.kind === 'list' && row.inbox)
  const SelectedListIcon = getListIcon(icon)
  if (remove && row) {
    const retentionNote =
      trashRetention === 'off'
        ? '当前已关闭回收站，删除后无法恢复。'
        : trashRetention === 'forever'
          ? '删除记录将永久保留在回收站，随时可以恢复。'
          : `删除记录将在回收站保留 ${trashRetention === '7d' ? 7 : trashRetention === '365d' ? 365 : 30} 天，期间可以恢复。`
    return (
      <DangerConfirmModal
        title={`删除${noun}「${row.title}」？`}
        description={`将删除「${row.title}」及其中的全部事项。${retentionNote}`}
        banner={
          trashRetention === 'off'
            ? `${noun}与其中全部事项将被永久删除`
            : `${noun}与其中全部事项将一并移入回收站`
        }
        error={error || null}
        confirmLabel="确认删除"
        close={intent === 'delete' ? close : () => setRemove(false)}
        onConfirm={async () => {
          if (await save({ action: 'remove', id: row.id, kind })) {
            if (kind === 'list' && row.id === listId) leaveRemovedList()
            close()
          } else setError('删除失败，请重试。')
        }}
      />
    )
  }
  return (
    <Modal
      title={(intent === 'delete' ? '删除' : intent === 'rename' ? '重命名' : row ? '管理' : '新建') + noun}
      className="collection-modal"
      close={close}
    >
      {intent !== 'delete' && <form
        className="collection-form"
        onSubmit={async (e) => {
          e.preventDefault()
          const id = row?.id ?? crypto.randomUUID()
          if (
            await save({
              action: row ? 'edit' : 'create',
              kind,
              id,
              values: {
                title,
                ...(showIconPicker ? { icon } : {}),
                ...(kind === 'section' && !row ? { listId } : {}),
              },
            })
          ) {
            if (kind === 'list' && !row) pick(id)
            close()
          } else setError('未能保存，请检查名称或列表。')
        }}
      >
        <div className="collection-title-row">
          {showIconPicker && (
            <span className="collection-icon-preview" aria-hidden="true">
              <SelectedListIcon size={18} />
            </span>
          )}
          <input
            autoFocus
            required
            aria-label={noun + '名称'}
            placeholder={kind === 'list' ? '输入列表名称…' : '输入分区名称…'}
            value={title}
            onChange={(e) => set(e.target.value)}
          />
        </div>
        {showIconPicker && (
          <div className="list-icon-picker" role="radiogroup" aria-label="选择列表图标">
            {LIST_ICON_OPTIONS.map(({ id: iconId, label, Icon }) => (
              <button
                key={iconId}
                type="button"
                role="radio"
                aria-checked={icon === iconId}
                aria-label={label}
                title={label}
                className={'list-icon-cell' + (icon === iconId ? ' active' : '')}
                onClick={() => setIcon(iconId)}
              >
                <Icon size={16} />
              </button>
            ))}
          </div>
        )}
        <div className="collection-actions">
          <Button type="button" size="small" variant="secondary" onClick={close}>
            取消
          </Button>
          <Button type="submit" size="small" disabled={!title.trim()}>
            {row ? '保存' : '创建'}
          </Button>
        </div>
      </form>}
      {!intent && row && !(row.kind === 'list' && row.inbox) && (
        <div className="settings-actions">
          <Button size="small" variant="ghost" onClick={() => shift(row, -1)}>
            <ArrowUp />
            上移
          </Button>
          <Button size="small" variant="ghost" onClick={() => shift(row, 1)}>
            <ArrowDown />
            下移
          </Button>
          <Button size="small" variant="danger" onClick={() => setRemove(true)}>
            删除{noun}
          </Button>
        </div>
      )}
      {error && <p role="alert" className="collection-error">{error}</p>}
    </Modal>
  )
}
