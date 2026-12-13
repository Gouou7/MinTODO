import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type {
  ClipboardEvent,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import { Temporal } from '@js-temporal/polyfill'
import { toast } from 'sonner'
import {
  ArrowDown,
  ArrowUp,
  Bell,
  CalendarDays,
  CalendarRange,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  Cloud,
  CloudOff,
  CornerDownLeft,
  FileText,
  FolderClosed,
  GripVertical,
  Hash,
  Inbox,
  Layers2,
  ListFilter,
  ListPlus,
  MapPin,
  Pin,
  Menu,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Repeat,
  Search,
  Settings2,
  SlidersHorizontal,
  Tag,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import {
  ancestors,
  equal,
  calendarDue,
  dueLabel,
  children,
  entries,
  isOverdue,
  nextOrder,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from './components/ui/tooltip'
import { DatePicker } from './components/Pickers'
import { parseTaskInput, reschedule, textLines } from './lib/taskInput'
import { SmartListDialog, TaskActionDialog, TrashDialog, type TaskAction } from './components/TaskActions'
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from './components/ui/command'
import type { SmartList, TaskTemplate } from '../shared/preferences'
import Details, { type Target } from './Details'
import { Settings } from './Settings'
import {
  capturePositions,
  MOTION,
  motionDuration,
  playFlip,
} from './lib/motion'

const EMPTY_WORKSPACE: Workspace = {}
const ALL_TAGS = '__all_tags__'
const NO_SECTION = '__no_section__'

const smart = [
  { id: 'today', name: '今天', Icon: CalendarDays },
  { id: 'scheduled', name: '计划', Icon: CalendarRange },
  { id: 'all', name: '全部', Icon: Layers2 },
  { id: 'done', name: '已完成', Icon: CircleCheck },
]
type Collection = { kind: 'list' | 'section'; row?: TaskList | Section }
type DraftState = {
  sectionId: string | null
  parentId: string | null
  title: string
  listId?: string
  afterId?: string
}
type DragState = {
  id: string
  parentId: string | null
  sectionId: string | null
  listId: string
  startY: number
  dy: number
  overId: string | null
  position: 'before' | 'after' | 'inside' | null
}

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
  onAuth,
  leave,
}: {
  user: User
  onAuth: () => void
  leave: (logout: boolean) => Promise<void>
}) {
  const { data, error, offline } = useWorkspace(user.id, onAuth)
  const preferences = effectivePreferences(data)
  const [displayPrefs, setDisplayPrefs] = useState(() => ({
    density: readLocalPreference('density', 'standard'),
    motion: readLocalPreference('motion', 'system'),
    sidebar: readLocalPreference('sidebar', 'open'),
  }))
  const [rowMenu, setRowMenu] = useState<string | null>(null)
  const [palette, setPalette] = useState(false)
  const [help, setHelp] = useState(false)
  const [focusMode, setFocusMode] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [smartEditor, setSmartEditor] = useState<SmartList | 'new' | null>(null)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [taskAction, setTaskAction] = useState<TaskAction | null>(null)
  const [marked, setMarked] = useState<Set<string>>(new Set())
  const [rename, setRename] = useState<{ id: string; title: string } | null>(null)
  const [ignoredTokens, setIgnoredTokens] = useState<Set<string>>(new Set())
  const [mobileAdd, setMobileAdd] = useState(false)
  const [sortBy, setSortBy] = useState<'manual' | 'due' | 'title'>('manual')
  const [searchOpen, setSearchOpen] = useState(false)
  const [isMobileViewport, setIsMobileViewport] = useState(() => matchMedia('(max-width: 680px)').matches)
  useEffect(() => {
    const media = matchMedia('(max-width: 680px)')
    const update = () => setIsMobileViewport(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const [view, setView] = useState('inbox'),
    [mobileMenu, setMobileMenu] = useState(false),
    [detail, setDetail] = useState<Target | null>(null),
    [detailClosing, setDetailClosing] = useState(false),
    [settings, setSettings] = useState(false),
    [manage, setManage] = useState<Collection | null>(null)
  const [query, setQuery] = useState(''),
    [tag, setTag] = useState(''),
    [quick, setQuick] = useState(''),
    [quickMore, setQuickMore] = useState(false),
    [quickDue, setQuickDue] = useState(''),
    [quickLocation, setQuickLocation] = useState(''),
    [quickTags, setQuickTags] = useState(''),
    [quickSection, setQuickSection] = useState(''),
    [temporarilyExpanded, setTemporarilyExpanded] = useState<Set<string>>(new Set()),
    [closedGroups, setClosedGroups] = useState<Set<string>>(new Set()),
    [feedback, setFeedback] = useState(''),
    [showFilters, setShowFilters] = useState(false)
  const [retained, setRetained] = useState(() => new Map<string, Task>())
  const [enteringIds, setEnteringIds] = useState<Set<string>>(() => new Set())
  const [undoToastActive, setUndoToastActive] = useState(false)
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [keyboardInset, setKeyboardInset] = useState(0)

  const searchRef = useRef<HTMLInputElement>(null),
    quickRef = useRef<HTMLInputElement>(null),
    draftInputRef = useRef<HTMLInputElement>(null),
    mainRef = useRef<HTMLElement>(null),
    canvasRef = useRef<HTMLDivElement>(null),
    lastFocusedTaskRef = useRef<string | null>(null),
    detailStackRef = useRef<Target[]>([]),
    detailCloseTimerRef = useRef<number | null>(null),
    flipBeforeRef = useRef<Map<string, number> | null>(null),
    undoToastIdRef = useRef<string | number | null>(null),
    longPressTimerRef = useRef<number | null>(null),
    edgeTouchRef = useRef<{ x: number; y: number } | null>(null),
    submittingDraftRef = useRef(false),
    quickBusy = useRef(false),
    markedAnchor = useRef<string | null>(null),
    detailsGuard = useRef<((action: () => void) => void) | null>(null),
    touchRow = useRef<{ id: string; x: number; y: number } | null>(null),
    rowClick = useRef<number | null>(null),
    lastSwipe = useRef<string | null>(null),
    restoreScroll = useRef(new Map<string, number>())

  const observedView = useRef<{ id: string; workspace: typeof EMPTY_WORKSPACE } | null>(null)
  const startApplied = useRef(false)
  const w = data?.view ?? EMPTY_WORKSPACE,
    all = entries(w),
    lists = all.filter((v): v is TaskList => v.kind === 'list'),
    inbox = lists.find((v) => v.inbox)
  const currentSmart = preferences.smartLists?.find(item => item.id === view)
  const tasks = all.filter((v): v is Task => v.kind === 'task'),
    selected =
      lists.find((l) => l.id === view) ||
      (view === 'inbox' ? inbox : undefined),
    name = selected?.title ?? smart.find((v) => v.id === view)?.name ?? currentSmart?.title ?? (view === 'inbox' ? '收件箱' : '列表不可用')
  const sections = all.filter(
    (v): v is Section => v.kind === 'section' && v.listId === selected?.id,
  )
  const [now, setNow] = useState(() => today(localZone))
  useEffect(() => {
    const timer = setInterval(() => setNow(today(localZone)), 60000)
    return () => clearInterval(timer)
  }, [])

  // Visual viewport keyboard offset for mobile quick-add / inline draft comfort.
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const update = () => {
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
      setKeyboardInset(inset > 80 ? inset : 0)
    }
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [])

  // Cleanup all timers on unmount.
  useEffect(() => {
    return () => {
      if (detailCloseTimerRef.current !== null)
        window.clearTimeout(detailCloseTimerRef.current)
      if (longPressTimerRef.current !== null)
        window.clearTimeout(longPressTimerRef.current)
      if (rowClick.current !== null) window.clearTimeout(rowClick.current)
    }
  }, [])

  // Focus inline draft input whenever a draft is opened or relocated.
  useEffect(() => {
    if (!draft) return
    const raf = requestAnimationFrame(() => {
      draftInputRef.current?.focus()
      draftInputRef.current?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(raf)
  }, [draft?.sectionId, draft?.parentId])

  const filtering = !!query.trim() || !!tag
  const flat = (!selected && view !== 'all') || filtering
  const showCompleted = preferences.showCompleted
  const collapsed = new Set(preferences.collapsedTaskIds)
  const currentRetained = observedView.current?.id === view ? retained : new Map<string, Task>()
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
    const prior = observedView.current
    if (prior?.workspace === w && prior.id === view) return
    observedView.current = { id: view, workspace: w }
    if (prior?.id !== view) {
      setRetained(previous => previous.size ? new Map() : previous)
      return
    }
    const completed = newlyCompleted(prior.workspace, w).filter(t =>
      view === 'all' || t.listId === selected?.id || !!currentSmart ||
      ((view === 'today' || view === 'scheduled') && matchesDate(view, t, localZone, now)),
    )
    setRetained(previous => {
      const next = new Map(previous)
      for (const id of next.keys()) {
        const t = w[id]
        if (t?.kind !== 'task' || !progress(w, t).complete) next.delete(id)
      }
      for (const t of completed) next.set(t.id, t)
      return next.size === previous.size && [...next.keys()].every(id => previous.has(id)) ? previous : next
    })
  }, [w, view, selected?.id, now, currentSmart?.id])

  useEffect(() => {
    if (startApplied.current || !data?.initialized ||
        (!data.preferences && !error && navigator.onLine)) return
    startApplied.current = true
    if (new URLSearchParams(location.search).has('task')) return
    const last = readLocalPreference('lastView', 'inbox')
    const initial = preferences.startView === 'last' ? last : preferences.startView
    if (smart.some(item => item.id === initial) || preferences.smartLists?.some(item => item.id === initial) || w[initial]?.kind === 'list')
      setView(initial === inbox?.id ? 'inbox' : initial)
  }, [data, inbox?.id, preferences.startView, user.id, w, error])


  function readLocalPreference(key: string, fallback: string) {
    try { return localStorage.getItem('mintodo.' + user.id + '.' + key) ?? fallback }
    catch { return fallback }
  }
  function writeLocalPreference(key: string, value: string) {
    try { localStorage.setItem('mintodo.' + user.id + '.' + key, value) }
    catch { /* display preferences remain usable until reload */ }
  }
  function setDisplay(key: keyof typeof displayPrefs, value: string) {
    setDisplayPrefs(previous => ({ ...previous, [key]: value }))
    writeLocalPreference(key, value)
  }
  useEffect(() => {
    document.documentElement.dataset.motion = displayPrefs.motion
    return () => { delete document.documentElement.dataset.motion }
  }, [displayPrefs.motion])
  function focusQuick() {
    setMobileAdd(true)
    requestAnimationFrame(() => quickRef.current?.focus())
  }
  function focusSearch() {
    setSearchOpen(true)
    requestAnimationFrame(() => searchRef.current?.focus())
  }
  function updatePreferences(change: Parameters<typeof savePreference>[1]) {
    void savePreference(user.id, change).catch(e => setFeedback(message(e)))
  }
  function reveal(ids: string[]) {
    if (ids.length) setTemporarilyExpanded(previous => new Set([...previous, ...ids]))
  }
  function changeCollapsed(ids: string[], closed: boolean) {
    setTemporarilyExpanded(previous => new Set([...previous].filter(id => !ids.includes(id))))
    updatePreferences({ collapsed: ids.map(id => [id, closed]) })
  }
  function branchOpen(id: string) {
    return !collapsed.has(id) || temporarilyExpanded.has(id)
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
    setUndoToastActive(false)
  }, [])

  const closeDetailImmediate = useCallback(() => {
    if (detailCloseTimerRef.current !== null) {
      window.clearTimeout(detailCloseTimerRef.current)
      detailCloseTimerRef.current = null
    }
    const focusId = lastFocusedTaskRef.current ?? detail?.id ?? null
    setDetailClosing(false)
    setDetail(null)
    detailStackRef.current = []
    if (focusId) {
      requestAnimationFrame(() => {
        const btn = canvasRef.current?.querySelector<HTMLButtonElement>(
          `[data-task-row="${focusId}"] .task-label`,
        )
        btn?.focus()
      })
    }
  }, [detail?.id])

  const closeDetail = useCallback(() => {
    if (!detail || detailClosing) return
    setDetailClosing(true)
    const isMobile = window.innerWidth <= 680
    detailCloseTimerRef.current = window.setTimeout(
      () => closeDetailImmediate(),
      motionDuration(isMobile ? 220 : MOTION.exitPanel, 80),
    )
  }, [detail, detailClosing, closeDetailImmediate])

  function pick(v: string, after?: () => void) {
    const next = v === inbox?.id ? 'inbox' : v
    if (next !== view && detailsGuard.current) {
      detailsGuard.current(() => { switchView(next); after?.() })
    } else { switchView(next); after?.() }
  }
  function switchView(v: string) {
    startApplied.current = true
    if (v === inbox?.id) v = 'inbox'
    setMobileMenu(false)
    if (v === view) return
    if (mainRef.current) restoreScroll.current.set(view, mainRef.current.scrollTop)
    setView(v)
    if (motionDuration(150, 0) > 0) mainRef.current?.animate([{ opacity: .82 }, { opacity: 1 }], 150)
    if (rowClick.current !== null) { window.clearTimeout(rowClick.current); rowClick.current = null }
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = restoreScroll.current.get(v) ?? 0
    })
    setMarked(new Set())
    markedAnchor.current = null
    setRename(null)
    setSortBy('manual')
    setMobileAdd(false)
    writeLocalPreference('lastView', v)
    setTemporarilyExpanded(new Set())
    setClosedGroups(new Set())
    setDraft(null)
    closeDetailImmediate()
    setMobileMenu(false)
    setSearchOpen(false)
    setQuery('')
    setTag('')
    setQuick('')
    setQuickMore(false)
    setQuickDue('')
    setQuickLocation('')
    setQuickTags('')
    setQuickSection('')
  }

  function openTarget(next: Target, pushHistory = true) {
    if (detailCloseTimerRef.current !== null) {
      window.clearTimeout(detailCloseTimerRef.current)
      detailCloseTimerRef.current = null
      setDetailClosing(false)
    }
    if (detail && detail.id !== next.id) {
      detailStackRef.current.push(detail)
    } else if (!detail) {
      lastFocusedTaskRef.current = next.id
    }
    if (pushHistory && window.innerWidth <= 680) {
      history.pushState(
        { mintodoLayer: 'detail', depth: detailStackRef.current.length + 1 },
        '',
      )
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

  function openMobileDrawer() {
    if (!mobileMenu && window.innerWidth <= 680) {
      history.pushState({ mintodoLayer: 'drawer' }, '')
    }
    setMobileMenu(true)
  }

  useEffect(() => {
    const onPop = () => {
      if (mobileMenu) {
        setMobileMenu(false)
        return
      }
      if (detailStackRef.current.length > 0) {
        const back = () => { const prev = detailStackRef.current.pop(); if (prev) setDetail(prev) }
        if (detailsGuard.current) detailsGuard.current(back)
        else back()
        return
      }
      if (detail) {
        if (detailsGuard.current) detailsGuard.current(closeDetail)
        else closeDetail()
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [mobileMenu, detail, closeDetail])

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
        pick(targetView, () => {
          reveal(ancestors(w, t).map(a => a.id))
          open(t, targetView === view)
        })
        if (!fromMsg) history.replaceState(null, '', '/')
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
      setUndoToastActive(true)
      const id = toast.custom(
        () => (
          <div className="sonner-undo-toast" role="status" aria-live="polite">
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
          onDismiss: () => setUndoToastActive(false),
          onAutoClose: () => setUndoToastActive(false),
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

  function newTask(sectionId: string | null = null) {
    if (selected || inbox)
      openTarget({
        id: crypto.randomUUID(),
        listId: (selected ?? inbox)!.id,
        sectionId,
        parentId: null,
        due: view === 'today' || view === 'scheduled' ? now : null,
        fresh: true,
      })
  }

  const inputZone = localZone
  const initialDue = view === 'today' || view === 'scheduled' ? now : null
  const quickExplicit = quickDue ? { due: quickDue } : {}
  const preview = parseTaskInput(quick, now, inputZone, ignoredTokens, quickExplicit)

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

  async function addQuick(lines: string[]) {
    if (!lines.length || !inbox || quickBusy.current) return
    quickBusy.current = true
    try {
      const section = selected && sections.some(s => s.id === quickSection) ? quickSection : null
      const labels = quickTags.split(/[,，]/u).map(s => s.trim()).filter(Boolean)
      const commands = lines.map(line => createCommand(line, (selected ?? inbox).id, section, null,
        { ...quickExplicit, location: quickLocation.trim() }, labels, ignoredTokens))
      if (await dispatchBatch(commands)) {
        if (commands.length === 1) markEntering(commands[0].id)
        else toast.success('已添加 ' + commands.length + ' 项')
        setQuick('')
        setQuickDue('')
        setQuickLocation('')
        setQuickTags('')
        setQuickSection('')
        setIgnoredTokens(new Set())
        requestAnimationFrame(() => quickRef.current?.focus())
      }
    } finally { quickBusy.current = false }
  }

  async function add(e: FormEvent) {
    e.preventDefault()
    await addQuick([quick.trim()].filter(Boolean))
  }

  // Open an inline draft row (Apple Reminders style).
  function openInlineDraft(
    sectionId: string | null,
    parentId: string | null = null,
    listId?: string,
    afterId?: string,
  ) {
    if (!inbox || view === 'done') return
    if (parentId) {
      reveal([parentId])
    }
    if (sectionId && closedGroups.has(sectionId))
      setClosedGroups(previous => new Set([...previous].filter(id => id !== sectionId)))
    setDraft({ sectionId, parentId, title: '', listId, afterId })
  }

  async function commitDraft(keepOpen: boolean) {
    if (!draft || !inbox || submittingDraftRef.current) return
    const title = draft.title.trim()
    if (!title) {
      if (!keepOpen) setDraft(null)
      return
    }
    submittingDraftRef.current = true
    try {
      const commands = draftCommands([title])
      if (await dispatchBatch(commands)) {
        markEntering(commands[0].id)
        if (keepOpen) {
          setDraft({ ...draft, title: '', afterId: draft.afterId ? commands[0].id : undefined })
          requestAnimationFrame(() => draftInputRef.current?.focus())
        } else setDraft(null)
      }
    } finally { submittingDraftRef.current = false }
  }

  function draftCommands(lines: string[]) {
    if (!draft || !inbox) return []
    const parent = draft.parentId ? w[draft.parentId] : null
    const listId = parent?.kind === 'task' ? parent.listId : draft.listId ?? (selected ?? inbox).id
    const sectionId = parent?.kind === 'task' ? parent.sectionId : draft.sectionId
    const after = draft.afterId ? w[draft.afterId] : null
    const next = after && all.find(row => row.kind === 'task' && row.order > after.order &&
      row.parentId === draft.parentId && row.listId === listId && row.sectionId === sectionId)
    return lines.map((line, index) => createCommand(line, listId, sectionId, draft.parentId, {}, [], new Set(),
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
        setDraft({ ...draft, title: '', afterId: draft.afterId ? commands.at(-1)?.id : undefined })
        toast.success('已添加 ' + lines.length + ' 项')
        requestAnimationFrame(() => draftInputRef.current?.focus())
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
    [all, w, flat, retained, view, showCompleted, captureForFlip],
  )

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
    if (e.key === 'Tab' && draft && !flat) {
      e.preventDefault()
      if (e.shiftKey) {
        if (!draft.parentId) return
        const parent = w[draft.parentId]
        const nextParentId = parent?.kind === 'task' ? parent.parentId : null
        setDraft((prev) =>
          prev ? { ...prev, parentId: nextParentId, afterId: undefined } : null,
        )
      } else {
        // Indent draft under the last visible sibling in the same container.
        const sibs = visible
          .filter(
            (t) =>
              t.parentId === draft.parentId &&
              t.sectionId === draft.sectionId,
          )
          .sort((a, b) => a.order - b.order)
        const prevSib = sibs[sibs.length - 1]
        if (!prevSib) return
        reveal([prevSib.id])
        setDraft((prev) => (prev ? { ...prev, parentId: prevSib.id, afterId: undefined } : null))
      }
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
        (custom.date === 'any' || (custom.date === 'none' ? !due
          : !!due && (custom.date === 'today' ? due <= now : due > now))) &&
        (custom.status === 'any' || (custom.status === 'done' ? completed
          : !completed || (v === view && currentRetained.has(t.id))))
    }
    const keep = !countsOnly && v === view && currentRetained.has(t.id)
    if (v === 'today' || v === 'scheduled') {
      if (keep) return true
      if (completed && (countsOnly || !showCompleted)) return false
      return completed && v === 'today'
        ? completionDay(data?.completionTimes?.[t.id], localZone) === now
        : matchesDate(v, t, localZone, now)
    }
    if (v !== 'all' && t.listId !== (v === 'inbox' ? inbox?.id : v)) return false
    if (!completed || keep || (!countsOnly && showCompleted)) return true
    if (countsOnly || !t.parentId) return false
    const root = ancestors(displayW, t)[0]
    return !!root && (!stats.get(root.id)?.complete || currentRetained.has(root.id))
  }
  const visible = tasks.map(t => displayW[t.id] as Task).filter(t =>
    matches(t) && (!tag || t.tags.includes(tag)) &&
    (!query.trim() || [t.title, t.notes, t.location, ...t.tags].join(' ')
      .toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
  )
  if (view === 'scheduled' || view === 'today')
    visible.sort((a, b) => dueLabel(a, localZone).localeCompare(dueLabel(b, localZone)) || a.order - b.order)
  if (view === 'done')
    visible.sort((a, b) => (data?.completionTimes?.[b.id] ?? '').localeCompare(data?.completionTimes?.[a.id] ?? ''))
  const pinned = new Set(preferences.pinnedTaskIds)
  const compareTree = (a: Task, b: Task) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)) ||
    (sortBy === 'title' ? a.title.localeCompare(b.title, 'zh-CN')
      : sortBy === 'due' ? (dueLabel(a, localZone) || '9999').localeCompare(dueLabel(b, localZone) || '9999')
        : 0) || a.order - b.order ||
      (a.previousId === b.id ? 1 : b.previousId === a.id ? -1 : 0)
  if (!flat) visible.sort(compareTree)
  const visibleIds = new Set(visible.map(t => t.id))
  const modalOpen = manage || settings || palette || help || taskAction || smartEditor || templatesOpen || trashOpen


  function foldableGroup(id: string, title: string, items: React.ReactNode) {
    const closed = closedGroups.has(id)
    return <section className="task-section" key={id}>
      <header data-move-section={w[id]?.kind === 'section' ? id : undefined}
        data-move-list={w[id]?.kind === 'list' ? id : undefined}>
        <h2><button className="group-toggle" aria-expanded={!closed} onClick={() =>
        setClosedGroups(previous => {
          const next = new Set(previous)
          if (closed) next.delete(id)
          else next.add(id)
          return next
        })
      }><ChevronRight className={closed ? '' : 'turned'} />{title}</button></h2></header>
      <Collapsible open={!closed}>{items}</Collapsible>
    </section>
  }
  const selectedTasks = visible.filter(t => marked.has(t.id) &&
    !ancestors(w, t).some(parent => marked.has(parent.id)))
  function selectTask(id: string, range: boolean) {
    const ids = Array.from(canvasRef.current?.querySelectorAll<HTMLElement>('[data-task-row]') ?? [])
      .filter(row => !row.closest('[inert]')).map(row => row.dataset.taskRow!)
    setMarked(previous => {
      const next = new Set(previous)
      if (range && markedAnchor.current) {
        const start = ids.indexOf(markedAnchor.current), end = ids.indexOf(id)
        if (start >= 0 && end >= 0) {
          ids.slice(Math.min(start, end), Math.max(start, end) + 1).forEach(value => next.add(value))
          return next
        }
      }
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    if (!range) markedAnchor.current = id
  }
  function editTitle(task: Task) {
    setRename({ id: task.id, title: task.title })
    setRowMenu(null)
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
  async function removeTasks(tasks: Task[]) {
    if (await dispatchBatch(tasks.map(t => ({ action: 'remove', id: t.id })))) {
      showUndoToast('已删除 ' + tasks.length + ' 项', '撤销删除')
      setMarked(new Set())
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
  function requestDelete(items: Task[]) {
    if (items.length > 1 || items.some(t => children(w, t.id).length))
      actionFor('remove', items)
    else if (items.length) void removeTasks(items)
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
        parent: item.id === task.id ? null : ids.get(item.parentId!)!,
        time: item.time, offset: item.due ? start.until(Temporal.PlainDate.from(item.due)).days : null,
      })),
    } })
    toast.success('已保存为模板')
  }
  async function applyTemplate(template: TaskTemplate) {
    const target = selected ?? inbox
    if (!target) return
    const ids = template.items.map(() => crypto.randomUUID())
    if (await dispatchBatch(template.items.map((item, i) => ({
      action: 'create', id: ids[i], values: {
        title: item.title, notes: item.notes, tags: item.tags,
        zone: localZone, listId: target.id, parentId: item.parent === null ? null : ids[item.parent],
        due: item.offset === null ? null : Temporal.PlainDate.from(now).add({ days: item.offset }).toString(),
        time: item.time,
      },
    })))) {
      setTemplatesOpen(false)
      toast.success('已在「' + target.title + '」中创建事项')
    }
  }
  function showTask(task: Task) {
    pick(task.listId, () => {
      setSearchOpen(false)
      setQuery('')
      setTag('')
      setClosedGroups(previous => new Set([...previous].filter(id => id !== (task.sectionId ?? 'root'))))
      reveal(ancestors(w, task).map(t => t.id))
      open(task, false)
    })
  }
  async function shift(row: Entity, dir: number) {
    if (row.kind === 'task' && sortBy !== 'manual') setSortBy('manual')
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

  // Reorder via drag-and-drop among siblings.
  async function reorderToTarget(
    draggedId: string,
    targetId: string,
    position: 'before' | 'after' | 'inside',
  ) {
    const dragged = w[draggedId]
    const target = w[targetId]
    if (dragged?.kind !== 'task' || target?.kind !== 'task') return
    if (subtree(w, dragged).some(task => task.id === target.id)) return
    const parentId = position === 'inside' ? target.id : target.parentId
    if (position === 'inside') {
      reveal([...ancestors(w, target).map(t => t.id), target.id])
      captureForFlip()
      await dispatch({ action: 'edit', id: dragged.id, values: { parentId,
        order: (children(w,target.id).at(-1)?.order ?? 0) + 1000 } })
      return
    }
    const siblings = all
      .filter(
        (e): e is Task =>
          e.kind === 'task' &&
          e.listId === target.listId &&
          e.sectionId === target.sectionId &&
          e.parentId === parentId &&
          e.id !== dragged.id,
      )
      .sort((a, b) => a.order - b.order)
    const idx = siblings.findIndex((s) => s.id === targetId)
    if (idx < 0) return
    const insertIdx = position === 'before' ? idx : idx + 1
    const prev = siblings[insertIdx - 1]
    const next = siblings[insertIdx]
    const order =
      prev && next
        ? (prev.order + next.order) / 2
        : prev
          ? prev.order + 1000
          : next
            ? next.order - 1000
            : 0
    captureForFlip()
    await dispatch({
      action: 'edit',
      id: dragged.id,
      kind: 'task',
      values: { listId: target.listId, sectionId: target.sectionId, parentId, order },
    })
  }

  function startDrag(t: Task, startY: number) {
    if (flat || sortBy !== 'manual') return
    setDrag({
      id: t.id,
      parentId: t.parentId,
      sectionId: t.sectionId,
      listId: t.listId,
      startY,
      dy: 0,
      overId: null,
      position: null,
    })
  }

  useEffect(() => {
    if (!drag) return
    const onMove = (e: PointerEvent) => {
      const dy = e.clientY - drag.startY
      const under = document.elementsFromPoint(e.clientX, e.clientY)
      const row = under.map(el => el.closest<HTMLElement>('[data-task-row]')).find(el => el && el.dataset.taskRow !== drag.id)
      const rect = row?.getBoundingClientRect()
      const fraction = rect ? (e.clientY - rect.top) / rect.height : 0
      const overId = row?.dataset.taskRow ?? null
      const position = overId ? fraction < .27 ? 'before' : fraction > .73 ? 'after' : 'inside' : null
      setDrag(previous => previous ? { ...previous, dy, overId, position } : null)
    }
    const onUp = (e: PointerEvent) => {
      const destination = document.elementsFromPoint(e.clientX, e.clientY)
        .map(el => el.closest<HTMLElement>('[data-move-list], [data-move-section]')).find(Boolean)
      setDrag(null)
      if (destination?.dataset.moveList)
        void dispatch({ action: 'edit', id: drag.id, values: { listId: destination.dataset.moveList, sectionId: null, parentId: null } })
      else if (destination?.dataset.moveSection) {
        const section = w[destination.dataset.moveSection]
        if (section?.kind === 'section') void dispatch({ action: 'edit', id: drag.id,
          values: { listId: section.listId, sectionId: section.id, parentId: null } })
      }
      else if (drag.overId && drag.position)
        void reorderToTarget(drag.id, drag.overId, drag.position)
    }
    const cancel = () => setDrag(null)
    const preventScroll = (e: TouchEvent) => { if (touchRow.current && e.cancelable) e.preventDefault() }
    window.addEventListener('touchmove', preventScroll, { passive: false })
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', cancel)
    return () => {
      window.removeEventListener('touchmove', preventScroll)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', cancel)
    }
  }, [drag])

  // Global keyboard shortcuts & roving focus navigation.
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
      const focusRow = el?.closest<HTMLElement>('[data-task-row]')
      const focusItem = focusRow?.dataset.taskRow ? w[focusRow.dataset.taskRow] : null
      if (!editing && !detail && (e.metaKey || e.ctrlKey) && e.key === 'Enter' && focusItem?.kind === 'task' && !flat) {
        e.preventDefault()
        openInlineDraft(focusItem.sectionId, focusItem.id, focusItem.listId)
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (!editing && data?.undo) {
          e.preventDefault()
          void handleUndo()
        }
        return
      }

      if (e.key === 'Escape') {
        if (manage || settings || detail) return
        if (mobileMenu) {
          e.preventDefault()
          setMobileMenu(false)
          return
        }
        if (draft) {
          e.preventDefault()
          setDraft(null)
          return
        }
        if (marked.size) {
          setMarked(new Set())
          return
        }
        if (quickMore) {
          e.preventDefault()
          setQuickMore(false)
          quickRef.current?.blur()
          return
        }
        if (showFilters) {
          e.preventDefault()
          setShowFilters(false)
          return
        }
        return
      }

      if (editing || manage || settings) return

      // Alt + Up/Down reorders focused task row.
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const rowEl = el?.closest<HTMLElement>('[data-task-row]')
        const taskId = rowEl?.dataset.taskRow
        const t = taskId ? w[taskId] : null
        if (t?.kind === 'task') {
          e.preventDefault()
          void shift(t, e.key === 'ArrowUp' ? -1 : 1)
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
      if (e.key.toLowerCase() === 'n' && view !== 'done') {
        e.preventDefault()
        focusQuick()
        return
      }

      if (detail) return

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const labels = Array.from(
          canvasRef.current?.querySelectorAll<HTMLButtonElement>(
            '[data-task-row] .task-label',
          ) ?? [],
        )
        const available = labels.filter(label => !label.closest('[inert]'))
        if (!available.length) return
        e.preventDefault()
        const idx = available.indexOf(document.activeElement as HTMLButtonElement)
        const nextIdx =
          idx < 0
            ? e.key === 'ArrowDown'
              ? 0
              : available.length - 1
            : (idx + (e.key === 'ArrowDown' ? 1 : -1) + available.length) %
              available.length
        available[nextIdx]?.focus()
        return
      }

      const rowEl = el?.closest<HTMLElement>('[data-task-row]')
      const taskId = rowEl?.dataset.taskRow
      const focusedTask = taskId ? w[taskId] : null
      if (focusedTask?.kind === 'task') {
        if (e.key === 'F2') { e.preventDefault(); editTitle(focusedTask); return }
        if (e.key.toLowerCase() === 'd') { e.preventDefault(); actionFor('date', [focusedTask]); return }
        if (e.key.toLowerCase() === 'm') { e.preventDefault(); actionFor('move', [focusedTask]); return }
        if (e.key === 'Enter' && !flat && el?.classList.contains('task-label')) {
          e.preventDefault()
          openInlineDraft(focusedTask.sectionId, focusedTask.parentId, focusedTask.listId, focusedTask.id)
          return
        }
        if (e.key === 'Tab' && !flat && el?.classList.contains('task-label') && (e.shiftKey ? !!focusedTask.parentId : visible.some(t => t.order < focusedTask.order && t.parentId === focusedTask.parentId && t.listId === focusedTask.listId && t.sectionId === focusedTask.sectionId))) {
          e.preventDefault()
          void indentExistingTask(focusedTask, e.shiftKey)
          return
        }
        if (e.key === ' ' && el?.classList.contains('task-label')) {
          e.preventDefault()
          const p = stats.get(focusedTask.id)
          if (p) void handleToggleTask(focusedTask, !p.complete)
          return
        }
        if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !flat) {
          const subs = children(w, focusedTask.id)
          if (subs.length > 0) {
            e.preventDefault()
            changeCollapsed([focusedTask.id], e.key === 'ArrowLeft')
          }
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function handleRowPointerDown(t: Task, e: ReactPointerEvent<HTMLDivElement>) {
    if (e.pointerType !== 'touch') return
    touchRow.current = { id: t.id, x: e.clientX, y: e.clientY }
    if (flat || sortBy !== 'manual' || (e.target as HTMLElement).closest('.progress-ring, .row-actions, .row-date, .task-tags')) return
    if (e.clientX < 20) return
    const startY = e.clientY
    if (longPressTimerRef.current !== null)
      window.clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null
      startDrag(t, startY)
    }, 350)
  }

  function cancelLongPress() {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }

  function renderDraftRow(depth = 0) {
    if (!draft) return null
    return (
      <div
        className="task-row draft-row"
        style={{ '--task-depth': Math.min(depth, 6) } as React.CSSProperties}
      >
        <span className="draft-ring" aria-hidden="true" />
        <input
          ref={draftInputRef}
          className="draft-input"
          aria-label="行内新建事项"
          placeholder={
            draft.parentId
              ? '输入子事项标题，Enter 连续添加，Shift+Tab 取消缩进…'
              : '输入待办标题，Enter 连续添加，Tab 缩进为子项…'
          }
          value={draft.title}
          onChange={(e) =>
            setDraft((prev) =>
              prev ? { ...prev, title: e.target.value } : null,
            )
          }
          onKeyDown={handleDraftKeyDown}
          onPaste={(e) => void handleDraftPaste(e)}
          onBlur={() => {
            if (draft.title.trim()) void commitDraft(false)
            else setDraft(null)
          }}
        />
      </div>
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
      isEntering = enteringIds.has(t.id),
      isDragging = drag?.id === t.id,
      dropClass =
        drag?.overId === t.id && drag.position
          ? drag.position === 'before'
            ? ' drop-before'
            : drag.position === 'inside' ? ' drop-inside' : ' drop-after'
          : ''

    return (
      <div
        key={t.id}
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
              'task-row ' +
              (p.complete ? 'is-complete ' : '') +
              (detail?.id === t.id || marked.has(t.id) ? 'is-selected' : '') +
              (isDragging ? ' is-dragging' : '') +
              dropClass
            }
            style={{
              '--task-depth': Math.min(depth, 6),
              ...(isDragging
                ? { transform: `translateY(${drag.dy}px)` }
                : undefined),
            } as React.CSSProperties}
            onPointerDown={e => { lastSwipe.current = null; handleRowPointerDown(t, e) }}
            onPointerMove={e => {
              const touch = touchRow.current
              if (touch && (Math.abs(touch.x - e.clientX) > 8 || Math.abs(touch.y - e.clientY) > 8)) cancelLongPress()
            }}
            onPointerUp={e => {
              cancelLongPress()
              const touch = touchRow.current
              touchRow.current = null
              if (!touch || touch.x <= 20 || touch.id !== t.id || drag) return
              const dx = e.clientX - touch.x
              if (Math.abs(dx) < 65 || Math.abs(e.clientY - touch.y) > 28) return
              lastSwipe.current = t.id
              if (dx > 0 && !p.complete) void handleToggleTask(t, true)
              if (dx < 0) setRowMenu(t.id)
            }}
            onPointerCancel={() => { touchRow.current = null; cancelLongPress() }}
            onContextMenu={e => { e.preventDefault(); if (!drag) setRowMenu(t.id) }}
          >
            {!flat && (
              <button
                type="button"
                className="drag-handle"
                aria-label={'拖动排序 ' + t.title}
                disabled={sortBy !== 'manual'}
                tabIndex={-1}
                onPointerDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  startDrag(t, e.clientY)
                }}
              >
                <GripVertical />
              </button>
            )}
            <Ring
              percent={p.percent}
              complete={p.complete}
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
            {rename?.id === t.id ? <input autoFocus className="row-rename" aria-label="任务标题"
              value={rename.title} maxLength={500} onChange={e => setRename({ id: t.id, title: e.target.value })}
              onBlur={e => void commitTitle(t.id, e.currentTarget.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Escape') { e.stopPropagation(); setRename(null) }
                if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
              }} /> :
              <div className="task-copy">
                <button className="task-label" onClick={e => {
                  if (lastSwipe.current === t.id) { lastSwipe.current = null; return }
                  if (e.ctrlKey || e.metaKey || e.shiftKey) { selectTask(t.id, e.shiftKey); return }
                  if (e.detail === 0 || isMobileViewport) { open(t); return }
                  if (rowClick.current !== null) window.clearTimeout(rowClick.current)
                  rowClick.current = window.setTimeout(() => { rowClick.current = null; open(t) }, 230)
                }} onDoubleClick={e => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey) return
                  if (rowClick.current !== null) window.clearTimeout(rowClick.current)
                  rowClick.current = null
                  editTitle(t)
                }}>
                  <span className="task-name">{t.title}</span>
                  {!focusMode && (trail || t.repeat || t.notes.trim() || t.remindAt || pinned.has(t.id)) &&
                    <span className="task-meta">
                      {trail && <span>{trail}</span>}
                      {pinned.has(t.id) && <Pin aria-label="已置顶" />}
                      {t.repeat && <Repeat aria-label="重复事项" />}
                      {t.notes.trim() && <FileText aria-label="有备注" />}
                      {t.remindAt && <Bell aria-label="已设提醒" />}
                    </span>}
                </button>
                {!focusMode && (t.tags.length > 0 || t.location) && <span className="task-tags task-meta">
                  {t.location && <span><MapPin />{t.location}</span>}
                  {t.tags.slice(0,2).map(label => <button key={label} aria-label={'筛选标签 ' + label}
                    onClick={() => { setTag(tag === label ? '' : label); setShowFilters(true) }}><Hash />{label}</button>)}
                  {t.tags.length > 2 && <span>+{t.tags.length - 2}</span>}
                </span>}
              </div>}
            {date && <button className={'row-date' + (overdue ? ' overdue' : '')}
              aria-label={'改期 ' + t.title + '，' + relativeDue(t, localZone, now)}
              onClick={() => actionFor('date', [t])}>{relativeDue(t, localZone, now)}</button>}
            <div className="row-actions">
              {children(w, t.id).length > 0 && (
                <span className="count-pill" title={p.done + '/' + p.total}>
                  {p.done}/{p.total}
                </span>
              )}
              {!flat && view !== 'done' && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className="row-action-btn row-subtask-button"
                      aria-label={'添加子事项 ' + t.title}
                      onClick={(e) => {
                        e.stopPropagation()
                        openInlineDraft(t.sectionId, t.id)
                      }}
                    >
                      <Plus />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>添加子事项</TooltipContent>
                </Tooltip>
              )}
              <DropdownMenu open={rowMenu === t.id} onOpenChange={open => setRowMenu(open ? t.id : null)}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="row-action-btn"
                    aria-label={'更多操作 ' + t.title}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <MoreHorizontal />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    {!flat && view !== 'done' && (
                      <DropdownMenuItem
                        onSelect={() => openInlineDraft(t.sectionId, t.id)}
                      >
                        <Plus />
                        添加子事项
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => open(t)}><Pencil />编辑详情</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => editTitle(t)}>重命名</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => actionFor('date', [t])}>改期</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => actionFor('move', [t])}>移动</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => selectTask(t.id, false)}>{marked.has(t.id) ? '取消选择' : '选择事项'}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => updatePreferences({ pinned: [t.id, !pinned.has(t.id)] })}>{pinned.has(t.id) ? '取消置顶' : '置顶'}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => saveTemplate(t)}>保存为模板</DropdownMenuItem>
                    {t.repeat && !p.complete && <DropdownMenuItem onSelect={async () => {
                      if (await dispatch({ action: 'skip', id: t.id })) showUndoToast('已跳过本次', '撤销跳过')
                    }}>跳过本次</DropdownMenuItem>}
                    {!flat && (
                      <>
                        <DropdownMenuItem onSelect={() => void shift(t, -1)}>
                          <ArrowUp />
                          上移
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void shift(t, 1)}>
                          <ArrowDown />
                          下移
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => requestDelete([t])}
                    >
                      <Trash2 />
                      删除
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              {!flat && subs.length > 0 && (
                <button
                  className={'disclosure' + (isOpen ? ' is-open' : '')}
                  aria-label={(isOpen ? '折叠' : '展开') + ' ' + t.title}
                  aria-expanded={isOpen}
                  onClick={() =>
                    changeCollapsed([t.id], isOpen)
                  }
                >
                  <ChevronRight />
                </button>
              )}
            </div>
          </div>
          {!flat && (subs.length > 0 || hasChildDraft) && (
            <Collapsible
              open={isOpen || hasChildDraft}
              skipAnimation={subs.length > 50}
            >
              {renderSiblings(subs, depth + 1)}
              {hasChildDraft && !draft?.afterId && renderDraftRow(depth + 1)}
            </Collapsible>
          )}
        </div>
      </div>
    )
  }

  function renderSiblings(rows: Task[], depth = 0) {
    return rows.map(t => <Fragment key={t.id}>
      {renderTask(t, depth)}
      {draft?.afterId === t.id && renderDraftRow(depth)}
    </Fragment>)
  }

  const conflict = data?.conflict && data.queue[0]
  const activeTaskExists = detail?.fresh || (detail && w[detail.id])
  useLayoutEffect(() => {
    if (detail && !activeTaskExists) closeDetailImmediate()
  }, [detail, activeTaskExists, closeDetailImmediate])
  const detailActive = !!(detail && (detail.fresh || w[detail.id]))
  const mainInert = mobileMenu || (detailActive && isMobileViewport)
  const allTags = [...new Set(tasks.flatMap((t) => t.tags))].sort()

  return (
    <div
      className={
        'workspace density-' + displayPrefs.density + (displayPrefs.sidebar === 'closed' || focusMode ? ' sidebar-collapsed ' : ' ') + (detailActive && !detailClosing ? 'with-details' : '')
      }
      onTouchStart={(e) => {
        if (mobileMenu || detailActive) return
        const touch = e.touches[0]
        if (touch && touch.clientX <= 20) {
          edgeTouchRef.current = { x: touch.clientX, y: touch.clientY }
        } else {
          edgeTouchRef.current = null
        }
      }}
      onTouchMove={(e) => {
        const start = edgeTouchRef.current
        if (!start) return
        const touch = e.touches[0]
        if (!touch) return
        const dx = touch.clientX - start.x
        const dy = Math.abs(touch.clientY - start.y)
        if (dx > 48 && dy < 36) {
          edgeTouchRef.current = null
          openMobileDrawer()
        }
      }}
      onTouchEnd={() => {
        edgeTouchRef.current = null
      }}
    >
      <button
        type="button"
        aria-label="关闭侧栏"
        tabIndex={mobileMenu ? 0 : -1}
        aria-hidden={!mobileMenu || undefined}
        className={'scrim' + (mobileMenu ? ' visible' : '')}
        onClick={() => setMobileMenu(false)}
      />
      <nav
        className={'sidebar' + (mobileMenu ? ' visible' : '')}
        aria-label="工作区导航"
        inert={(isMobileViewport ? !mobileMenu : (displayPrefs.sidebar === 'closed' || focusMode)) || undefined}
      >
        <div className="brand-row">
          <Brand />
          <Button size="icon" variant="ghost" className="desktop-only" aria-label="收起侧栏"
            onClick={() => setDisplay('sidebar', 'closed')}><PanelLeftClose /></Button>
          <Button
            size="icon"
            variant="ghost"
            className="mobile-only"
            onClick={() => setMobileMenu(false)}
            aria-label="关闭导航"
          >
            <PanelLeftClose />
          </Button>
        </div>
        <div className="nav-group">
          <h2>工作区</h2>
          {smart.map(({ id, name, Icon }) => (
            <button
              className={'nav-item ' + (view === id ? 'active' : '')}
              key={id}
              onClick={() => pick(id)}
            >
              <Icon />
              <span>{name}</span>
              <small>{id !== 'done' && tasks.filter((t) => matches(t, id, true)).length}</small>
            </button>
          ))}
        </div>
        <div className="nav-group">
          <header>
            <h2>我的列表</h2>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-label="新建列表"
                  onClick={() => setManage({ kind: 'list' })}
                >
                  <Plus />
                </button>
              </TooltipTrigger>
              <TooltipContent>新建列表</TooltipContent>
            </Tooltip>
          </header>
          {lists.map((l) => (
            <div
              className={'list-nav ' + (selected?.id === l.id ? 'active' : '')} data-move-list={l.id}
              key={l.id}
            >
              <button className="nav-item" onClick={() => pick(l.id)}>
                {l.inbox ? <Inbox /> : <FolderClosed />}
                <span>{l.title}</span>
              </button>
              <button
                className="list-more"
                aria-label={'管理 ' + l.title}
                onClick={() => setManage({ kind: 'list', row: l })}
              >
                <MoreHorizontal size={16} />
              </button>
            </div>
          ))}
        </div>
        {(preferences.smartLists?.length ?? 0) > 0 && <div className="nav-group">
          <h2>智能列表</h2>
          {preferences.smartLists?.map(item => <button key={item.id}
            className={'nav-item ' + (view === item.id ? 'active' : '')}
            onClick={() => pick(item.id)}><ListFilter /><span>{item.title}</span></button>)}
        </div>}
        <div className="side-bottom">
          <button className="profile" onClick={() => setSettings(true)}>
            <span className="avatar">
              {user.username.slice(0, 1).toUpperCase()}
            </span>
            <span>
              {user.username}
              <small>{user.role === 'admin' ? '管理员' : '个人账号'}</small>
            </span>
            <Settings2 size={17} />
          </button>
        </div>
      </nav>
      <main
        className="main"
        ref={mainRef}
        inert={mainInert || undefined}
        style={
          keyboardInset > 0
            ? { paddingBottom: keyboardInset + 24 }
            : undefined
        }
      >
        <div className="main-dim" aria-hidden="true" />
        <div className="canvas" ref={canvasRef}>
          <div className="heading">
            <Button className="mobile-only" size="icon" variant="ghost" aria-label="打开导航" onClick={openMobileDrawer}><Menu /></Button>
            {(displayPrefs.sidebar === 'closed' || focusMode) && (
              <Button className="desktop-only" size="icon" variant="ghost" aria-label="展开侧栏"
                onClick={() => { setFocusMode(false); setDisplay('sidebar', 'open') }}><PanelLeftOpen /></Button>
            )}
            <div className="heading-copy">
              <h1>{name}</h1>
              {view === 'today' && <span className="date-line">
                {Temporal.PlainDate.from(now).toLocaleString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })}
              </span>}
            </div>
            <span className="sync-state" role="status"
              title={data?.initialized && !data.queue.length && !data.preferenceQueue?.length && !offline && !error ? '已同步' : '同步状态'}>
              {offline ? <CloudOff /> : <Cloud />}
              {offline ? '离线' : data?.conflict ? '同步冲突'
                : data?.queue.length || data?.preferenceQueue?.length
                  ? ((data?.queue.length ?? 0) + (data?.preferenceQueue?.length ?? 0)) + ' 项待同步'
                  : error ? '等待同步' : data?.initialized ? <span className="sr-only">已同步</span> : '正在连接'}
            </span>
            <Button variant="ghost" size="icon" aria-label="搜索事项" aria-expanded={searchOpen}
              onClick={() => searchOpen ? (setSearchOpen(false), setQuery('')) : focusSearch()}>
              <Search />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="视图选项"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end"><DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => setShowFilters(!showFilters)}><ListFilter />筛选</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setPalette(true)}>命令面板</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setSmartEditor(currentSmart ?? 'new')}>{currentSmart ? '编辑智能列表' : '新建智能列表'}</DropdownMenuItem>
                {currentSmart && <DropdownMenuItem onSelect={() => {
                  updatePreferences({ smartList: { id: currentSmart.id, remove: true } })
                  pick('inbox')
                }}>移除智能列表</DropdownMenuItem>}
                <DropdownMenuItem onSelect={() => setTemplatesOpen(true)}>模板</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTrashOpen(true)}>回收站</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setFocusMode(!focusMode)}>{focusMode ? '退出专注模式' : '专注模式'}</DropdownMenuItem>
                {!flat && <DropdownMenuItem onSelect={() => setSortBy(sortBy === 'manual' ? 'due' : sortBy === 'due' ? 'title' : 'manual')}>
                  {sortBy === 'manual' ? '按日期排序' : sortBy === 'due' ? '按标题排序' : '恢复手动排序'}
                </DropdownMenuItem>}
                {inbox && view !== 'done' && <DropdownMenuItem onSelect={() => newTask()}><Plus />新建并填写详情</DropdownMenuItem>}
                {selected && <DropdownMenuItem onSelect={() => setManage({ kind: 'section' })}><ListPlus />添加分区</DropdownMenuItem>}
                {!flat && <>
                  <DropdownMenuItem onSelect={() => changeCollapsed(visible.filter(t => children(w,t.id).length > 0).map(t => t.id), false)}>全部展开</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => changeCollapsed(visible.filter(t => children(w,t.id).length > 0).map(t => t.id), true)}>全部折叠</DropdownMenuItem>
                </>}
              </DropdownMenuGroup></DropdownMenuContent>
            </DropdownMenu>
          </div>
          {searchOpen && <div className="search view-search">
            <Search /><input ref={searchRef} aria-label="搜索事项" placeholder="搜索事项"
              value={query} onChange={e => setQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                e.stopPropagation()
                setQuery('')
                setSearchOpen(false)
              } }} />
          </div>}
          <Collapsible open={showFilters}>
            <div className="filters">
              <Tag />
              <Select
                value={tag || ALL_TAGS}
                onValueChange={(v) => setTag(v === ALL_TAGS ? '' : v)}
              >
                <SelectTrigger aria-label="筛选标签" className="w-40 h-8">
                  <SelectValue placeholder="全部标签" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={ALL_TAGS}>全部标签</SelectItem>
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
          {error && <p className="muted">{error}</p>}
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
                    location: '地点', tags: '标签', repeat: '重复', done: '完成状态', parentId: '父任务',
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
          {marked.size > 0 && <div className="batch-actions" role="toolbar" aria-label="批量操作">
            <strong>已选 {selectedTasks.length} 项</strong>
            <Button size="small" variant="outline" onClick={async () => {
              if (await dispatchBatch(selectedTasks.map(t => ({ action: 'toggle', completed: true, id: t.id })))) {
                showUndoToast('已完成 ' + selectedTasks.length + ' 项')
                setMarked(new Set())
              }
            }}>完成</Button>
            <Button size="small" variant="outline" onClick={() => actionFor('date', selectedTasks)}>改期</Button>
            <Button size="small" variant="outline" onClick={() => actionFor('move', selectedTasks)}>移动</Button>
            <Button size="small" variant="outline" onClick={() => actionFor('tag', selectedTasks)}>标签</Button>
            <Button size="small" variant="ghost" onClick={() => requestDelete(selectedTasks)}>删除</Button>
            <Button size="small" variant="ghost" onClick={() => setMarked(new Set())}>取消选择</Button>
          </div>}
          {view !== 'done' && (
            <form
              className={'quick-add-box' + (mobileAdd ? ' mobile-composer-open' : '')}
              style={{ '--keyboard-inset': keyboardInset + 'px' } as React.CSSProperties}
              onSubmit={add}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setQuickMore(false)
                  setMobileAdd(false)
                  quickRef.current?.blur()
                }
              }}
            >
              <div className="quick-add">
                <Plus />
                <input
                  ref={quickRef}
                  aria-label="快速添加事项"
                  placeholder="添加一项待办…"
                  onKeyDown={e => {
                    if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault()
                  }}
                  value={quick}
                  onChange={e => { setQuick(e.target.value); setIgnoredTokens(new Set()) }}
                  onPaste={e => {
                    const lines = textLines(e.clipboardData.getData('text/plain'))
                    if (lines.length < 2 || quick.trim()) return
                    e.preventDefault()
                    void addQuick(lines)
                  }}
                  disabled={!inbox}
                />
                <button
                  type="button"
                  aria-label="展开快速添加选项"
                  aria-expanded={quickMore}
                  onClick={() => {
                    const next = !quickMore
                    setQuickMore(next)
                    if (next)
                      requestAnimationFrame(() => quickRef.current?.focus())
                  }}
                  disabled={!inbox}
                >
                  <SlidersHorizontal />
                </button>
                <button aria-label="添加事项" disabled={!quick.trim()}><CornerDownLeft /></button>
                <button type="button" className="mobile-only" aria-label="收起添加框" onClick={() => setMobileAdd(false)}><X /></button>
              </div>
              {preview.chips.length > 0 && <div className="parsed-options">
                {preview.chips.map(chip => {
                  const key = chip.field + ':' + chip.index
                  return <Button type="button" size="small" variant="outline" key={key}
                    aria-pressed={!ignoredTokens.has(key)} onClick={() => setIgnoredTokens(previous => {
                      const next = new Set(previous)
                      if (next.has(key)) next.delete(key)
                      else next.add(key)
                      return next
                    })}>{chip.text} {ignoredTokens.has(key) ? '+' : '×'}</Button>
                })}
              </div>}
              <Collapsible open={quickMore}>
                <div className="quick-extras">
                  <DatePicker
                    ariaLabel="快速设置截止日期"
                    value={quickDue || null}
                    onChange={(d) => setQuickDue(d ?? '')}
                    compact
                  />
                  <input
                    aria-label="快速设置地点"
                    placeholder="地点"
                    value={quickLocation}
                    onChange={(e) => setQuickLocation(e.target.value)}
                  />
                  <input
                    aria-label="快速设置标签"
                    placeholder="标签（逗号分隔）"
                    value={quickTags}
                    onChange={(e) => setQuickTags(e.target.value)}
                  />
                  {selected && sections.length > 0 && (
                    <Select
                      value={quickSection || NO_SECTION}
                      onValueChange={(v) =>
                        setQuickSection(v === NO_SECTION ? '' : v)
                      }
                    >
                      <SelectTrigger
                        aria-label="快速选择分区"
                        className="w-full h-8"
                      >
                        <SelectValue placeholder="未分区" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value={NO_SECTION}>未分区</SelectItem>
                          {sections.map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.title}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  )}
                </div>
              </Collapsible>
            </form>
          )}
          {flat ? (
            <>
              {smartGroups[view] ? smartGroups[view].map(group => {
                const rows = visible.filter(t => smartGroup(view, t, stats.get(t.id)!.complete,
                  data?.completionTimes?.[t.id], currentRetained.has(t.id), localZone, now) === group)
                return rows.length > 0 && foldableGroup(group, group, rows.map(t => renderTask(t)))
              }) : visible.map(t => renderTask(t))}
              {draft && !draft.parentId && renderDraftRow(0)}
            </>
          ) : view === 'all' ? (
            <>{lists.map(list => {
              const listTasks = visible.filter(t => t.listId === list.id && !t.parentId)
              if (!listTasks.length) return null
              return foldableGroup(list.id, list.title, <>
                {renderSiblings(listTasks.filter(t => !t.sectionId))}
                {all.filter((section): section is Section => section.kind === 'section' && section.listId === list.id)
                  .map(section => {
                    const rows = listTasks.filter(t => t.sectionId === section.id)
                    return rows.length > 0 && foldableGroup(section.id, section.title, renderSiblings(rows))
                  })}
              </>)
            })}{draft && !draft.parentId && !draft.afterId && renderDraftRow()}</>
          ) : (
            [null, ...sections].map((section) => {
              const secId = section?.id ?? null
              const roots = visible.filter(
                (t) => !t.parentId && t.sectionId === secId,
              )
              const hasDraftHere =
                draft && !draft.parentId && !draft.afterId && draft.sectionId === secId
              return (
                <section
                  className="task-section"
                  key={section?.id ?? 'unsectioned'}
                >
                  {(section || roots.length > 0 || hasDraftHere) && (
                    <header data-move-section={section?.id}>
                      <h2>
                        <button className="group-toggle" aria-expanded={!closedGroups.has(secId ?? 'root')}
                          onClick={() => setClosedGroups(previous => {
                            const next = new Set(previous), id = secId ?? 'root'
                            if (next.has(id)) next.delete(id)
                            else next.add(id)
                            return next
                          })}><ChevronRight className={closedGroups.has(secId ?? 'root') ? '' : 'turned'} />
                          {section?.title ?? '事项'}
                        </button>
                        <small>{roots.length}</small>
                      </h2>
                      {section && (
                        <div>
                          <button
                            aria-label={'在' + section.title + '中添加事项'}
                            onClick={() => newTask(section.id)}
                          >
                            <Plus />
                          </button>
                          <button
                            aria-label={'管理 ' + section.title}
                            onClick={() =>
                              setManage({ kind: 'section', row: section })
                            }
                          >
                            <MoreHorizontal />
                          </button>
                        </div>
                      )}
                    </header>
                  )}
                  <Collapsible open={!closedGroups.has(secId ?? 'root')}>
                    {renderSiblings(roots)}
                  </Collapsible>
                  {hasDraftHere && renderDraftRow(0)}
                  {section && view !== 'done' && (
                    <div
                      className="section-blank-add"
                      data-blank-add={section.id}
                      onClick={(e) => {
                        if (
                          e.target !== e.currentTarget ||
                          drag ||
                          detailActive ||
                          window.getSelection()?.toString()
                        )
                          return
                        openInlineDraft(section.id, null)
                      }}
                    />
                  )}
                </section>
              )
            })
          )}
          {!visible.length && !draft && (
            <div className="empty">
              <div className="empty-icon">
                {view === 'done' ? <CheckCheck /> : <Inbox />}
              </div>
              <h2>
                {filtering
                  ? '没有匹配的事项'
                  : view === 'today'
                    ? '今天没有待办'
                    : view === 'done'
                      ? '还没有已完成的事项'
                      : '暂无事项'}
              </h2>
              {!filtering && view !== 'done' && (
                <p>在上方输入或点击下方空白处直接添加待办。</p>
              )}
            </div>
          )}
          {view !== 'done' && (
            <div
              className="canvas-blank-zone"
              data-blank-add="root"
              onClick={(e) => {
                if (
                  e.target !== e.currentTarget ||
                  drag ||
                  detailActive ||
                  window.getSelection()?.toString()
                )
                  return
                const lastSectionId =
                  !flat && sections.length > 0
                    ? sections[sections.length - 1].id
                    : null
                openInlineDraft(lastSectionId, null)
              }}
            >
              {!draft && (
                <span className="blank-hint" aria-hidden="true">
                  点击空白处快速添加待办
                </span>
              )}
            </div>
          )}
          {data?.undo && !undoToastActive && (
            <Button
              variant="ghost"
              size="small"
              className="undo"
              onClick={() => void handleUndo()}
            >
              <Undo2 />
              撤销上一步
            </Button>
          )}
        </div>
      </main>
      {view !== 'done' && !mobileAdd && !mainInert && <Button className="mobile-only mobile-compose"
        onClick={focusQuick} disabled={!inbox}><Plus />添加事项</Button>}
      {palette && <Modal title="命令面板" close={() => setPalette(false)}>
        <Command><CommandInput placeholder="搜索任务、列表或命令…" aria-label="搜索命令" />
          <CommandList><CommandEmpty>没有匹配的结果</CommandEmpty>
            <CommandGroup heading="操作">
              {([
                ['快速添加', () => { if (view === 'done') pick('inbox', focusQuick); else focusQuick() }],
                ['搜索当前视图', focusSearch], ['快捷键', () => setHelp(true)],
                ['回收站', () => setTrashOpen(true)], ['模板', () => setTemplatesOpen(true)],
                ['新建智能列表', () => setSmartEditor('new')],
                ['专注模式', () => setFocusMode(!focusMode)], ['设置', () => setSettings(true)],
              ] as const).map(([label, action]) => <CommandItem key={label} onSelect={() => { setPalette(false); action() }}>{label}</CommandItem>)}
            </CommandGroup>
            <CommandGroup heading="列表">
              {[...smart.map(v => ({ id: v.id, title: v.name })), ...lists, ...(preferences.smartLists ?? [])].map(item =>
                <CommandItem key={item.id} value={'list:' + item.id} keywords={[item.title]}
                  onSelect={() => { setPalette(false); pick(item.id) }}>{item.title}</CommandItem>)}
            </CommandGroup>
            <CommandGroup heading="任务">
              {tasks.map(t => <CommandItem key={t.id} value={'task:' + t.id}
                keywords={[t.title, w[t.listId]?.title ?? '', ...t.tags]}
                onSelect={() => { setPalette(false); showTask(t) }}>
                <span>{t.title}</span><small>{w[t.listId]?.title}</small>
              </CommandItem>)}
            </CommandGroup>
          </CommandList>
        </Command>
      </Modal>}
      {help && <Modal title="快捷键" close={() => setHelp(false)}>
        <dl className="shortcut-list">
          {[
            ['N / /', '快速添加 / 搜索'], ['Ctrl / ⌘ + K', '命令面板'],
            ['↑ / ↓', '在任务间移动焦点'], ['← / →', '折叠 / 展开子任务'],
            ['Space', '完成或重开'], ['Enter', '在当前任务后添加同级任务'],
            ['Ctrl / ⌘ + Enter', '添加子任务'], ['F2', '重命名'],
            ['Tab / Shift + Tab', '任务缩进 / 提升层级'], ['Alt + ↑ / ↓', '手动排序'],
            ['D / M', '改期 / 移动'], ['Ctrl / ⌘ + Z', '撤销'], ['Esc', '取消或关闭'],
          ].map(([key, label]) => <Fragment key={key}><dt><kbd>{key}</kbd></dt><dd>{label}</dd></Fragment>)}
        </dl>
      </Modal>}
      {taskAction && <TaskActionDialog action={taskAction} today={now} workspace={w}
        close={() => setTaskAction(null)} apply={applyTaskAction} />}
      {smartEditor && <SmartListDialog value={smartEditor === 'new' ? undefined : smartEditor}
        workspace={w} close={() => setSmartEditor(null)} save={record => {
          updatePreferences({ smartList: record })
          setSmartEditor(null)
          pick(record.id)
        }} />}
      {templatesOpen && <Modal title="任务模板" close={() => setTemplatesOpen(false)}>
        {!(preferences.templates?.length) && <p>在任务菜单中选择「保存为模板」。</p>}
        {preferences.templates?.map(template => <div className="settings-row" key={template.id}>
          <span>{template.title}（{template.items.length}）</span>
          <Button size="small" variant="outline" onClick={() => void applyTemplate(template)}>使用模板</Button>
          <Button size="small" variant="ghost" onClick={() => updatePreferences({ template: { id: template.id, remove: true } })}>移除</Button>
        </div>)}
      </Modal>}
      {trashOpen && <TrashDialog uid={user.id} close={() => setTrashOpen(false)}
        refresh={() => void sync(user.id).catch(e => setFeedback(message(e)))} />}
      {detailActive && detail && (
        <Details
          w={w}
          target={detail}
          dispatch={dispatch}
          notice={feedback}
          offline={offline}
          closing={detailClosing}
          close={closeDetail}
          open={(next) => openTarget(next)}
          onToggleTask={(t, completed) => void handleToggleTask(t, completed)}
          onBeforeReorder={captureForFlip}
          guardRef={detailsGuard}
          onAddSubtasks={(task, lines) => {
            reveal([...ancestors(w, task).map(t => t.id), task.id])
            return dispatchBatch(lines.map(line => createCommand(line, task.listId, task.sectionId, task.id)))
          }}
          onRemove={t => requestDelete([t])}
        />
      )}
      {settings && (
        <Settings user={user} close={() => setSettings(false)} leave={leave}
          preferences={preferences} updatePreferences={updatePreferences} display={displayPrefs} setDisplay={setDisplay} />
      )}
      {manage && (
        <CollectionDialog
          value={manage}
          close={() => setManage(null)}
          save={dispatch}
          listId={selected?.id || inbox?.id || ''}
          pick={pick}
          shift={shift}
        />
      )}
    </div>
  )
}
function CollectionDialog({
  value,
  close,
  save,
  listId,
  pick,
  shift,
}: {
  value: Collection
  close: () => void
  save: (c: Input) => Promise<boolean>
  listId: string
  pick: (v: string) => void
  shift: (r: Entity, d: number) => Promise<void>
}) {
  const { row, kind } = value,
    [title, set] = useState(row?.title ?? ''),
    [remove, setRemove] = useState(false),
    [error, setError] = useState('')
  const noun = kind === 'list' ? '列表' : '分区'
  return (
    <Modal title={(row ? '管理' : '新建') + noun} close={close}>
      <form
        className="fields"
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
                ...(kind === 'section' && !row ? { listId } : {}),
              },
            })
          ) {
            if (kind === 'list') pick(id)
            close()
          } else setError('未能保存，请检查名称或列表。')
        }}
      >
        <label>
          {noun}名称
          <input
            autoFocus
            required
            value={title}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <Button>保存{noun}</Button>
      </form>
      {row && !(row.kind === 'list' && row.inbox) && (
        <div className="settings-actions">
          <Button variant="ghost" onClick={() => shift(row, -1)}>
            <ArrowUp />
            上移
          </Button>
          <Button variant="ghost" onClick={() => shift(row, 1)}>
            <ArrowDown />
            下移
          </Button>
          <Button variant="danger" onClick={() => setRemove(true)}>
            删除{noun}
          </Button>
        </div>
      )}
      {remove && row && (
        <div className="error detail-confirm">
          <p>
            {kind === 'list'
              ? '删除列表及里面的全部事项？'
              : '移除分区并将事项放回列表？'}
          </p>
          <div className="detail-unsaved-actions">
            <Button
              size="small"
              variant="danger"
              onClick={async () => {
                if (await save({ action: 'remove', id: row.id, kind })) {
                  if (kind === 'list') pick('inbox')
                  close()
                }
              }}
            >
              确认删除
            </Button>
            <Button
              size="small"
              variant="ghost"
              onClick={() => setRemove(false)}
            >
              取消
            </Button>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </Modal>
  )
}
