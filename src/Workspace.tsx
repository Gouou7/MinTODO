import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Bell,
  CalendarDays,
  CalendarRange,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Cloud,
  CloudOff,
  CornerDownLeft,
  FolderClosed,
  Hash,
  Inbox,
  Layers2,
  ListFilter,
  ListPlus,
  MapPin,
  Menu,
  MoreHorizontal,
  PanelLeftClose,
  Plus,
  Search,
  Settings2,
  Tag,
  Undo2,
  X,
} from 'lucide-react'
import {
  ancestors,
  calendarDue,
  dueLabel,
  children,
  entries,
  progress,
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
import { Brand, localZone, message, Modal, Ring } from './components/Common'
import { Button } from './components/ui/button'
import Details, { type Target } from './Details'
import { Settings } from './Settings'

const smart = [
  { id: 'today', name: '今天', Icon: CalendarDays },
  { id: 'scheduled', name: '计划', Icon: CalendarRange },
  { id: 'all', name: '全部', Icon: Layers2 },
  { id: 'done', name: '已完成', Icon: CircleCheck },
]
type Collection = { kind: 'list' | 'section'; row?: TaskList | Section }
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
    [settings, setSettings] = useState(false),
    [manage, setManage] = useState<Collection | null>(null)
  const [query, setQuery] = useState(''),
    [tag, setTag] = useState(''),
    [quick, setQuick] = useState(''),
    [expanded, setExpanded] = useState<Set<string>>(new Set()),
    [feedback, setFeedback] = useState(''),
    [showCompleted, setShowCompleted] = useState(false),
    [showFilters, setShowFilters] = useState(false)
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
  const filtering = !!query.trim() || !!tag
  function pick(v: string) {
    setView(v)
    setDetail(null)
    setMobileMenu(false)
    setQuery('')
    setTag('')
    setQuick('')
  }
  function open(t: Task) {
    setDetail({
      id: t.id,
      listId: t.listId,
      parentId: t.parentId,
      sectionId: t.sectionId,
    })
  }
  useEffect(() => {
    const activate = () => {
      const params = new URLSearchParams(location.search),
        id = params.get('task'),
        t = id ? w[id] : null
      if (t?.kind === 'task' && params.get('account') === user.id) {
        setView(t.listId)
        open(t)
        history.replaceState(null, '', '/')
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
  function newTask(sectionId: string | null = null) {
    if (selected || inbox)
      setDetail({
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
    if (
      await dispatch({
        action: 'create',
        id: crypto.randomUUID(),
        values: {
          title: quick.trim(),
          listId: (selected ?? inbox).id,
          zone: localZone,
          due: view === 'today' || view === 'scheduled' ? now : null,
          tags: tag ? [tag] : [],
        },
      })
    )
      setQuick('')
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
      matches(t) &&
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
  const flat = !selected || filtering
  async function shift(row: Entity, dir: number) {
    const siblings = all.filter(
      (e) =>
        e.kind === row.kind &&
        (e.kind === 'list'
          ? true
          : e.kind === 'section'
            ? row.kind === 'section' && e.listId === row.listId
            : row.kind === 'task' &&
              e.listId === row.listId &&
              e.sectionId === row.sectionId &&
              e.parentId === row.parentId),
    )
    const i = siblings.findIndex((e) => e.id === row.id),
      neighbor = siblings[i + dir]
    if (!neighbor) return
    const beyond = siblings[i + 2 * dir]?.order ?? neighbor.order + dir * 2
    await dispatch({
      action: 'edit',
      id: row.id,
      kind: row.kind,
      values: { order: (neighbor.order + beyond) / 2 },
    })
  }
  function renderTask(t: Task, depth = 0): React.ReactNode {
    const p = stats.get(t.id)!,
      subs = children(w, t.id),
      isOpen = expanded.has(t.id),
      date = calendarDue(t, localZone),
      trail = flat
        ? ancestors(w, t)
            .map((v) => v.title)
            .join(' / ')
        : ''
    return (
      <div key={t.id}>
        <div
          className={
            'task-row ' +
            (p.complete ? 'is-complete ' : '') +
            (detail?.id === t.id ? 'is-selected' : '')
          }
          style={{ paddingInlineStart: Math.min(depth, 6) * 17 + 8 }}
        >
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
            onClick={() =>
              void dispatch({
                action: 'toggle',
                id: t.id,
                completed: !p.complete,
              })
            }
          />
          <button className="task-label" onClick={() => open(t)}>
            <span className="task-name">{t.title}</span>
            <span className="task-meta">
              {trail && <span>{trail}</span>}
              {date && (
                <span className={date < now && !p.complete ? 'overdue' : ''}>
                  <CalendarDays />
                  {dueLabel(t, localZone)}
                </span>
              )}
              {t.location && (
                <span>
                  <MapPin />
                  {t.location}
                </span>
              )}
              {t.tags.map((s) => (
                <span key={s}>
                  <Hash />
                  {s}
                </span>
              ))}
              {t.remindAt && <Bell aria-label="已设提醒" />}
            </span>
          </button>
          {subs.length > 0 && (
            <>
              <span className="count-pill">{p.percent}%</span>
              {!flat && (
                <button
                  className="disclosure"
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
                  {isOpen ? <ChevronDown /> : <ChevronRight />}
                </button>
              )}
            </>
          )}
        </div>
        {!flat &&
          isOpen &&
          subs
            .filter((c) => showCompleted || !stats.get(c.id)!.complete)
            .map((c) => renderTask(c, depth + 1))}
      </div>
    )
  }
  const conflict = data?.conflict && data.queue[0]
  return (
    <div className={'workspace ' + (detail ? 'with-details' : '')}>
      {mobileMenu && (
        <button
          aria-label="关闭侧栏"
          className="scrim"
          onClick={() => setMobileMenu(false)}
        />
      )}
      <nav
        className={'sidebar ' + (mobileMenu ? 'visible' : '')}
        aria-label="工作区导航"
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
            <button
              aria-label="新建列表"
              onClick={() => setManage({ kind: 'list' })}
            >
              <Plus />
            </button>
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
      <main className="main">
        <div className="topbar">
          <Button
            className="mobile-only"
            size="icon"
            variant="ghost"
            aria-label="打开导航"
            onClick={() => setMobileMenu(true)}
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
        <div className="canvas">
          <div className="heading">
            <div>
              <div className="date-line">
                {new Intl.DateTimeFormat('zh-CN', {
                  month: 'long',
                  day: 'numeric',
                  weekday: 'long',
                }).format(new Date())}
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
                aria-label="搜索事项"
                placeholder="搜索事项"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <Button
              variant="ghost"
              size="small"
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
          {showFilters && (
            <div className="filters">
              <Tag />
              <select
                aria-label="筛选标签"
                value={tag}
                onChange={(e) => setTag(e.target.value)}
              >
                <option value="">全部标签</option>
                {[...new Set(tasks.flatMap((t) => t.tags))].sort().map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={showCompleted}
                  onChange={(e) => setShowCompleted(e.target.checked)}
                />
                显示已完成
              </label>
            </div>
          )}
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
            <form className="quick-add" onSubmit={add}>
              <Plus />
              <input
                aria-label="快速添加事项"
                placeholder="添加一项待办…"
                value={quick}
                onChange={(e) => setQuick(e.target.value)}
                disabled={!inbox}
              />
              <button aria-label="添加事项" disabled={!quick.trim()}>
                <CornerDownLeft />
              </button>
            </form>
          )}
          {flat
            ? visible.map((t) => renderTask(t))
            : [null, ...sections].map((section) => {
                const roots = visible.filter(
                  (t) => !t.parentId && t.sectionId === (section?.id ?? null),
                )
                return (
                  <section
                    className="task-section"
                    key={section?.id ?? 'unsectioned'}
                  >
                    {(section || roots.length > 0) && (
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
                  </section>
                )
              })}
          {!visible.length && (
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
                <p>在上方输入标题，按回车添加。</p>
              )}
            </div>
          )}
          {data?.undo && (
            <Button
              variant="ghost"
              size="small"
              className="undo"
              onClick={async () => {
                try {
                  await undoLast(data)
                  void sync(user.id).catch(() => {})
                } catch (e) {
                  setFeedback(message(e))
                }
              }}
            >
              <Undo2 />
              撤销上次勾选
            </Button>
          )}
        </div>
      </main>
      {detail && (detail.fresh || w[detail.id]) && (
        <Details
          key={detail.id}
          w={w}
          target={detail}
          dispatch={dispatch}
          notice={feedback}
          close={() => setDetail(null)}
          open={setDetail}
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
      {row && (
        <div className="settings-actions">
          <Button variant="ghost" onClick={() => shift(row, -1)}>
            <ArrowUp />
            上移
          </Button>
          <Button variant="ghost" onClick={() => shift(row, 1)}>
            <ArrowDown />
            下移
          </Button>
          {!(row.kind === 'list' && row.inbox) && (
            <button onClick={() => setRemove(true)}>删除{noun}</button>
          )}
        </div>
      )}
      {remove && row && (
        <div className="error">
          <p>
            {kind === 'list'
              ? '删除列表及里面的全部事项？'
              : '移除分区并将事项放回列表？'}
          </p>
          <button
            onClick={async () => {
              if (await save({ action: 'remove', id: row.id, kind })) {
                if (kind === 'list') pick('inbox')
                close()
              }
            }}
          >
            确认删除
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </Modal>
  )
}
