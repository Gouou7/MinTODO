import { Input as FormInput, Textarea } from './components/ui/input'
import { ScrollArea } from './components/ScrollArea'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  Plus,
  Trash2,
  X,
  ListTree,
  ChevronLeft,
  ChevronRight,
  CornerDownLeft,
} from 'lucide-react'
import { Temporal } from '@js-temporal/polyfill'
import {
  ancestors,
  catchUpDue,
  children,
  entries,
  equal,
  isOverdue,
  subtree,
  progress,
  today,
} from '../shared/model'
import { extractTrailingTags, formatTags, parseTagField, reschedule } from './lib/taskInput'
import type { Input, Priority, Task, Workspace, Fields } from '../shared/model'
import { NotesField } from './components/NotesField'
import { Button } from './components/ui/button'
import { Ring, localZone } from './components/Common'
import {
  DatePicker,
  ReminderPicker,
  SearchableCombobox,
  TimePicker,
} from './components/Pickers'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from './components/ui/tooltip'

export type Dispatch = (c: Input, original?: Fields) => Promise<boolean>
const NONE = '__none__'

const blank = (
  id: string,
  listId: string,
  sectionId: string | null,
  parentId: string | null,
): Task => ({
  id,
  kind: 'task',
  title: '',
  notes: '',
  listId,
  sectionId,
  parentId,
  due: null,
  time: null,
  zone: localZone,
  remindAt: null,
  tags: [],
  priority: 'none',
  location: '',
  repeat: null,
  done: false,
  anchor: null,
  previousId: null,
  order: 0,
})
export type Target = {
  id: string
  listId: string
  sectionId: string | null
  parentId: string | null
  fresh?: boolean
  due?: string | null
}
type DetailsProps = {
  notice: string
  w: Workspace
  target: Target
  dispatch: Dispatch
  close: () => void
  back?: () => void
  open: (t: Target) => void
  offline?: boolean
  closing?: boolean
  onToggleTask?: (t: Task, completed: boolean) => void
  onBeforeReorder?: () => void
  guardRef?: RefObject<((action: () => void) => void) | null>
  onRemove?: (task: Task) => void
  onSaveTemplate?: (task: Task) => void
  onAddSubtasks?: (task: Task, lines: string[]) => Promise<boolean>
}
export default function Details(props: DetailsProps) {
  const touch = useRef<{ x: number; y: number } | null>(null)
  return (
    <aside
      id="workspace-details"
      className="details"
      aria-label="事项详情"
      inert={props.closing || undefined}
      onTouchStart={e => {
        if (props.back) return
        const point = e.touches[0]
        touch.current = point && point.clientX < 25 ? { x: point.clientX, y: point.clientY } : null
      }}
      onTouchEnd={e => {
        const start = touch.current
        touch.current = null
        const point = e.changedTouches[0]
        if (start && point && point.clientX - start.x > 70 && Math.abs(point.clientY - start.y) < 40) {
          if (props.guardRef?.current) props.guardRef.current(props.close)
          else props.close()
        }
      }}
    >
      <DetailsBody key={props.target.id} {...props} />
    </aside>
  )
}
function DetailsBody({
  w,
  target,
  dispatch,
  close,
  back,
  open,
  notice,
  offline = false,
  onToggleTask,
  onBeforeReorder,
  guardRef,
  onRemove,
  onSaveTemplate,
  onAddSubtasks,
}: DetailsProps) {
  const existing = w[target.id],
    initial =
      existing?.kind === 'task'
        ? existing
        : {
            ...blank(
              target.id,
              target.listId,
              target.sectionId,
              target.parentId,
            ),
            due: target.due ?? null,
          }
  const [form, set] = useState<Task>(initial),
    [changed, mark] = useState<Fields>({}),
    [tags, setTags] = useState(formatTags(initial.tags))
  const [pendingNav, setPendingNav] = useState<(() => void) | null>(null),
    [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle'),
    [subDraft, setSubDraft] = useState('')
  const originals = useRef<Fields>({}),
    changedRef = useRef<Fields>({}),
    formRef = useRef<Task>(initial),
    committingRef = useRef<Promise<boolean> | null>(null),
    debounceRef = useRef<number | null>(null),
    headingRef = useRef<HTMLSpanElement>(null),
    subInputRef = useRef<HTMLInputElement>(null),
    tagsFocusedRef = useRef(false)
  changedRef.current = changed
  formRef.current = form
  const dirty = Object.keys(changed).length > 0

  useEffect(() => {
    if (!target.fresh) headingRef.current?.focus()
  }, [target.fresh])

  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current)
    }
  }, [])

  // Incoming edits update untouched fields while the focused draft stays local.
  useEffect(() => {
    if (existing?.kind === 'task') {
      set({ ...existing, ...changed })
      if (!('tags' in changed) && !tagsFocusedRef.current)
        setTags(formatTags(existing.tags))
    }
  }, [existing, changed])

  const commit = useCallback(async (): Promise<boolean> => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    if (committingRef.current) return committingRef.current
    const currentChanged = { ...changedRef.current }
    const currentForm = formRef.current
    const isExisting = w[target.id]?.kind === 'task'
    if (isExisting && Object.keys(currentChanged).length === 0) return true
    if (!currentForm.title.trim()) return false
    const origSnapshot = { ...originals.current }
    setSaveState('saving')
    const parsedCreate = isExisting ? null : extractTrailingTags(currentForm.title)
    const createTags = parsedCreate
      ? [
          ...new Set([
            ...(Array.isArray(currentChanged.tags)
              ? (currentChanged.tags as string[])
              : currentForm.tags),
            ...parsedCreate.tags,
          ]),
        ]
      : undefined
    const c: Input = isExisting
      ? { action: 'edit', id: currentForm.id, values: currentChanged }
      : {
          action: 'create',
          id: currentForm.id,
          values: {
            title: parsedCreate!.title,
            listId: currentForm.listId,
            parentId: currentForm.parentId,
            sectionId: currentForm.sectionId,
            zone: currentForm.zone,
            due: currentForm.due,
            ...currentChanged,
            ...(createTags?.length ? { tags: createTags } : {}),
          },
        }
    const work = dispatch(c, origSnapshot)
      .then((ok) => {
        if (ok) {
          mark((prev) => {
            const next: Fields = {}
            for (const [k, v] of Object.entries(prev)) {
              if (currentChanged[k] !== v) next[k] = v
            }
            return next
          })
          for (const k of Object.keys(origSnapshot)) {
            if (changedRef.current[k] === currentChanged[k]) {
              delete originals.current[k]
            }
          }
          setSaveState('saved')
        } else {
          setSaveState('idle')
        }
        return ok
      })
      .finally(() => {
        committingRef.current = null
      })
    committingRef.current = work
    return work
  }, [dispatch, target.id, w])

  // Debounced autosave for existing tasks.
  useEffect(() => {
    if (!existing || target.fresh || !dirty) return
    if (!form.title.trim()) return
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current)
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null
      void commit()
    }, 600)
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
    }
  }, [existing, target.fresh, dirty, form.title, changed, commit])

  function update(fields: Fields) {
    for (const k of Object.keys(fields))
      if (existing && !(k in originals.current))
        originals.current[k] = (existing as unknown as Fields)[k]
    mark((o) => ({ ...o, ...fields }))
    set((o) => ({ ...o, ...fields }))
    if (saveState === 'saved') setSaveState('idle')
  }

  function handleFieldBlur() {
    if (existing && !target.fresh && dirty && form.title.trim()) {
      void commit()
    }
  }

  const all = entries(w),
    descendants = new Set(
      existing?.kind === 'task' ? subtree(w, existing).map((t) => t.id) : [],
    )
  const zone = form.zone,
    dt = form.remindAt
      ? Temporal.Instant.from(form.remindAt)
          .toZonedDateTimeISO(zone)
          .toPlainDateTime()
          .toString({ smallestUnit: 'minute' })
      : ''

  const zoneOptions = useMemo(
    () =>
      [
        ...new Set([
          localZone,
          'UTC',
          form.zone,
          ...Intl.supportedValuesOf('timeZone'),
        ]),
      ].map((z) => ({ value: z, label: z })),
    [form.zone],
  )

  const parentOptions = useMemo(() => {
    const items = all
      .filter(
        (e): e is Task =>
          e.kind === 'task' &&
          e.listId === form.listId &&
          !descendants.has(e.id),
      )
      .map((v) => ({
        value: v.id,
        label: ancestors(w, v)
          .map((a) => a.title)
          .concat(v.title)
          .join(' / '),
      }))
    return [{ value: NONE, label: '顶层事项' }, ...items]
  }, [all, form.listId, descendants, w])

  async function addInlineSubtask(e: React.FormEvent) {
    e.preventDefault()
    const title = subDraft.trim()
    if (!title || existing?.kind !== 'task') return
    if (await onAddSubtasks?.(existing, [title])) {
      setSubDraft('')
      requestAnimationFrame(() => subInputRef.current?.focus())
    }
  }

  async function guarded(action: () => void) {
    if (existing && !target.fresh) {
      if (!dirty) {
        action()
        return
      }
      if (form.title.trim() && (await commit())) {
        action()
        return
      }
      setPendingNav(() => action)
      return
    }
    if (dirty && form.title.trim()) setPendingNav(() => action)
    else action()
  }

  useLayoutEffect(() => {
    if (!guardRef) return
    guardRef.current = dirty ? action => { void guarded(action) } : null
    return () => { guardRef.current = null }
  })

  const p = existing?.kind === 'task' ? progress(w, existing) : null
  const parentList =
    w[form.listId]?.kind === 'list' ? w[form.listId].title : null
  const chain: Task[] =
    existing?.kind === 'task'
      ? ancestors(w, existing)
      : form.parentId && w[form.parentId]?.kind === 'task'
        ? [
            ...ancestors(w, w[form.parentId] as Task),
            w[form.parentId] as Task,
          ]
        : []
  const subtasks = existing?.kind === 'task' ? children(w, existing.id) : []
  const statusLabel =
    saveState === 'saving'
      ? '保存中…'
      : saveState === 'saved'
        ? offline
          ? '离线·待同步'
          : '已保存'
        : existing && !target.fresh && offline && dirty
          ? '离线·待同步'
          : ''

  return (
    <div
      className="detail-content-fade"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Escape') {
          e.stopPropagation()
          if (back) back()
          else void guarded(close)
        } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault()
          void commit().then((ok) => {
            if (ok) close()
          })
        }
      }}
    >
      <div className="panel-title">
        {back && (
          <Button type="button" size="icon" variant="ghost" aria-label="返回上一级" onClick={back}>
            <ChevronLeft />
          </Button>
        )}
        <span ref={headingRef} tabIndex={-1} className="detail-heading">
          <ListTree size={17} />
          {target.fresh ? '新建事项' : '事项详情'}
          {statusLabel && (
            <small
              className={'save-status' + (offline ? ' is-offline' : '')}
              aria-live="polite"
            >
              {statusLabel}
            </small>
          )}
        </span>
        {!back && <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              aria-label="关闭详情"
              onClick={() => void guarded(close)}
            >
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent>关闭详情 (Esc)</TooltipContent>
        </Tooltip>}
      </div>
      <ScrollArea label="事项详情" className="scroll-area-fill" viewportProps={{ className: 'detail-scroll' }} quickScroll>
      {(parentList || chain.length > 0) && (
        <nav className="detail-breadcrumbs" aria-label="事项层级">
          {parentList && <span>{parentList}</span>}
          {chain.map((anc) => (
            <span
              key={anc.id}
              className="inline-flex items-center gap-1"
            >
              <ChevronRight className="detail-crumb-sep" aria-hidden="true" />
              <button
                type="button"
                className="detail-crumb-btn"
                onClick={() =>
                  void guarded(() =>
                    open({
                      id: anc.id,
                      listId: anc.listId,
                      sectionId: anc.sectionId,
                      parentId: anc.parentId,
                    }),
                  )
                }
              >
                {anc.title}
              </button>
            </span>
          ))}
          {chain.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <ChevronRight className="detail-crumb-sep" aria-hidden="true" />
              <span className="detail-crumb-current">
                {form.title.trim() || (target.fresh ? '新子事项' : '当前事项')}
              </span>
            </span>
          )}
        </nav>
      )}
      {pendingNav && (
        <div role="alert" className="notice detail-unsaved">
          <span>{form.title.trim() ? '有未保存的修改' : '标题不能为空'}</span>
          <div className="detail-unsaved-actions">
            {form.title.trim() && (
              <Button
                size="small"
                onClick={async () => {
                  if (await commit()) {
                    const next = pendingNav
                    setPendingNav(null)
                    next()
                  }
                }}
              >
                保存并继续
              </Button>
            )}
            <Button
              size="small"
              variant="ghost"
              onClick={() => {
                const next = pendingNav
                setPendingNav(null)
                next()
              }}
            >
              放弃修改
            </Button>
            <Button
              size="small"
              variant="ghost"
              onClick={() => setPendingNav(null)}
            >
              取消
            </Button>
          </div>
        </div>
      )}
      <div className="fields detail-form">
        <div className="detail-card">
          <div className="detail-title-row">
            {p && existing?.kind === 'task' && (
              <Ring
                percent={p.percent}
                complete={p.complete}
                hasSubtasks={subtasks.length > 0}
                label={p.complete ? '重开此事项' : '完成此事项'}
                onClick={() => onToggleTask?.(existing, !p.complete)}
              />
            )}
            <FormInput
              className={'detail-title-input' + (p?.complete ? ' is-complete' : '')}
              aria-label="标题"
              placeholder="事项标题"
              autoFocus={!!target.fresh}
              required
              maxLength={500}
              value={form.title}
              onKeyDown={e => {
                if (target.fresh && e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault()
                  void commit().then(ok => { if (ok) close() })
                }
              }}
              onChange={(e) => update({ title: e.target.value })}
              onBlur={handleFieldBlur}
            />
          </div>
          {p && existing?.kind === 'task' && subtasks.length > 0 && (
            <div className="detail-progress">
              <span>完成进度</span>
              <strong>{p.done}/{p.total} · {p.percent}%</strong>
              <i><b style={{ transform: 'scaleX(' + p.percent / 100 + ')' }} /></i>
            </div>
          )}

          <label>备注
            <NotesField
              value={form.notes}
              onChange={(notes) => update({ notes })}
              onBlur={handleFieldBlur}
            />
          </label>
        </div>

      {existing && (
        <div className="detail-card detail-subtasks">
          <h3>子事项{subtasks.length > 0 ? `（${subtasks.length}）` : ''}</h3>
          {subtasks.map((sub) => {
            const sp = progress(w, sub)
            return (
              <div
                className={
                  'detail-subtask-row ' + (sp.complete ? 'is-complete' : '')
                }
                key={sub.id}
              >
                <Ring
                  percent={sp.percent}
                  complete={sp.complete}
                  hasSubtasks={children(w, sub.id).length > 0}
                  label={
                    sub.title +
                    '，' +
                    sp.done +
                    '/' +
                    sp.total +
                    '，' +
                    (sp.complete ? '重开' : '完成')
                  }
                  onClick={() => {
                    if (onToggleTask) onToggleTask(sub, !sp.complete)
                    else
                      void dispatch({
                        action: 'toggle',
                        id: sub.id,
                        completed: !sp.complete,
                      })
                  }}
                />
                <button
                  type="button"
                  className="detail-subtask-link"
                  onClick={() =>
                    void guarded(() =>
                      open({
                        id: sub.id,
                        listId: sub.listId,
                        sectionId: sub.sectionId,
                        parentId: sub.parentId,
                      }),
                    )
                  }
                >
                  <span className="task-name">{sub.title}</span>
                  {sp.percent > 0 && sp.percent < 100 && (
                    <span className="count-pill">{sp.percent}%</span>
                  )}
                  <ChevronRight size={14} />
                </button>
              </div>
            )
          })}
          <form className="inline-subtask-form" onSubmit={addInlineSubtask}>
            <Plus className="size-4 text-muted-foreground shrink-0" />
            <input
              ref={subInputRef}
              aria-label="添加子事项输入框"
              placeholder="添加子事项…"
              value={subDraft}
              onChange={e => setSubDraft(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault() }}
              onPaste={e => {
                const lines = e.clipboardData.getData('text/plain').split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
                if (lines.length < 2 || subDraft.trim() || existing.kind !== 'task') return
                e.preventDefault()
                void onAddSubtasks?.(existing, lines)
              }}
            />
            <button
              type="submit"
              aria-label="提交子事项"
              disabled={!subDraft.trim()}
              className="inline-subtask-submit"
            >
              <CornerDownLeft className="size-3.5" />
            </button>
          </form>
        </div>
      )}
        <div className="detail-card">
        <div className="pair">
          <div className="field-block">
            <span className="field-label">截止日期</span>
            <DatePicker
              ariaLabel="截止日期"
              value={form.due}
              onChange={(due) =>
                update(due ? { due } : { due: null, time: null, repeat: null })
              }
              onBlur={handleFieldBlur}
            />
          </div>
          <div className="field-block">
            <span className="field-label">时间</span>
            <TimePicker
              ariaLabel="时间"
              disabled={!form.due}
              value={form.time}
              onChange={(time) => update({ time })}
              onBlur={handleFieldBlur}
            />
          </div>
        </div>
        <div className="field-block">
          <span className="field-label">提醒时间</span>
          <ReminderPicker
            ariaLabel="提醒时间"
            value={dt}
            due={form.due}
            dueTime={form.time}
            zone={zone}
            onChange={(localStr) =>
              update({
                remindAt: localStr
                  ? Temporal.PlainDateTime.from(localStr)
                      .toZonedDateTime(zone)
                      .toInstant()
                      .toString({ smallestUnit: 'millisecond' })
                  : null,
              })
            }
            onBlur={handleFieldBlur}
          />
        </div>
        <div className="pair">
          <div className="field-block">
            <span className="field-label">重复</span>
            <Select
              disabled={!form.due}
              value={form.repeat ?? NONE}
              onValueChange={(v) => update({ repeat: v === NONE ? null : v })}
            >
              <SelectTrigger aria-label="重复" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={NONE}>一次性事项</SelectItem>
                  <SelectItem value="day">每天</SelectItem>
                  <SelectItem value="weekday">每个工作日</SelectItem>
                  <SelectItem value="week">每周</SelectItem>
                  <SelectItem value="biweek">每两周</SelectItem>
                  <SelectItem value="month">每月</SelectItem>
                  <SelectItem value="year">每年</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <div className="field-block">
            <span className="field-label">优先级</span>
            <Select
              value={form.priority ?? 'none'}
              onValueChange={(v) => update({ priority: v as Priority })}
            >
              <SelectTrigger aria-label="优先级" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="none">无</SelectItem>
                  <SelectItem value="low">低</SelectItem>
                  <SelectItem value="medium">中</SelectItem>
                  <SelectItem value="high">高</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </div>
        {existing?.kind === 'task' && existing.repeat && existing.due && !progress(w, existing).complete && isOverdue(existing, localZone) && (
          <div className="detail-catchup">
            <span className="settings-help">该重复事项已逾期，可直接跳至近期。</span>
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={() => {
                const nextDue = catchUpDue(existing, today(localZone))
                if (nextDue && nextDue !== existing.due) {
                  update(reschedule(existing, nextDue))
                }
              }}
            >
              追平至近期
            </Button>
          </div>
        )}
        <details className="detail-extra">
          <summary>
            <span className="detail-extra-tags">
              {form.tags.map((t) => (
                <span className="detail-tag-pill" key={t}>
                  <span className="detail-tag-hash" aria-hidden="true">#</span>
                  <span>{t}</span>
                </span>
              ))}
              {form.tags.length === 0 && form.location && (
                <span className="detail-extra-location">{form.location}</span>
              )}
            </span>
            <span className="detail-extra-trigger">
              <span>更多属性</span>
              <ChevronRight className="detail-extra-chevron size-3.5" aria-hidden="true" />
            </span>
          </summary>
          <div className="fields">
          <div className="field-block">
            <span className="field-label">时区</span>
            <SearchableCombobox ariaLabel="时区" value={form.zone} options={zoneOptions}
              searchPlaceholder="搜索时区…" onChange={zone => update({ zone })} />
          </div>
          <div className="pair">
          <label>
            地点
            <FormInput
              value={form.location}
              placeholder="地点名称或地址"
              onChange={(e) => update({ location: e.target.value })}
              onBlur={handleFieldBlur}
            />
          </label>
          <label>
            标签
            <FormInput
              value={tags}
              placeholder="#标签一 #标签二"
              onFocus={() => {
                tagsFocusedRef.current = true
              }}
              onChange={(e) => {
                const raw = e.target.value
                setTags(raw)
                const nextTags = parseTagField(raw)
                if (!equal(nextTags, form.tags)) {
                  update({ tags: nextTags })
                }
              }}
              onBlur={() => {
                tagsFocusedRef.current = false
                setTags(formatTags(parseTagField(tags)))
                handleFieldBlur()
              }}
            />
          </label>
        </div>

        <div className="pair">
          <div className="field-block">
            <span className="field-label">列表</span>
            <Select
              value={form.listId}
              onValueChange={(v) =>
                update({ listId: v, sectionId: null, parentId: null })
              }
            >
              <SelectTrigger aria-label="列表" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {all
                    .filter((e) => e.kind === 'list')
                    .map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.title}
                      </SelectItem>
                    ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <div className="field-block">
            <span className="field-label">分区</span>
            <Select
              value={form.sectionId ?? NONE}
              onValueChange={(v) =>
                update({ sectionId: v === NONE ? null : v, parentId: null })
              }
            >
              <SelectTrigger aria-label="分区" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={NONE}>未分区</SelectItem>
                  {all
                    .filter(
                      (e) => e.kind === 'section' && e.listId === form.listId,
                    )
                    .map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.title}
                      </SelectItem>
                    ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="field-block">
          <span className="field-label">父事项</span>
          <SearchableCombobox
            ariaLabel="父事项"
            value={form.parentId ?? NONE}
            options={parentOptions}
            searchPlaceholder="搜索父事项…"
            onChange={(v) => {
              const t = v === NONE ? undefined : w[v]
              update({
                parentId: t?.id ?? null,
                ...(t?.kind === 'task' ? { sectionId: t.sectionId } : {}),
              })
            }}
          />
        </div>
          </div>
        </details>
        </div>
        {target.fresh && <Button type="button" disabled={!form.title.trim()}
          onClick={() => void commit().then(ok => { if (ok) close() })}>新建事项</Button>}
      </div>
      {existing && (
        <div className="detail-actions">
          {existing.kind === 'task' && onSaveTemplate ? (
            <Button
              type="button"
              variant="secondary"
              className="detail-action-grow"
              onClick={() => onSaveTemplate(existing)}
            >
              <Plus />
              存为模板
            </Button>
          ) : (
            <Button
              type="button"
              variant="secondary"
              className="detail-action-grow"
              onClick={() => subInputRef.current?.focus()}
            >
              <Plus />
              添加子事项
            </Button>
          )}
          {existing.kind === 'task' && onRemove && (
            <Button
              type="button"
              variant="danger"
              className="detail-action-grow"
              onClick={() => void guarded(() => onRemove(existing))}
            >
              <Trash2 />
              删除事项
            </Button>
          )}
        </div>
      )}
      {notice && (
        <p className="error" role="alert">
          {notice}
        </p>
      )}
      </ScrollArea>
    </div>
  )
}
