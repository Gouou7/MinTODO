import { attachmentCounts } from '../attachments.ts'
import { createHash, randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { v5 } from 'uuid'
import { z } from 'zod'
import type { DB } from '../store.ts'
import {
  completionTimes,
  head,
  mutateAndNotify,
  preferences,
  receipt,
  revisionResult,
  workspace,
  workspaceBeforeRevision,
} from '../store.ts'
import type { CompletionTimes } from '../../shared/completions.ts'
import {
  ancestors,
  calendarDue,
  dateSchema,
  DomainError,
  entries,
  isOverdue,
  prepare,
  prioritySchema,
  progress,
  repeatSchema,
  tagsSchema,
  today,
  zoneSchema,
} from '../../shared/model.ts'
import type { Command, Delta, Entity, Guard, Task, Workspace } from '../../shared/model.ts'

export const idSchema = z.string().uuid()
const reminderFormat = '请提供带时区的 ISO 8601 时间，例如 2026-12-19T13:30:00+08:00 或 2026-12-19T05:30:00Z'

export const itemValues = {
    title: z.string(),
    notes: z.string(),
    listId: idSchema,
    sectionId: idSchema.nullable(),
    parentId: idSchema.nullable(),
    order: z.number(),
    due: dateSchema.nullable().describe('YYYY-MM-DD'),
    time: z.string().nullable().describe('Local due time (HH:mm) in the task zone. Requires due.'),
    zone: zoneSchema.describe('Time zone of the due date and time, such as Asia/Shanghai.'),
    remindAt: z.string()
      .datetime({ offset: true, message: reminderFormat })
      .refine((value) => Number.isFinite(Date.parse(value)), reminderFormat)
      .nullable()
      .describe('Absolute reminder instant in ISO 8601 with Z or an offset (+08:00); null clears it.'),
    location: z.string(),
    tags: z.array(z.string()).describe('Replace the entire tag list. Use [] to clear it.'),
    addTags: tagsSchema.describe('Add tags to an existing task without replacing its tags.'),
    removeTags: tagsSchema.describe('Remove selected tags from an existing task.'),
    priority: prioritySchema,
    repeat: repeatSchema.nullable(),
}

export const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

export const toolResult = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  ...(typeof data === 'object' && data !== null && !Array.isArray(data)
    ? { structuredContent: data as Record<string, unknown> }
    : {}),
})

export function deterministicId(
  operationId: string | undefined,
  salt: string,
) {
  return operationId ? v5(salt, operationId) : randomUUID()
}

export function resolveZone(
  db: DB,
  uid: string,
  w: Workspace,
  requested?: string,
) {
  if (requested) return requested
  const prefZone = preferences(db, uid).timeZone
  if (prefZone) return prefZone
  const counts = new Map<string, number>()
  for (const e of Object.values(w)) {
    if (e.kind === 'task' && e.zone && e.zone !== 'UTC') {
      counts.set(e.zone, (counts.get(e.zone) ?? 0) + 1)
    }
  }
  let best = 'UTC'
  let max = 0
  for (const [zName, count] of counts) {
    if (count > max) {
      best = zName
      max = count
    }
  }
  return best
}

export function completionDateInZone(
  completedAt: string | null,
  zone: string,
): string | null {
  if (!completedAt) return null
  try {
    return Temporal.Instant.from(completedAt)
      .toZonedDateTimeISO(zone)
      .toPlainDate()
      .toString()
  } catch {
    return null
  }
}

export function describe(
  w: Workspace,
  t: Task,
  includeNotes = true,
  times?: CompletionTimes,
) {
  const summary = progress(w, t),
    list = w[t.listId],
    section = t.sectionId ? w[t.sectionId] : null
  const base = {
    ...t,
    remindAtLocal: t.remindAt
      ? Temporal.Instant.from(t.remindAt).toZonedDateTimeISO(t.zone).toString({ smallestUnit: 'millisecond' })
      : null,
    done: summary.complete,
    completedAt: summary.complete ? (times?.[t.id] ?? null) : null,
    progress: summary,
    listTitle: list?.kind === 'list' ? list.title : null,
    sectionTitle: section?.kind === 'section' ? section.title : null,
    path: ancestors(w, t).map((p) => p.title),
  }
  if (!includeNotes) {
    const { notes: _notes, ...compact } = base
    return compact
  }
  return base
}

export const detailSchema = z.enum(['full', 'compact']).default('full')
export type TaskDetail = z.infer<typeof detailSchema>

export function describeForRead(w: Workspace, task: Task, detail: TaskDetail, includeNotes: boolean, times?: CompletionTimes) {
  if (detail === 'full') return describe(w, task, includeNotes, times)
  const { id, title, listId, sectionId, due, time, zone, priority, tags } = task
  const { complete: done, percent } = progress(w, task)
  return {
    id, title,
    listTitle: w[listId]?.title ?? null,
    sectionTitle: sectionId ? w[sectionId]?.title ?? null : null,
    path: ancestors(w, task).map((parent) => parent.title),
    done, percent, due, time, zone, priority, tags,
  }
}

export const taskFilterShape = {
  listId: idSchema.optional(),
  sectionId: idSchema.optional(),
  tag: z.string().optional(),
  excludeListIds: z.array(idSchema).optional(),
  excludeSectionIds: z.array(idSchema).optional(),
  excludeTags: z.array(z.string()).optional(),
}
const taskFilterSchema = z.object(taskFilterShape)
type TaskFilter = z.infer<typeof taskFilterSchema>

export function taskMatcher(filter: TaskFilter = {}) {
  const lists = new Set(filter.excludeListIds)
  const sections = new Set(filter.excludeSectionIds)
  const tags = new Set(filter.excludeTags)
  return (task: Task) =>
    (!filter.listId || task.listId === filter.listId) &&
    (!filter.sectionId || task.sectionId === filter.sectionId) &&
    (!filter.tag || task.tags.includes(filter.tag)) &&
    !lists.has(task.listId) &&
    (!task.sectionId || !sections.has(task.sectionId)) &&
    !task.tags.some((tag) => tags.has(tag))
}

export function summarizeLists(w: Workspace, matches?: (task: Task) => boolean) {
  const openByList = new Map<string, number>()
  const totalByList = new Map<string, number>()
  const openBySection = new Map<string, number>()
  const totalBySection = new Map<string, number>()

  for (const e of Object.values(w)) {
    if (e.kind !== 'task' || (matches && !matches(e))) continue
    const done = progress(w, e).complete
    totalByList.set(e.listId, (totalByList.get(e.listId) ?? 0) + 1)
    if (!done) openByList.set(e.listId, (openByList.get(e.listId) ?? 0) + 1)
    if (e.sectionId) {
      totalBySection.set(
        e.sectionId,
        (totalBySection.get(e.sectionId) ?? 0) + 1,
      )
      if (!done)
        openBySection.set(
          e.sectionId,
          (openBySection.get(e.sectionId) ?? 0) + 1,
        )
    }
  }

  return entries(w)
    .filter((e) => e.kind !== 'task')
    .map((e) => ({
      ...e,
      openTaskCount:
        e.kind === 'list'
          ? (openByList.get(e.id) ?? 0)
          : (openBySection.get(e.id) ?? 0),
      totalTaskCount:
        e.kind === 'list'
          ? (totalByList.get(e.id) ?? 0)
          : (totalBySection.get(e.id) ?? 0),
    }))
}

export function buildAgenda(
  db: DB,
  uid: string,
  requestedZone: string | undefined,
  days: number,
  includeNotes: boolean,
  detail: TaskDetail = 'full',
  filter: TaskFilter = {},
) {
  const w = workspace(db, uid)
  const matches = taskMatcher(filter)
  const zone = resolveZone(db, uid, w, requestedZone)
  const now = today(zone)
  const end = Temporal.PlainDate.from(now).add({ days }).toString()
  const overdue: Task[] = []
  const dueToday: Task[] = []
  const upcoming: Task[] = []

  for (const e of entries(w)) {
    if (e.kind !== 'task' || !matches(e)) continue
    const summary = progress(w, e)
    if (summary.complete) continue
    const date = calendarDue(e, zone)
    if (!date) continue
    if (isOverdue(e, zone, now)) {
      overdue.push(e)
    } else if (date === now) {
      dueToday.push(e)
    } else if (date > now && date <= end) {
      upcoming.push(e)
    }
  }

  const lists = summarizeLists(w, matches)
    .filter((e) => e.kind === 'list')
    .filter((e) => (!filter.listId || e.id === filter.listId) && !filter.excludeListIds?.includes(e.id))
    .map((e) => ({
      id: e.id,
      title: e.title,
      openTaskCount: e.openTaskCount,
      totalTaskCount: e.totalTaskCount,
    }))

  const counts = attachmentCounts(db, uid)
  const format = (task: Task) => ({
    ...describeForRead(w, task, detail, includeNotes),
    ...(counts.has(task.id) ? { imageCount: counts.get(task.id) } : {}),
  })
  return {
    zone,
    today: now,
    cursor: head(db, uid),
    overdue: overdue.map(format),
    dueToday: dueToday.map(format),
    upcoming: upcoming.map(format),
    lists,
  }
}

export function computeRelativeOrder(
  w: Workspace,
  kind: 'task' | 'list' | 'section',
  targetId: string,
  values: Record<string, unknown>,
  beforeId?: string,
  afterId?: string,
  legacy = false,
): number | undefined {
  if (!beforeId && !afterId) return undefined
  if (beforeId && afterId) {
    throw new DomainError('不能同时指定 beforeId 和 afterId')
  }
  if (values.order !== undefined) {
    throw new DomainError('不能同时指定 order 与 beforeId/afterId')
  }
  const anchorId = (beforeId ?? afterId)!
  if (anchorId === targetId) {
    throw new DomainError('参考排序目标不能是当前事项自身')
  }
  const anchor = w[anchorId]
  if (!anchor || anchor.kind !== kind) {
    throw new DomainError('参考排序目标不存在或类型不匹配', 404)
  }

  const existing = w[targetId]
  let siblings: Entity[]
  if (kind === 'list') {
    siblings = entries(w).filter((e) => e.kind === 'list' && e.id !== targetId)
  } else if (kind === 'section') {
    if (anchor.kind !== 'section') {
      throw new DomainError('参考排序目标不存在或类型不匹配', 404)
    }
    const listId =
      (values.listId as string | undefined) ??
      (existing?.kind === 'section' ? existing.listId : undefined)
    if (listId && listId !== anchor.listId) {
      throw new DomainError('参考分区必须与目标分区在同一列表内')
    }
    siblings = entries(w).filter(
      (e) =>
        e.kind === 'section' &&
        e.listId === anchor.listId &&
        e.id !== targetId,
    )
  } else {
    const anchorTask = anchor as Task
    const parentVal =
      'parentId' in values
        ? (values.parentId as string | null)
        : existing?.kind === 'task'
          ? existing.parentId
          : null
    const parentEntity = parentVal ? w[parentVal] : null
    const effListId =
      parentEntity?.kind === 'task'
        ? parentEntity.listId
        : ((values.listId as string | undefined) ??
          (existing?.kind === 'task' ? existing.listId : anchorTask.listId))
    let effSectionId =
      parentEntity?.kind === 'task'
        ? parentEntity.sectionId
        : 'sectionId' in values
          ? (values.sectionId as string | null)
          : existing?.kind === 'task'
            ? existing.sectionId
            : anchorTask.sectionId
    if (!legacy && parentEntity?.kind !== 'task' &&
        (effSectionId === null || (!('sectionId' in values) &&
          (existing?.kind !== 'task' || existing.listId !== effListId)))) {
      effSectionId = entries(w).find((e) => e.kind === 'section' && e.listId === effListId)?.id ?? null
    }
    if (
      effListId !== anchorTask.listId ||
      effSectionId !== anchorTask.sectionId ||
      parentVal !== anchorTask.parentId
    ) {
      throw new DomainError('参考排序目标必须位于同一列表、分区和父事项下')
    }
    siblings = entries(w).filter(
      (e) =>
        e.kind === 'task' &&
        e.listId === anchorTask.listId &&
        e.sectionId === anchorTask.sectionId &&
        e.parentId === anchorTask.parentId &&
        e.id !== targetId,
    )
  }

  const idx = siblings.findIndex((e) => e.id === anchorId)
  if (idx < 0) throw new DomainError('参考排序目标不存在', 404)
  if (beforeId) {
    const prev = siblings[idx - 1]
    if (!prev) return anchor.order - 1
    const mid = (prev.order + anchor.order) / 2
    return mid === prev.order || mid === anchor.order
      ? anchor.order - 0.0001
      : mid
  }
  const next = siblings[idx + 1]
  if (!next) return anchor.order + 1
  const mid = (anchor.order + next.order) / 2
  return mid === anchor.order || mid === next.order
    ? anchor.order + 0.0001
    : mid
}

function sortJsonKeys(_key: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}

export function commitMcpMutation<T extends { operationId?: string; baseCursor?: number }>(
  db: DB,
  uid: string,
  tool: string,
  request: T,
  resolve: (state: Workspace, legacy: boolean, operationId: string) => {
    command: Command
    guards?: Guard[]
    build: (state: Workspace, times: CompletionTimes, changes: Delta[]) => Record<string, unknown>
  },
) {
  const { operationId: requestedId, baseCursor, ...args } = request
  const operationId = requestedId ?? randomUUID()
  const signature = createHash('sha256').update(JSON.stringify({ tool, ...args }, sortJsonKeys)).digest('hex')
  const saved = requestedId && receipt(db, uid, requestedId)
  if (saved) {
    const response = revisionResult(String(saved.request), signature)
    if (response) return toolResult({ cursor: Number(saved.seq), operationId, ...response })
  }
  const cursor = head(db, uid)
  if (!saved && baseCursor !== undefined && baseCursor !== cursor)
    throw new DomainError('工作区已更新，请重新读取后提交', 409, 'baseCursor')
  const current = workspace(db, uid)
  const initial = saved ? workspaceBeforeRevision(db, uid, Number(saved.seq), current) ?? current : current
  const { command, guards, build } = resolve(initial, Boolean(saved), operationId)
  const mutation = {
    opId: operationId,
    base: cursor,
    guards: saved || command.action === 'undo' ? [] : (guards ?? prepare(current, command, cursor).mutation.guards),
    command,
  }
  const result = mutateAndNotify(db, uid, mutation, { signature, build })
  const response = result.response ?? build(current, completionTimes(db, uid), [])
  return toolResult({ cursor: result.cursor, operationId, ...response })
}
