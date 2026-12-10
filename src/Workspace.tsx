import {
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
  Archive,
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
  Menu,
  MoreHorizontal,
  PanelLeftClose,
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
} from '../shared/model'
import {
  edit,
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
import { Badge } from './components/ui/badge'
import { Switch } from './components/ui/switch'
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
import Details, { type Target } from './Details'
import { Settings } from './Settings'
import {
  capturePositions,
  MOTION,
  motionDuration,
  playFlip,
  prefersReducedMotion,
} from './lib/motion'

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
}
type DragState = {
  id: string
  parentId: string | null
  sectionId: string | null
  listId: string
  startY: number
  dy: number
  overId: string | null
  position: 'before' | 'after' | null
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
    [expanded, setExpanded] = useState<Set<string>>(new Set()),
    [feedback, setFeedback] = useState(''),
    [showCompleted, setShowCompleted] = useState(false),
    [showFilters, setShowFilters] = useState(false)
  const [lingering, setLingering] = useState<
    Map<string, 'lingering' | 'exiting'>
  >(() => new Map())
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
    lingerTimersRef = useRef<Map<string, number[]>>(new Map()),
    flipBeforeRef = useRef<Map<string, number> | null>(null),
    undoToastIdRef = useRef<string | number | null>(null),
    longPressTimerRef = useRef<number | null>(null),
    edgeTouchRef = useRef<{ x: number; y: number } | null>(null),
    submittingDraftRef = useRef(false)

  const w = data?.view ?? {},
    all = entries(w),
    lists = all.filter((v): v is TaskList => v.kind === 'list'),
    inbox = lists.find((v) => v.inbox)
  const tasks = all.filter((v): v is Task => v.kind === 'task'),
    selected =
      lists.find((l) => l.id === view) ||
      (view === 'inbox' ? inbox : undefined),
    name = selected?.title ?? smart.find((v) => v.id === view)?.name ?? '收件箱'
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
      for (const timers of lingerTimersRef.current.values()) {
        for (const t of timers) window.clearTimeout(t)
      }
      lingerTimersRef.current.clear()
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
  const flat = !selected || filtering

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

  const clearLinger = useCallback((id?: string) => {
    if (id) {
      const timers = lingerTimersRef.current.get(id)
      if (timers) {
        for (const t of timers) window.clearTimeout(t)
        lingerTimersRef.current.delete(id)
      }
      setLingering((prev) => {
        if (!prev.has(id)) return prev
        const next = new Map(prev)
        next.delete(id)
        return next
      })
      return
    }
    for (const timers of lingerTimersRef.current.values()) {
      for (const t of timers) window.clearTimeout(t)
    }
    lingerTimersRef.current.clear()
    setLingering(new Map())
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

  function pick(v: string) {
    setView(v)
    setDraft(null)
    clearLinger()
    closeDetailImmediate()
    setMobileMenu(false)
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

  function open(t: Task) {
    openTarget({
      id: t.id,
      listId: t.listId,
      parentId: t.parentId,
      sectionId: t.sectionId,
    })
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
        const prev = detailStackRef.current.pop()!
        setDetail(prev)
        return
      }
      if (detail) {
        closeDetail()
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
    if (chain.length) {
      setExpanded((prev) => {
        if (chain.every((a) => prev.has(a.id))) return prev
        return new Set([...prev, ...chain.map((a) => a.id)])
      })
    }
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
        setView(t.listId)
        const chain = ancestors(w, t)
        if (chain.length)
          setExpanded((prev) => new Set([...prev, ...chain.map((a) => a.id)]))
        open(t)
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
    clearLinger()
    dismissUndoToast()
    try {
      await undoLast(current)
      markEntering(targetId)
      void sync(user.id).catch(() => {})
    } catch (e) {
      setFeedback(message(e))
    }
  }, [user.id, clearLinger, dismissUndoToast, markEntering])

  const showUndoToast = useCallback(
    (msg: string) => {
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
              aria-label="撤销上次勾选"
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
      const hidesCompleted =
        view === 'today' ||
        view === 'scheduled' ||
        (view !== 'done' && !showCompleted)

      if (completed && hidesCompleted) {
        clearLinger(t.id)
        const lingerMs = prefersReducedMotion() ? 120 : MOTION.linger
        const exitMs = motionDuration(MOTION.short, 80)
        setLingering((prev) => new Map(prev).set(t.id, 'lingering'))
        const t1 = window.setTimeout(() => {
          setLingering((prev) => {
            if (!prev.has(t.id)) return prev
            return new Map(prev).set(t.id, 'exiting')
          })
        }, lingerMs)
        const t2 = window.setTimeout(() => {
          lingerTimersRef.current.delete(t.id)
          setLingering((prev) => {
            if (!prev.has(t.id)) return prev
            const next = new Map(prev)
            next.delete(t.id)
            return next
          })
        }, lingerMs + exitMs)
        lingerTimersRef.current.set(t.id, [t1, t2])
      } else {
        clearLinger(t.id)
      }

      const ok = await dispatch({
        action: 'toggle',
        id: t.id,
        completed,
      })
      if (!ok) {
        clearLinger(t.id)
        return
      }
      const actionWord = completed ? '已完成' : '已重开'
      const msg =
        subCount > 0
          ? `${actionWord}「${t.title}」及 ${subCount} 个子项`
          : `${actionWord}「${t.title}」`
      showUndoToast(msg)
    },
    [w, view, showCompleted, clearLinger, showUndoToast],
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

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!quick.trim() || !inbox) return
    const extraTags = quickTags
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const combinedTags = [...new Set([...(tag ? [tag] : []), ...extraTags])]
    const due =
      quickDue || (view === 'today' || view === 'scheduled' ? now : null)
    const sectionId =
      selected && sections.some((s) => s.id === quickSection)
        ? quickSection
        : null
    const id = crypto.randomUUID()
    if (
      await dispatch({
        action: 'create',
        id,
        values: {
          title: quick.trim(),
          listId: (selected ?? inbox).id,
          sectionId,
          zone: localZone,
          due,
          location: quickLocation.trim(),
          tags: combinedTags,
        },
      })
    ) {
      markEntering(id)
      setQuick('')
      setQuickDue('')
      setQuickLocation('')
      setQuickTags('')
      setQuickSection('')
      requestAnimationFrame(() => quickRef.current?.focus())
    }
  }

  // Open an inline draft row (Apple Reminders style).
  function openInlineDraft(
    sectionId: string | null,
    parentId: string | null = null,
  ) {
    if (!inbox || view === 'done') return
    if (parentId) {
      setExpanded((prev) => new Set(prev).add(parentId))
    }
    setDraft({ sectionId, parentId, title: '' })
  }

  async function commitDraft(keepOpen: boolean) {
    if (!draft || !inbox || submittingDraftRef.current) return
    const title = draft.title.trim()
    if (!title) {
      if (!keepOpen) setDraft(null)
      return
    }
    submittingDraftRef.current = true
    const id = crypto.randomUUID()
    const parentTask =
      draft.parentId && w[draft.parentId]?.kind === 'task'
        ? (w[draft.parentId] as Task)
        : null
    const targetListId = parentTask?.listId ?? (selected ?? inbox).id
    const targetSectionId = parentTask ? parentTask.sectionId : draft.sectionId
    const due = view === 'today' || view === 'scheduled' ? now : null
    const ok = await dispatch({
      action: 'create',
      id,
      values: {
        title,
        listId: targetListId,
        sectionId: targetSectionId,
        parentId: draft.parentId,
        zone: localZone,
        due,
        tags: tag ? [tag] : [],
      },
    })
    submittingDraftRef.current = false
    if (ok) {
      markEntering(id)
      if (keepOpen) {
        setDraft({
          sectionId: targetSectionId,
          parentId: draft.parentId,
          title: '',
        })
        requestAnimationFrame(() => draftInputRef.current?.focus())
      } else {
        setDraft(null)
      }
    }
  }

  async function handleDraftPaste(e: ClipboardEvent<HTMLInputElement>) {
    if (!draft || !inbox) return
    const raw = e.clipboardData.getData('text/plain')
    if (!raw.includes('\n')) return
    const lines = raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (lines.length <= 1) return
    e.preventDefault()
    const parentTask =
      draft.parentId && w[draft.parentId]?.kind === 'task'
        ? (w[draft.parentId] as Task)
        : null
    const targetListId = parentTask?.listId ?? (selected ?? inbox).id
    const targetSectionId = parentTask ? parentTask.sectionId : draft.sectionId
    const due = view === 'today' || view === 'scheduled' ? now : null
    let added = 0
    for (const line of lines) {
      const id = crypto.randomUUID()
      const ok = await dispatch({
        action: 'create',
        id,
        values: {
          title: line,
          listId: targetListId,
          sectionId: targetSectionId,
          parentId: draft.parentId,
          zone: localZone,
          due,
          tags: tag ? [tag] : [],
        },
      })
      if (ok) {
        markEntering(id)
        added++
      }
    }
    if (added > 0) {
      setDraft({
        sectionId: targetSectionId,
        parentId: draft.parentId,
        title: '',
      })
      toast.success(`已添加 ${added} 项`)
    }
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
            (matches(e) || lingering.has(e.id)),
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
      setExpanded((prev) => new Set(prev).add(newParent.id))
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
    [all, w, flat, lingering, captureForFlip],
  )

  function handleDraftKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return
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
          prev ? { ...prev, parentId: nextParentId } : null,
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
        setExpanded((prev) => new Set(prev).add(prevSib.id))
        setDraft((prev) => (prev ? { ...prev, parentId: prevSib.id } : null))
      }
    }
  }

  const stats = new Map(tasks.map((t) => [t.id, progress(w, t)]))
  function matches(t: Task, v = view) {
    const completed = stats.get(t.id)!.complete,
      date = calendarDue(t, localZone)
    if (v === 'done') return completed
    if (v === 'today') return !completed && !!date && date <= now
    if (v === 'scheduled') return !completed && !!date
    return (
      (v === 'all' || t.listId === (v === 'inbox' ? inbox?.id : v)) &&
      (showCompleted || !completed)
    )
  }

  const visible = tasks.filter(
    (t) =>
      (matches(t) || lingering.has(t.id)) &&
      (!tag || t.tags.includes(tag)) &&
      (!query ||
        [t.title, t.notes, t.location, ...t.tags]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase())),
  )
  if (view === 'scheduled' || view === 'today')
    visible.sort(
      (a, b) =>
        dueLabel(a, localZone).localeCompare(dueLabel(b, localZone)) ||
        a.order - b.order,
    )

  async function shift(row: Entity, dir: number) {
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
    position: 'before' | 'after',
  ) {
    const dragged = w[draggedId]
    const target = w[targetId]
    if (dragged?.kind !== 'task' || target?.kind !== 'task') return
    if (
      dragged.listId !== target.listId ||
      dragged.sectionId !== target.sectionId ||
      dragged.parentId !== target.parentId
    )
      return
    const siblings = all
      .filter(
        (e): e is Task =>
          e.kind === 'task' &&
          e.listId === dragged.listId &&
          e.sectionId === dragged.sectionId &&
          e.parentId === dragged.parentId &&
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
      values: { order },
    })
  }

  function startDrag(t: Task, startY: number) {
    if (flat) return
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
      const rows = canvasRef.current?.querySelectorAll<HTMLElement>(
        `[data-task-row][data-parent-id="${drag.parentId ?? ''}"][data-section-id="${drag.sectionId ?? ''}"]`,
      )
      let overId: string | null = null
      let position: 'before' | 'after' | null = null
      if (rows) {
        for (const row of rows) {
          const id = row.dataset.taskRow
          if (!id || id === drag.id) continue
          const rect = row.getBoundingClientRect()
          if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
            overId = id
            position = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
            break
          }
        }
      }
      setDrag((prev) => (prev ? { ...prev, dy, overId, position } : null))
    }
    const onUp = () => {
      const current = drag
      setDrag(null)
      if (current.overId && current.position) {
        void reorderToTarget(current.id, current.overId, current.position)
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [drag])

  // Global keyboard shortcuts & roving focus navigation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      const el = e.target as HTMLElement | null
      const editing = isEditableElement(el)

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

      if (e.key === '/') {
        e.preventDefault()
        searchRef.current?.focus()
        return
      }
      if (e.key.toLowerCase() === 'n' && view !== 'done') {
        e.preventDefault()
        quickRef.current?.focus()
        return
      }

      if (detail) return

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const labels = Array.from(
          canvasRef.current?.querySelectorAll<HTMLButtonElement>(
            '.task-node:not(.is-exiting) > .task-node-inner > .task-row .task-label',
          ) ?? [],
        )
        if (!labels.length) return
        e.preventDefault()
        const idx = labels.indexOf(document.activeElement as HTMLButtonElement)
        const nextIdx =
          idx < 0
            ? e.key === 'ArrowDown'
              ? 0
              : labels.length - 1
            : (idx + (e.key === 'ArrowDown' ? 1 : -1) + labels.length) %
              labels.length
        labels[nextIdx]?.focus()
        return
      }

      const rowEl = el?.closest<HTMLElement>('[data-task-row]')
      const taskId = rowEl?.dataset.taskRow
      const focusedTask = taskId ? w[taskId] : null
      if (focusedTask?.kind === 'task') {
        if (e.key === 'Tab' && !flat && el?.classList.contains('task-label')) {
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
            setExpanded((prev) => {
              const next = new Set(prev)
              if (e.key === 'ArrowRight') next.add(focusedTask.id)
              else next.delete(focusedTask.id)
              return next
            })
          }
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    view,
    detail,
    mobileMenu,
    draft,
    quickMore,
    showFilters,
    manage,
    settings,
    data?.undo,
    w,
    flat,
    handleUndo,
    handleToggleTask,
    indentExistingTask,
  ])

  function handleRowPointerDown(t: Task, e: ReactPointerEvent<HTMLDivElement>) {
    if (flat || e.pointerType !== 'touch') return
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
        style={{ paddingInlineStart: Math.min(depth, 6) * 17 + 8 }}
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
      subs = children(w, t.id),
      isOpen = expanded.has(t.id),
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
      lingerState = lingering.get(t.id),
      isExiting = lingerState === 'exiting',
      isEntering = enteringIds.has(t.id),
      isDragging = drag?.id === t.id,
      dropClass =
        drag?.overId === t.id && drag.position
          ? drag.position === 'before'
            ? ' drop-before'
            : ' drop-after'
          : ''

    return (
      <div
        key={t.id}
        className={
          'task-node' +
          (isExiting ? ' is-exiting' : '') +
          (isEntering ? ' is-entering' : '')
        }
        inert={isExiting || undefined}
        aria-hidden={isExiting || undefined}
      >
        <div className="task-node-inner">
          <div
            data-task-row={t.id}
            data-parent-id={t.parentId ?? ''}
            data-section-id={t.sectionId ?? ''}
            className={
              'task-row ' +
              (p.complete ? 'is-complete ' : '') +
              (detail?.id === t.id ? 'is-selected' : '') +
              (isDragging ? ' is-dragging' : '') +
              dropClass
            }
            style={{
              paddingInlineStart: Math.min(depth, 6) * 17 + 8,
              ...(isDragging
                ? { transform: `translateY(${drag.dy}px)` }
                : undefined),
            }}
            onPointerDown={(e) => handleRowPointerDown(t, e)}
            onPointerMove={cancelLongPress}
            onPointerUp={cancelLongPress}
            onPointerCancel={cancelLongPress}
          >
            {!flat && (
              <button
                type="button"
                className="drag-handle"
                aria-label={'拖动排序 ' + t.title}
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
            <button className="task-label" onClick={() => open(t)}>
              <span className="task-name">{t.title}</span>
              <span className="task-meta">
                {trail && <span>{trail}</span>}
                {date && (
                  <Badge
                    variant="secondary"
                    className={
                      'task-badge' + (overdue ? ' text-destructive' : '')
                    }
                  >
                    <CalendarDays />
                    {dueLabel(t, localZone)}
                  </Badge>
                )}
                {t.repeat && <Repeat aria-label="重复事项" />}
                {t.notes.trim() && <FileText aria-label="有备注" />}
                {t.location && (
                  <Badge variant="secondary" className="task-badge">
                    <MapPin />
                    {t.location}
                  </Badge>
                )}
                {t.tags.map((s) => (
                  <Badge key={s} variant="secondary" className="task-badge">
                    <Hash />
                    {s}
                  </Badge>
                ))}
                {t.remindAt && <Bell aria-label="已设提醒" />}
              </span>
            </button>
            <div className="row-actions">
              {subs.length > 0 && p.percent > 0 && p.percent < 100 && (
                <span className="count-pill" title={p.done + '/' + p.total}>
                  {p.percent}%
                </span>
              )}
              {!flat && view !== 'done' && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className="row-action-btn"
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
              <DropdownMenu>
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
                    <DropdownMenuItem onSelect={() => open(t)}>
                      <Pencil />
                      编辑详情
                    </DropdownMenuItem>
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
                      onSelect={() =>
                        void dispatch({ action: 'remove', id: t.id })
                      }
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
                    setExpanded((o) => {
                      const n = new Set(o)
                      if (n.has(t.id)) n.delete(t.id)
                      else n.add(t.id)
                      return n
                    })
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
              {subs
                .filter(
                  (c) =>
                    lingering.has(c.id) ||
                    !p.complete ||
                    showCompleted ||
                    !stats.get(c.id)!.complete,
                )
                .map((c) => renderTask(c, depth + 1))}
              {hasChildDraft && renderDraftRow(depth + 1)}
            </Collapsible>
          )}
        </div>
      </div>
    )
  }

  const conflict = data?.conflict && data.queue[0]
  const detailActive = !!(detail && (detail.fresh || w[detail.id]))
  const isMobileViewport =
    typeof window !== 'undefined' && window.innerWidth <= 680
  const mainInert = mobileMenu || (detailActive && isMobileViewport)
  const allTags = [...new Set(tasks.flatMap((t) => t.tags))].sort()

  return (
    <div
      className={
        'workspace ' + (detailActive && !detailClosing ? 'with-details' : '')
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
        inert={isMobileViewport && !mobileMenu ? true : undefined}
      >
        <div className="brand-row">
          <Brand />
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
              <small>{tasks.filter((t) => matches(t, id)).length}</small>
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
              className={'list-nav ' + (selected?.id === l.id ? 'active' : '')}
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
        <div className="topbar">
          <Button
            className="mobile-only"
            size="icon"
            variant="ghost"
            aria-label="打开导航"
            onClick={openMobileDrawer}
          >
            <Menu />
          </Button>
          <span className="crumb">
            <Archive />
            我的工作区 <ChevronRight /> {name}
          </span>
          <span className="sync-state">
            {offline ? <CloudOff /> : <Cloud />}
            {offline
              ? '离线'
              : data?.queue.length
                ? data.queue.length + ' 项待同步'
                : error
                  ? '等待同步'
                  : data?.initialized
                    ? '已同步'
                    : '正在连接'}
          </span>
        </div>
        <div className="canvas" ref={canvasRef}>
          <div className="heading">
            <div>
              <div className="date-line">
                {new Intl.DateTimeFormat('zh-CN', {
                  month: 'long',
                  day: 'numeric',
                  weekday: 'long',
                }).format(
                  new Date(
                    Temporal.PlainDate.from(now)
                      .toZonedDateTime({
                        timeZone: localZone,
                        plainTime: '12:00',
                      })
                      .epochMilliseconds,
                  ),
                )}
              </div>
              <h1>{name}</h1>
            </div>
            <Button
              variant="outline"
              size="small"
              onClick={() => newTask()}
              disabled={!inbox}
            >
              <Plus />
              新建事项
            </Button>
          </div>
          <div className="tools">
            <div className="search">
              <Search />
              <input
                ref={searchRef}
                aria-label="搜索事项"
                placeholder="搜索事项（按 / 聚焦）"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <Button
              variant="ghost"
              size="small"
              aria-expanded={showFilters}
              onClick={() => setShowFilters(!showFilters)}
            >
              <ListFilter />
              筛选
            </Button>
            {selected && (
              <Button
                size="small"
                variant="ghost"
                onClick={() => setManage({ kind: 'section' })}
              >
                <ListPlus />
                添加分区
              </Button>
            )}
          </div>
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
              <label className="check-label">
                <Switch
                  checked={showCompleted}
                  onCheckedChange={setShowCompleted}
                  aria-label="显示已完成"
                />
                <span>显示已完成</span>
              </label>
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
                {conflict.delta.map((d) => (
                  <div key={d.id}>
                    <b>{d.after?.title || d.before?.title}</b>
                    <p>本机</p>
                    <pre>{JSON.stringify(d.after ?? '已删除', null, 2)}</pre>
                    <p>服务器</p>
                    <pre>
                      {JSON.stringify(
                        data.confirmed[d.id] ?? '已删除',
                        null,
                        2,
                      )}
                    </pre>
                  </div>
                ))}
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
          {view !== 'done' && (
            <form
              className="quick-add-box"
              onSubmit={add}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setQuickMore(false)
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
                  value={quick}
                  onChange={(e) => setQuick(e.target.value)}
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
                <button aria-label="添加事项" disabled={!quick.trim()}>
                  <CornerDownLeft />
                </button>
              </div>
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
              {visible.map((t) => renderTask(t))}
              {draft && !draft.parentId && renderDraftRow(0)}
            </>
          ) : (
            [null, ...sections].map((section) => {
              const secId = section?.id ?? null
              const roots = visible.filter(
                (t) => !t.parentId && t.sectionId === secId,
              )
              const hasDraftHere =
                draft && !draft.parentId && draft.sectionId === secId
              return (
                <section
                  className="task-section"
                  key={section?.id ?? 'unsectioned'}
                >
                  {(section || roots.length > 0 || hasDraftHere) && (
                    <header>
                      <h2>
                        {section?.title ?? '事项'}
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
                  {roots.map((t) => renderTask(t))}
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
              撤销上次勾选
            </Button>
          )}
        </div>
      </main>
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
        />
      )}
      {settings && (
        <Settings user={user} close={() => setSettings(false)} leave={leave} />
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
