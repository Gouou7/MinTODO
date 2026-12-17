import { randomUUID } from 'node:crypto'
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
  workspace,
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
  today,
  zoneSchema,
} from '../../shared/model.ts'
import type { Command, Entity, Task, Workspace } from '../../shared/model.ts'

export const idSchema = z.string().uuid()

export const valuesSchema = z
  .object({
    title: z.string(),
    notes: z.string(),
    listId: idSchema,
    sectionId: idSchema.nullable(),
    parentId: idSchema.nullable(),
    order: z.number(),
    due: dateSchema.nullable().describe('YYYY-MM-DD'),
    time: z.string().nullable().describe('HH:mm'),
    zone: zoneSchema,
    remindAt: z.string().datetime().nullable(),
    location: z.string(),
    tags: z.array(z.string()),
    priority: prioritySchema,
    repeat: repeatSchema.nullable(),
  })
  .partial()
  .strict()
  .default({})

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

export function summarizeLists(w: Workspace) {
  const openByList = new Map<string, number>()
  const totalByList = new Map<string, number>()
  const openBySection = new Map<string, number>()
  const totalBySection = new Map<string, number>()

  for (const e of Object.values(w)) {
    if (e.kind !== 'task') continue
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
) {
  const w = workspace(db, uid)
  const times = completionTimes(db, uid)
  const zone = resolveZone(db, uid, w, requestedZone)
  const now = today(zone)
  const end = Temporal.PlainDate.from(now).add({ days }).toString()
  const overdue: ReturnType<typeof describe>[] = []
  const dueToday: ReturnType<typeof describe>[] = []
  const upcoming: ReturnType<typeof describe>[] = []

  for (const e of entries(w)) {
    if (e.kind !== 'task') continue
    const summary = progress(w, e)
    if (summary.complete) continue
    const date = calendarDue(e, zone)
    if (!date) continue
    if (isOverdue(e, zone, now)) {
      overdue.push(describe(w, e, includeNotes, times))
    } else if (date === now) {
      dueToday.push(describe(w, e, includeNotes, times))
    } else if (date > now && date <= end) {
      upcoming.push(describe(w, e, includeNotes, times))
    }
  }

  const lists = summarizeLists(w)
    .filter((e) => e.kind === 'list')
    .map((e) => ({
      id: e.id,
      title: e.title,
      openTaskCount: e.openTaskCount,
      totalTaskCount: e.totalTaskCount,
    }))

  return {
    zone,
    today: now,
    cursor: head(db, uid),
    overdue,
    dueToday,
    upcoming,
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
    const effSectionId =
      parentEntity?.kind === 'task'
        ? parentEntity.sectionId
        : 'sectionId' in values
          ? (values.sectionId as string | null)
          : existing?.kind === 'task'
            ? existing.sectionId
            : anchorTask.sectionId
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

export function executeMutation(
  db: DB,
  uid: string,
  command: Command,
  operationId: string | undefined,
  baseCursor: number | undefined,
) {
  const opId = operationId ?? randomUUID()
  const cursor = head(db, uid)
  const saved = receipt(db, uid, opId)
  if (saved) {
    return {
      opId,
      res: mutateAndNotify(db, uid, {
        opId,
        base: cursor,
        guards: [],
        command,
      }),
    }
  }
  if (baseCursor !== undefined && baseCursor !== cursor)
    throw new DomainError('工作区已更新，请重新读取后提交', 409)
  if (command.action === 'undo') {
    return {
      opId,
      res: mutateAndNotify(db, uid, {
        opId,
        base: cursor,
        guards: [],
        command,
      }),
    }
  }
  const { mutation } = prepare(workspace(db, uid), command, cursor)
  return {
    opId,
    res: mutateAndNotify(db, uid, { ...mutation, opId }),
  }
}
