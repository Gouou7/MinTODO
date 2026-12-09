import { Input as FormInput, Textarea } from './components/ui/input'
import { useEffect, useRef, useState } from 'react'
import { Plus, Trash2, X, ListTree, ArrowUp, ArrowDown } from 'lucide-react'
import { Temporal } from '@js-temporal/polyfill'
import { entries, subtree, progress } from '../shared/model'
import type { Input, Task, Workspace, Fields } from '../shared/model'
import { Button } from './components/ui/button'
import { localZone } from './components/Common'
export type Dispatch = (c: Input, original?: Fields) => Promise<boolean>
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
export default function Details({
  w,
  target,
  dispatch,
  close,
  open,
  notice,
}: {
  notice: string
  w: Workspace
  target: Target
  dispatch: Dispatch
  close: () => void
  open: (t: Target) => void
}) {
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
    [tags, setTags] = useState(initial.tags.join('，'))
  const [deleting, setDeleting] = useState(false)
  const originals = useRef<Fields>({})
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    panel.current?.focus()
  }, [])
  // Incoming edits update untouched fields while the focused draft stays local.
  useEffect(() => {
    if (existing?.kind === 'task') {
      set({ ...existing, ...changed })
      if (!('tags' in changed)) setTags(existing.tags.join('，'))
    }
  }, [existing, changed])
  function update(fields: Fields) {
    for (const k of Object.keys(fields))
      if (existing && !(k in originals.current))
        originals.current[k] = (existing as unknown as Fields)[k]
    mark((o) => ({ ...o, ...fields }))
    set((o) => ({ ...o, ...fields }))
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
  async function save(e: React.FormEvent) {
    e.preventDefault()
    // Use the values captured before each field was edited to guard concurrent edits to those same fields.
    const c: Input = existing
      ? { action: 'edit', id: form.id, values: changed }
      : {
          action: 'create',
          id: form.id,
          values: {
            title: form.title,
            listId: form.listId,
            parentId: form.parentId,
            sectionId: form.sectionId,
            zone,
            due: form.due,
            ...changed,
          },
        }
    if (await dispatch(c, originals.current)) close()
  }
  const siblings = all.filter(
    (t): t is Task =>
      t.kind === 'task' &&
      t.parentId === form.parentId &&
      t.listId === form.listId &&
      t.sectionId === form.sectionId,
  )
  const index = siblings.findIndex((t) => t.id === form.id)
  async function shift(dir: number) {
    const neighbor = siblings[index + dir]
    if (neighbor)
      await dispatch({
        action: 'edit',
        id: form.id,
        values: {
          order:
            (neighbor.order +
              (siblings[index + dir * 2]?.order ?? neighbor.order + dir * 2)) /
            2,
        },
      })
  }
  const p = existing?.kind === 'task' ? progress(w, existing) : null
  return (
    <aside
      className="details"
      aria-label="事项详情"
      tabIndex={-1}
      ref={panel}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close()
      }}
    >
      <div className="panel-title">
        <span>
          <ListTree size={17} />
          {target.fresh ? '新建事项' : '事项详情'}
        </span>
        <Button
          size="icon"
          variant="ghost"
          aria-label="关闭详情"
          onClick={close}
        >
          <X />
        </Button>
      </div>
      <form onSubmit={save} className="fields detail-form">
        <label>
          标题
          <FormInput
            autoFocus={!!target.fresh}
            required
            maxLength={500}
            value={form.title}
            onChange={(e) => update({ title: e.target.value })}
          />
        </label>
        {p && (
          <div className="detail-progress">
            <span>完成进度</span>
            <strong>
              {p.done}/{p.total} · {p.percent}%
            </strong>
            <i>
              <b style={{ width: p.percent + '%' }} />
            </i>
          </div>
        )}
        <label>
          备注
          <Textarea
            rows={3}
            value={form.notes}
            onChange={(e) => update({ notes: e.target.value })}
          />
        </label>
        <div className="pair">
          <label>
            截止日期
            <FormInput
              type="date"
              value={form.due ?? ''}
              onChange={(e) => update({ due: e.target.value || null })}
            />
          </label>
          <label>
            时间
            <FormInput
              type="time"
              value={form.time ?? ''}
              onChange={(e) => update({ time: e.target.value || null })}
            />
          </label>
        </div>
        <label>
          时区
          <select
            value={form.zone}
            onChange={(e) => update({ zone: e.target.value })}
          >
            {[
              ...new Set([
                localZone,
                'UTC',
                form.zone,
                ...Intl.supportedValuesOf('timeZone'),
              ]),
            ].map((z) => (
              <option key={z}>{z}</option>
            ))}
          </select>
        </label>
        <label>
          提醒时间
          <FormInput
            type="datetime-local"
            value={dt}
            onChange={(e) =>
              update({
                remindAt: e.target.value
                  ? Temporal.PlainDateTime.from(e.target.value)
                      .toZonedDateTime(zone)
                      .toInstant()
                      .toString({ smallestUnit: 'millisecond' })
                  : null,
              })
            }
          />
        </label>
        <label>
          重复
          <select
            value={form.repeat ?? ''}
            onChange={(e) => update({ repeat: e.target.value || null })}
          >
            <option value="">一次性事项</option>
            <option value="day">每天</option>
            <option value="week">每周</option>
            <option value="month">每月</option>
          </select>
        </label>
        <label>
          地点
          <FormInput
            value={form.location}
            placeholder="地点名称或地址"
            onChange={(e) => update({ location: e.target.value })}
          />
        </label>
        <label>
          标签
          <FormInput
            value={tags}
            placeholder="多个标签用逗号分隔"
            onChange={(e) => {
              setTags(e.target.value)
              update({
                tags: [
                  ...new Set(
                    e.target.value
                      .split(/[,，]/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                  ),
                ],
              })
            }}
          />
        </label>
        <div className="pair">
          <label>
            列表
            <select
              value={form.listId}
              onChange={(e) =>
                update({
                  listId: e.target.value,
                  sectionId: null,
                  parentId: null,
                })
              }
            >
              {all
                .filter((e) => e.kind === 'list')
                .map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title}
                  </option>
                ))}
            </select>
          </label>
          <label>
            分区
            <select
              value={form.sectionId ?? ''}
              onChange={(e) =>
                update({ sectionId: e.target.value || null, parentId: null })
              }
            >
              <option value="">未分区</option>
              {all
                .filter((e) => e.kind === 'section' && e.listId === form.listId)
                .map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <label>
          父事项
          <select
            value={form.parentId ?? ''}
            onChange={(e) => {
              const t = w[e.target.value]
              update({
                parentId: t?.id ?? null,
                ...(t?.kind === 'task' ? { sectionId: t.sectionId } : {}),
              })
            }}
          >
            <option value="">顶层事项</option>
            {all
              .filter(
                (e) =>
                  e.kind === 'task' &&
                  e.listId === form.listId &&
                  !descendants.has(e.id),
              )
              .map((v) => (
                <option key={v.id} value={v.id}>
                  {v.title}
                </option>
              ))}
          </select>
        </label>
        <Button>保存事项</Button>
      </form>
      {existing && (
        <div className="detail-actions">
          <Button
            variant="outline"
            onClick={() =>
              open({
                id: crypto.randomUUID(),
                parentId: form.id,
                listId: form.listId,
                sectionId: form.sectionId,
                fresh: true,
              })
            }
          >
            <Plus />
            添加子事项
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label="上移事项"
            disabled={index <= 0}
            onClick={() => shift(-1)}
          >
            <ArrowUp />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label="下移事项"
            disabled={index < 0 || index === siblings.length - 1}
            onClick={() => shift(1)}
          >
            <ArrowDown />
          </Button>
          <Button variant="ghost" onClick={() => setDeleting(true)}>
            <Trash2 />
            删除
          </Button>
        </div>
      )}
      {deleting && (
        <div role="alert" className="error">
          删除此事项及全部子事项？{' '}
          <button
            onClick={async () => {
              if (await dispatch({ action: 'remove', id: form.id })) close()
            }}
          >
            确认删除
          </button>{' '}
          <button onClick={() => setDeleting(false)}>取消</button>
        </div>
      )}
      {notice && (
        <p className="error" role="alert">
          {notice}
        </p>
      )}
    </aside>
  )
}
