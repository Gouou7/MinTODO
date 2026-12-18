import { z } from 'zod'
import { Temporal } from '@js-temporal/polyfill'
import { v5 } from 'uuid'

export const SYNC_PROTOCOL = 2
export const MIN_SYNC_PROTOCOL = 2

const id = z.string().uuid()
const name = z.string().trim().min(1, '请输入名称').max(500)
export const zoneSchema = z
  .string()
  .max(100)
  .refine((v) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: v })
      return true
    } catch {
      return false
    }
  }, '时区无效')
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/)
  .refine((v) => {
    try {
      Temporal.PlainDate.from(v)
      return true
    } catch {
      return false
    }
  }, '日期无效')
const zone = zoneSchema
const date = dateSchema
export const prioritySchema = z.enum(['none', 'low', 'medium', 'high'])
export const tagsSchema = z.array(z.string().trim().min(1).max(100)).max(100)
export type Priority = z.infer<typeof prioritySchema>
export const priorityRank: Record<Priority, number> = {
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
}
export const repeatSchema = z.enum([
  'day',
  'weekday',
  'week',
  'biweek',
  'month',
  'year',
])
export type RepeatRule = z.infer<typeof repeatSchema>

export const LIST_ICONS = [
  'folder-closed',
  'briefcase',
  'folder-kanban',
  'rocket',
  'laptop',
  'code',
  'flask-conical',
  'microscope',
  'graduation-cap',
  'notebook-pen',
  'book-open',
  'library',
  'lightbulb',
  'home',
  'shopping-cart',
  'shopping-bag',
  'film',
  'clapperboard',
  'music-3',
  'camera',
  'gamepad-2',
  'plane',
  'heart',
  'dumbbell',
  'utensils',
  'wallet',
  'calendar',
  'star',
  'gift',
  'paw-print',
] as const
export type ListIcon = (typeof LIST_ICONS)[number]
export const listIconSchema = z.enum(LIST_ICONS)

const common = { id, title: name, order: z.number().finite() }
export const listSchema = z.object({
  ...common,
  kind: z.literal('list'),
  inbox: z.boolean(),
  icon: listIconSchema.optional(),
})
export const sectionSchema = z.object({
  ...common,
  kind: z.literal('section'),
  listId: id,
})
export const taskSchema = z.object({
  ...common,
  kind: z.literal('task'),
  listId: id,
  sectionId: id.nullable(),
  parentId: id.nullable(),
  notes: z.string().max(50000),
  due: date.nullable(),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable(),
  zone,
  remindAt: z
    .string()
    .datetime()
    .transform((v) => new Date(v).toISOString())
    .nullable(),
  location: z.string().max(1000),
  tags: tagsSchema,
  priority: prioritySchema.default('none'),
  repeat: repeatSchema.nullable(),
  done: z.boolean(),
  anchor: z.number().int().min(1).max(31).nullable(),
  previousId: id.nullable(),
})
export type Task = z.infer<typeof taskSchema>
export type List = z.infer<typeof listSchema>
export type Section = z.infer<typeof sectionSchema>
export type Entity = Task | List | Section
export type Workspace = Record<string, Entity>
export type Delta = { id: string; before?: Entity; after?: Entity }
export type Fields = Record<string, unknown>
const singleCommand = z
  .object({
    action: z.enum(['create', 'edit', 'remove', 'toggle', 'undo', 'skip']),
    id,
    kind: z.enum(['list', 'section', 'task']).default('task'),
    values: z.record(z.unknown()).default({}),
    completed: z.boolean().optional(),
    target: id.optional(),
  })
  .strict()
export const commandSchema = singleCommand.extend({
  action: z.enum(['create', 'edit', 'remove', 'toggle', 'undo', 'skip', 'batch']),
  commands: z.array(singleCommand.refine(c => c.action !== 'undo')).min(1).max(500).optional(),
}).refine(c => (c.action === 'batch') === Boolean(c.commands), '批量操作需要事项命令')
export type Command = z.infer<typeof commandSchema>
export type Input = z.input<typeof commandSchema>
export type Guard = { id: string; fields: Fields | null }
export type Mutation = {
  opId: string
  base: number
  command: Command
  guards: Guard[]
  occurredAt?: string
}
export class DomainError extends Error {
  status: number
  readonly field?: string
  constructor(message: string, status = 400, field?: string) {
    super(message)
    this.status = status
    this.field = field
  }
}
export const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b)
export function entries(w: Workspace) {
  return Object.values(w).sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  )
}
type Counts = {
  done: number
  total: number
  percent: number
  complete: boolean
}
const indices = new WeakMap<
  Workspace,
  { children: Map<string, Task[]>; counts: Map<string, Counts> }
>()
function index(w: Workspace) {
  let cached = indices.get(w)
  if (!cached) {
    const children = new Map<string, Task[]>()
    for (const row of entries(w))
      if (row.kind === 'task' && row.parentId) {
        const bucket = children.get(row.parentId)
        if (bucket) bucket.push(row)
        else children.set(row.parentId, [row])
      }
    cached = { children, counts: new Map() }
    indices.set(w, cached)
  }
  return cached
}
export function children(w: Workspace, id: string) {
  return index(w).children.get(id) ?? []
}
export function subtree(w: Workspace, task: Task): Task[] {
  const result = [task]
  for (let i = 0; i < result.length; i++)
    result.push(...children(w, result[i].id))
  return result
}
export function ancestors(w: Workspace, t: Task) {
  const result: Task[] = []
  for (let p = t.parentId; p; ) {
    const row = w[p]
    if (row?.kind !== 'task') break
    result.unshift(row)
    p = row.parentId
  }
  return result
}
export function progress(w: Workspace, task: Task) {
  const cache = index(w)
  if (!cache.counts.has(task.id)) {
    const tree = subtree(w, task)
    for (const node of tree.reverse()) {
      const kids = children(w, node.id)
      let done = 0,
        total = 0
      for (const kid of kids) {
        const p = cache.counts.get(kid.id)!
        done += p.done
        total += p.total
      }
      if (!kids.length) {
        done = Number(node.done)
        total = 1
      }
      const complete = done === total
      const percent = complete
        ? 100
        : done === 0
          ? 0
          : Math.min(99, Math.max(1, Math.round((done * 100) / total)))
      cache.counts.set(node.id, { done, total, percent, complete })
    }
  }
  return cache.counts.get(task.id)!
}
export function today(zone: string) {
  return Temporal.Now.plainDateISO(zone).toString()
}
export function calendarDue(t: Task, viewerZone: string) {
  if (!t.due || !t.time) return t.due
  return Temporal.PlainDateTime.from(t.due + 'T' + t.time)
    .toZonedDateTime(t.zone)
    .withTimeZone(viewerZone)
    .toPlainDate()
    .toString()
}
export function dueLabel(t: Task, viewerZone: string) {
  if (!t.due || !t.time) return t.due || ''
  const local = Temporal.PlainDateTime.from(t.due + 'T' + t.time)
    .toZonedDateTime(t.zone)
    .withTimeZone(viewerZone)
  return (
    local.toPlainDate().toString() +
    ' ' +
    local.toPlainTime().toString({ smallestUnit: 'minute' })
  )
}
export function isOverdue(t: Task, viewerZone: string, nowDate?: string) {
  if (!t.due) return false
  if (!t.time) return t.due < (nowDate ?? today(viewerZone))
  const dueInstant = Temporal.PlainDateTime.from(t.due + 'T' + t.time)
    .toZonedDateTime(t.zone)
    .toInstant()
  return Temporal.Instant.compare(dueInstant, Temporal.Now.instant()) < 0
}
export function nextOrder(siblings: Entity[], index: number, dir: number) {
  const neighbor = siblings[index + dir]
  if (!neighbor) return null
  const beyond = siblings[index + 2 * dir]?.order ?? neighbor.order + dir * 2
  const mid = (neighbor.order + beyond) / 2
  if (mid === neighbor.order || mid === beyond) {
    // Re-space slightly when float64 midpoint precision is exhausted.
    return neighbor.order + dir * 0.0001
  }
  return mid
}
export function diff(before: Workspace, after: Workspace): Delta[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((id) => before[id] !== after[id] && !equal(before[id], after[id]))
    .map((id) => ({ id, before: before[id], after: after[id] }))
}
function record(e: Entity) {
  return e as unknown as Fields
}
export function guardsFor(changes: Delta[]): Guard[] {
  return changes.map(({ id, before, after }) => ({
    id,
    fields: before
      ? Object.fromEntries(
          Object.entries(before).filter(
            ([k, v]) => !after || !equal(v, record(after)[k]),
          ),
        )
      : null,
  }))
}
export function checkGuards(w: Workspace, guards: Guard[]) {
  for (const { id, fields } of guards) {
    const row = w[id]
    if (
      fields === null
        ? !!row
        : !row ||
          Object.entries(fields).some(([k, v]) => !equal(record(row)[k], v))
    ) {
      throw new DomainError('此内容已在其他设备更改，请选择要保留的版本。', 409)
    }
  }
}
export function applyDelta(
  w: Workspace,
  changes: Delta[],
  reverse = false,
): Workspace {
  const next = { ...w }
  for (const d of changes) {
    const value = reverse ? d.before : d.after,
      old = reverse ? d.after : d.before
    if (!value) delete next[d.id]
    else if (old && next[d.id]) {
      const fields = Object.entries(value).filter(
        ([k, v]) => !equal(v, record(old)[k]),
      )
      next[d.id] = { ...next[d.id], ...Object.fromEntries(fields) }
    } else next[d.id] = value
  }
  return next
}
function stepDate(
  start: Temporal.PlainDate,
  rule: RepeatRule,
  anchor: number,
): Temporal.PlainDate {
  if (rule === 'day') return start.add({ days: 1 })
  if (rule === 'weekday') {
    let next = start.add({ days: 1 })
    while (next.dayOfWeek > 5) next = next.add({ days: 1 })
    return next
  }
  if (rule === 'week') return start.add({ weeks: 1 })
  if (rule === 'biweek') return start.add({ weeks: 2 })
  if (rule === 'month') {
    const next = start.add({ months: 1 })
    return next.with({ day: Math.min(anchor, next.daysInMonth) })
  }
  const next = start.add({ years: 1 })
  return next.with({ day: Math.min(anchor, next.daysInMonth) })
}

export function catchUpDue(task: Task, nowDate: string): string | null {
  if (!task.due || !task.repeat) return task.due
  let current = Temporal.PlainDate.from(task.due)
  const target = Temporal.PlainDate.from(nowDate)
  if (Temporal.PlainDate.compare(current, target) >= 0) return task.due
  const anchor = task.anchor ?? current.day
  let guard = 0
  while (Temporal.PlainDate.compare(current, target) < 0 && guard++ < 4000) {
    current = stepDate(current, task.repeat, anchor)
  }
  return current.toString()
}

function nextOccurrence(w: Workspace, root: Task, skip = false) {
  const start = Temporal.PlainDate.from(root.due!)
  const anchor = root.anchor ?? start.day
  const next = stepDate(start, root.repeat!, anchor)
  const days = start.until(next).days
  const tree = subtree(w, root)
  const nextId = (id: string) => skip ? id : v5(next.toString() + ':' + id, root.id)
  if (
    !skip && Object.values(w).some((e) => e.kind === 'task' && e.previousId === root.id)
  )
    return
  const parent = root.parentId ? w[root.parentId] : null
  const parentComplete = parent?.kind === 'task' && progress(w, parent).complete
  // A finished group stays finished. An ongoing group keeps only its current occurrence.
  if (!skip && parent && !parentComplete) w[root.id] = { ...root, parentId: null }
  for (const node of tree) {
    const clone = {
      ...node,
      id: nextId(node.id),
      parentId:
        skip ? node.parentId : node.id === root.id
          ? parentComplete
            ? null
            : node.parentId
          : nextId(node.parentId!),
      done: false,
      previousId: skip ? node.previousId : node.id,
    }
    if (node.due)
      clone.due = Temporal.PlainDate.from(node.due).add({ days }).toString()
    if (node.remindAt)
      clone.remindAt = Temporal.Instant.from(node.remindAt)
        .toZonedDateTimeISO(node.zone)
        .add({ days })
        .toInstant()
        .toString({ smallestUnit: 'millisecond' })
    if (node.id === root.id) clone.anchor = anchor
    w[clone.id] = clone
  }
}
export function validateWorkspace(w: Workspace) {
  for (const row of Object.values(w)) {
    if (row.kind === 'list') continue
    if (w[row.listId]?.kind !== 'list') throw new DomainError('列表不存在', 400, 'listId')
    if (row.kind === 'section') continue
    const section = row.sectionId ? w[row.sectionId] : null
    if (
      row.sectionId &&
      (section?.kind !== 'section' || section.listId !== row.listId)
    )
      throw new DomainError('分区不属于该列表', 400, 'sectionId')
    if ((row.repeat || row.time) && !row.due)
      throw new DomainError('设置时间或重复前，请选择截止日期', 400, 'due')
    let cycle: Task = row,
      repeats = Number(!!row.repeat)
    const seen = new Set([row.id])
    while (cycle.parentId) {
      const p = w[cycle.parentId]
      if (
        p?.kind !== 'task' ||
        p.listId !== row.listId ||
        p.sectionId !== row.sectionId
      )
        throw new DomainError('请选择同列表、同分区的父事项', 400, 'parentId')
      if (seen.has(p.id)) throw new DomainError('不能移入自己的子事项', 400, 'parentId')
      if (p.repeat && ++repeats > 1)
        throw new DomainError('每条分支只能设置一个重复周期')
      seen.add(p.id)
      cycle = p
    }
  }
}
export function defaultSectionId(listId: string) {
  return v5('default-section', listId)
}

function ensureListSection(w: Workspace, listId: string, seedId: string): string {
  const existing = Object.values(w)
    .filter((e): e is Section => e.kind === 'section' && e.listId === listId)
    .sort((a, b) => a.order - b.order)[0]
  if (existing) return existing.id
  const primary = defaultSectionId(listId)
  const secId = w[primary] ? v5('default-section:' + seedId, listId) : primary
  const order = Math.max(0, ...Object.values(w).map((r) => r.order)) + 1
  w[secId] = sectionSchema.strict().parse({
    id: secId,
    kind: 'section',
    listId,
    title: '事项',
    order,
  })
  return secId
}

export function execute(
  current: Workspace,
  cmd: Command,
  undo?: Delta[],
): Workspace {
  if (cmd.action === 'batch') {
    if (!cmd.commands?.length) throw new DomainError('没有可执行的批量操作')
    const batch = startBatch(current)
    for (const command of cmd.commands) batch.apply(command)
    return batch.finish()
  }
  return executeItem(current, cmd, undo)
}

export function startBatch(initial: Workspace) {
  const deferred = new Set<string>()
  let current = initial
  return {
    apply(command: Command) {
      const next = executeItem(current, command, undefined, (task) => {
        if (command.action === 'create' && command.completed) deferred.add(task.id)
        return deferred.has(task.id)
      })
      current = next
      return current
    },
    finish() {
      if (!deferred.size) return current
      const result = { ...current }
      for (const id of deferred) {
        const task = result[id]
        if (task?.kind !== 'task' || !task.repeat || !progress(result, task).complete) continue
        nextOccurrence(result, task)
        indices.delete(result)
      }
      return result
    },
  }
}

function executeItem(
  current: Workspace,
  cmd: Command,
  undo?: Delta[],
  deferOccurrence?: (task: Task) => boolean,
): Workspace {
  let w = { ...current }
  const row = w[cmd.id],
    v = { ...cmd.values }
  if (
    ['kind', 'id', 'inbox', 'done', 'anchor', 'previousId'].some((k) => k in v)
  )
    throw new DomainError('字段不可直接修改')
  if (cmd.completed !== undefined && cmd.action !== 'toggle' &&
      !(cmd.action === 'create' && cmd.kind === 'task'))
    throw new DomainError('只有创建事项和 toggle 支持 completed', 400, 'completed')
  if (cmd.action === 'undo') {
    if (!undo) throw new DomainError('找不到可撤销操作', 404)
    checkGuards(
      w,
      guardsFor(
        undo.map((d) => ({ id: d.id, before: d.after, after: d.before })),
      ),
    )
    w = applyDelta(w, undo, true)
  } else if (cmd.action === 'create') {
    if (row) throw new DomainError('标识已存在', 409)
    const common = {
      id: cmd.id,
      order: Math.max(0, ...Object.values(w).map((r) => r.order)) + 1,
      ...v,
    }
    if (cmd.kind === 'list') {
      w[cmd.id] = listSchema
        .strict()
        .parse({ ...common, kind: 'list', inbox: false })
      ensureListSection(w, cmd.id, cmd.id)
    }
    if (cmd.kind === 'section')
      w[cmd.id] = sectionSchema.strict().parse({ ...common, kind: 'section' })
    if (cmd.kind === 'task') {
      const p = typeof v.parentId === 'string' ? w[v.parentId] : undefined
      const targetListId = p?.kind === 'task' ? p.listId : typeof v.listId === 'string' ? v.listId : ''
      const explicitSection = p?.kind === 'task' ? p.sectionId : v.sectionId
      const resolvedSectionId =
        explicitSection === undefined || explicitSection === null
          ? w[targetListId]?.kind === 'list'
            ? ensureListSection(w, targetListId, cmd.id)
            : null
          : explicitSection
      w[cmd.id] = taskSchema.strict().parse({
        parentId: null,
        notes: '',
        due: null,
        time: null,
        zone: 'UTC',
        remindAt: null,
        location: '',
        tags: [],
        priority: 'none',
        repeat: null,
        done: cmd.completed ?? false,
        anchor: null,
        previousId: null,
        ...common,
        ...(p?.kind === 'task'
          ? { listId: p.listId }
          : {}),
        sectionId: resolvedSectionId,
        kind: 'task',
      })
    }
  } else {
    if (!row) throw new DomainError('事项或列表已被移除', 404, 'id')
    if (cmd.action === 'remove') {
      if (row.kind === 'list' && row.inbox)
        throw new DomainError('收件箱需要保留')
      if (row.kind === 'task') for (const t of subtree(w, row)) delete w[t.id]
      if (row.kind === 'list')
        for (const e of Object.values(w)) {
          if (e.kind !== 'list' && e.listId === row.id) delete w[e.id]
        }
      if (row.kind === 'section')
        for (const e of Object.values(w)) {
          if (e.kind === 'task' && e.sectionId === row.id) delete w[e.id]
        }
      delete w[row.id]
    } else if (cmd.action === 'edit') {
      if (row.kind === 'list')
        w[row.id] = listSchema.strict().parse({ ...row, ...v })
      if (row.kind === 'section') {
        const next = sectionSchema.strict().parse({ ...row, ...v })
        w[row.id] = next
        if (next.listId !== row.listId) {
          for (const e of Object.values(w)) {
            if (e.kind === 'task' && e.sectionId === row.id) {
              w[e.id] = { ...e, listId: next.listId }
            }
          }
        }
      }
      if (row.kind === 'task') {
        const p = typeof v.parentId === 'string' ? w[v.parentId] : undefined
        if (p?.kind === 'task') {
          v.listId = p.listId
          v.sectionId = p.sectionId
        }
        const next = taskSchema.strict().parse({ ...row, ...v })
        if (
          (next.sectionId === null || (v.listId !== undefined && v.listId !== row.listId && v.sectionId === undefined)) &&
          w[next.listId]?.kind === 'list'
        ) {
          next.sectionId = ensureListSection(w, next.listId, row.id)
        }
        if (
          ('due' in v && v.due !== row.due) ||
          ('repeat' in v && v.repeat !== row.repeat)
        )
          next.anchor = null
        const descendants = subtree(w, row).slice(1)
        w[row.id] = next
        for (const t of descendants)
          w[t.id] = { ...t, listId: next.listId, sectionId: next.sectionId }
      }
    } else if (cmd.action === 'skip') {
      if (row.kind !== 'task' || !row.repeat || progress(w, row).complete)
        throw new DomainError('只能跳过尚未完成的重复事项')
      if (Object.values(w).some(item => item.kind === 'task' && item.previousId === row.id))
        throw new DomainError('此事项已有下一期，请在下一期执行跳过操作')
      nextOccurrence(w, row, true)
    } else if (cmd.action === 'toggle') {
      if (row.kind !== 'task') throw new DomainError('只能设置事项的完成状态', 400, 'id')
      if (typeof cmd.completed !== 'boolean')
        throw new DomainError('请选择事项完成状态', 400, 'completed')
      const tree = subtree(w, row)
      for (const t of tree) w[t.id] = { ...t, done: cmd.completed }
    }
  }
  indices.delete(w)
  validateWorkspace(w)
  if (cmd.action !== 'undo') {
    const completed = Object.values(w).filter(
      (t): t is Task =>
        t.kind === 'task' &&
        !!t.repeat &&
        (current[t.id]?.kind === 'task'
          ? !progress(current, current[t.id] as Task).complete
          : cmd.action === 'create' && t.id === cmd.id && cmd.completed === true) &&
        progress(w, t).complete,
    )
    for (const t of completed) {
      if (deferOccurrence?.(t)) continue
      nextOccurrence(w, t)
      indices.delete(w)
    }
  }
  return w
}
export function prepare(
  w: Workspace,
  input: Input,
  base: number,
  undo?: Delta[],
) {
  const command = commandSchema.parse(input),
    result = execute(w, command, undo),
    changes = diff(w, result)
  const mutation: Mutation = {
    opId: crypto.randomUUID(),
    base,
    command,
    guards: guardsFor(changes),
  }
  return { mutation, result, changes }
}
