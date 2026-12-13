import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import type { DB } from './store.ts'
import {
  changesSince,
  head,
  mutateAndNotify,
  preferences,
  receipt,
  trash,
  trashEntry,
  workspace,
} from './store.ts'
import { appIdentity, isHttps } from './auth.ts'
import {
  ancestors,
  calendarDue,
  commandSchema,
  dateSchema,
  DomainError,
  entries,
  isOverdue,
  prepare,
  prioritySchema,
  progress,
  repeatSchema,
  subtree,
  today,
  zoneSchema,
} from '../shared/model.ts'
import type { Command, Task, Workspace } from '../shared/model.ts'

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version?: string }
const SERVER_VERSION = pkg.version ?? '0.1.0'

const id = z.string().uuid()
const valuesSchema = z
  .object({
    title: z.string(),
    notes: z.string(),
    listId: id,
    sectionId: id.nullable(),
    parentId: id.nullable(),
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

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

const toolResult = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  ...(typeof data === 'object' && data !== null && !Array.isArray(data)
    ? { structuredContent: data as Record<string, unknown> }
    : {}),
})

function resolveZone(db: DB, uid: string, w: Workspace, requested?: string) {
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

function describe(w: Workspace, t: Task, includeNotes = true) {
  const summary = progress(w, t),
    list = w[t.listId],
    section = t.sectionId ? w[t.sectionId] : null
  const base = {
    ...t,
    done: summary.complete,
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

function summarizeLists(w: Workspace) {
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
      totalBySection.set(e.sectionId, (totalBySection.get(e.sectionId) ?? 0) + 1)
      if (!done)
        openBySection.set(e.sectionId, (openBySection.get(e.sectionId) ?? 0) + 1)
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

function buildAgenda(
  db: DB,
  uid: string,
  requestedZone: string | undefined,
  days: number,
  includeNotes: boolean,
) {
  const w = workspace(db, uid)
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
      overdue.push(describe(w, e, includeNotes))
    } else if (date === now) {
      dueToday.push(describe(w, e, includeNotes))
    } else if (date > now && date <= end) {
      upcoming.push(describe(w, e, includeNotes))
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

function executeMutation(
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
    throw new Error('工作区已更新，请重新读取后提交')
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

export function mcpRoutes(app: FastifyInstance, db: DB) {
  app.addHook('onRequest', async (r) => {
    if (r.routeOptions.url !== '/mcp' || r.headers.origin === undefined) return
    const protocol = isHttps(r) ? 'https' : 'http'
    const origin = URL.parse(protocol + '://' + r.host)?.origin
    if (r.headers.origin !== origin)
      throw new DomainError('MCP 请求来源无效', 403)
  })
  app.post(
    '/mcp',
    { config: { rateLimit: { max: 240, timeWindow: '1 minute' } } },
    async (r, p) => {
      const { uid, scope } = appIdentity(db, r)
      const canWrite = scope === 'write' || scope === 'write_safe'
      const allowDelete = scope === 'write'
      const server = new McpServer({ name: 'MinTODO', version: SERVER_VERSION })

      server.registerTool(
        'lists',
        {
          description:
            'List all lists and their sections, including stable IDs and open/total task counts.',
          annotations: readOnlyAnnotations,
        },
        async () => toolResult(summarizeLists(workspace(db, uid))),
      )

      server.registerTool(
        'search_tasks',
        {
          description:
            'Search tasks by text, date, date range, overdue status, tag, list, section and completion. Defaults to the account time zone. Set includeNotes=false for compact output.',
          annotations: readOnlyAnnotations,
          inputSchema: {
            text: z.string().optional(),
            tag: z.string().optional(),
            priority: prioritySchema.optional(),
            listId: id.optional(),
            sectionId: id.optional(),
            view: z
              .enum(['all', 'today', 'scheduled', 'completed'])
              .default('all'),
            zone: zoneSchema.optional(),
            due: dateSchema.optional(),
            dueBefore: dateSchema.optional(),
            dueAfter: dateSchema.optional(),
            overdue: z.boolean().optional(),
            minPercent: z.number().min(0).max(100).optional(),
            maxPercent: z.number().min(0).max(100).optional(),
            includeNotes: z.boolean().default(true),
            offset: z.number().int().nonnegative().default(0),
            limit: z.number().int().min(1).max(200).default(50),
          },
        },
        async (b) => {
          const w = workspace(db, uid),
            zone = resolveZone(db, uid, w, b.zone),
            now = today(zone)
          const tasks = entries(w)
            .filter((e): e is Task => e.kind === 'task')
            .filter((t) => {
              const summary = progress(w, t)
              const date = calendarDue(t, zone)
              const overdueNow = !summary.complete && isOverdue(t, zone, now)
              return (
                (!b.text ||
                  [t.title, t.notes, t.location, ...t.tags]
                    .join(' ')
                    .toLowerCase()
                    .includes(b.text.toLowerCase())) &&
                (!b.tag || t.tags.includes(b.tag)) &&
                (!b.priority || (t.priority ?? 'none') === b.priority) &&
                (!b.listId || t.listId === b.listId) &&
                (!b.sectionId || t.sectionId === b.sectionId) &&
                (!b.due || date === b.due) &&
                (!b.dueBefore || (!!date && date <= b.dueBefore)) &&
                (!b.dueAfter || (!!date && date >= b.dueAfter)) &&
                (b.overdue === undefined || overdueNow === b.overdue) &&
                summary.percent >= (b.minPercent ?? 0) &&
                summary.percent <= (b.maxPercent ?? 100) &&
                (b.view === 'all' ||
                  (b.view === 'completed'
                    ? summary.complete
                    : !summary.complete &&
                      !!date &&
                      (b.view === 'scheduled' || date <= now)))
              )
            })
            .map((t) => describe(w, t, b.includeNotes))
          return toolResult({
            total: tasks.length,
            zone,
            tasks: tasks.slice(b.offset, b.offset + b.limit),
            cursor: head(db, uid),
          })
        },
      )

      server.registerTool(
        'get_subtree',
        {
          description:
            'Read a task and all descendants with leaf counts and progress.',
          annotations: readOnlyAnnotations,
          inputSchema: { id },
        },
        async (b) => {
          const w = workspace(db, uid),
            t = w[b.id]
          if (t?.kind !== 'task') throw new Error('找不到事项')
          return toolResult(subtree(w, t).map((item) => describe(w, item)))
        },
      )

      server.registerTool(
        'agenda',
        {
          description:
            'Get a structured overview of overdue tasks, tasks due today, upcoming tasks within N days, and list open counts.',
          annotations: readOnlyAnnotations,
          inputSchema: {
            zone: zoneSchema.optional(),
            days: z.number().int().min(1).max(90).default(7),
            includeNotes: z.boolean().default(false),
          },
        },
        async (b) =>
          toolResult(
            buildAgenda(db, uid, b.zone, b.days, b.includeNotes),
          ),
      )

      server.registerTool(
        'changes_since',
        {
          description:
            'Fetch incremental workspace changes since a previous cursor, or a full snapshot when since is omitted or stale.',
          annotations: readOnlyAnnotations,
          inputSchema: {
            since: z.number().int().nonnegative().optional(),
            anchor: id.optional(),
          },
        },
        async (b) =>
          toolResult(changesSince(db, uid, b.since, b.anchor)),
      )

      server.registerTool(
        'list_tags',
        {
          description:
            'List all tags currently used across tasks with open and total task counts, sorted by usage.',
          annotations: readOnlyAnnotations,
        },
        async () => {
          const w = workspace(db, uid)
          const counts = new Map<string, { open: number; total: number }>()
          for (const e of Object.values(w)) {
            if (e.kind !== 'task' || !e.tags.length) continue
            const complete = progress(w, e).complete
            for (const tag of e.tags) {
              const entry = counts.get(tag) ?? { open: 0, total: 0 }
              entry.total++
              if (!complete) entry.open++
              counts.set(tag, entry)
            }
          }
          const tags = [...counts.entries()]
            .map(([tag, c]) => ({
              tag,
              openTaskCount: c.open,
              totalTaskCount: c.total,
            }))
            .sort(
              (a, b) =>
                b.openTaskCount - a.openTaskCount ||
                b.totalTaskCount - a.totalTaskCount ||
                a.tag.localeCompare(b.tag),
            )
          return toolResult({ tags })
        },
      )

      server.registerTool(
        'list_templates',
        {
          description: 'List saved task templates available for this account.',
          annotations: readOnlyAnnotations,
        },
        async () =>
          toolResult({ templates: preferences(db, uid).templates ?? [] }),
      )

      server.registerTool(
        'list_trash',
        {
          description:
            'List deleted items retained in trash (recoverable within 30 days).',
          annotations: readOnlyAnnotations,
        },
        async () => toolResult({ items: trash(db, uid) }),
      )

      if (canWrite) {
        const singleActionSchema = allowDelete
          ? z.enum(['create', 'edit', 'remove', 'toggle', 'skip'])
          : z.enum(['create', 'edit', 'toggle', 'skip'])

        server.registerTool(
          'change_item',
          {
            description: allowDelete
              ? 'Create, edit, remove, toggle or skip a task, list or section. Supply a stable operationId (UUID) for idempotent retries. For create, id may be omitted to auto-generate a UUID. Task creation requires title and listId or parentId. Edit parentId/listId/sectionId to move, order to sort. Null clears optional values. Toggle sets completed on the subtree. Skip advances a recurring task without completing it.'
              : 'Create, edit, toggle or skip a task, list or section (delete is disabled for this token). Supply a stable operationId (UUID) for idempotent retries. For create, id may be omitted to auto-generate a UUID. Task creation requires title and listId or parentId. Edit parentId/listId/sectionId to move, order to sort. Null clears optional values. Toggle sets completed on the subtree. Skip advances a recurring task without completing it.',
            annotations: {
              readOnlyHint: false,
              destructiveHint: allowDelete,
              idempotentHint: false,
              openWorldHint: false,
            },
            inputSchema: {
              operationId: id.optional(),
              baseCursor: z.number().int().nonnegative().optional(),
              action: singleActionSchema,
              kind: z.enum(['task', 'list', 'section']).default('task'),
              id: id.optional(),
              completed: z.boolean().optional(),
              values: valuesSchema,
            },
          },
          async ({ operationId, baseCursor, id: itemId, ...input }) => {
            const resolvedId =
              itemId ?? (input.action === 'create' ? randomUUID() : undefined)
            if (!resolvedId) throw new DomainError('请提供目标 ID')
            let values = input.values
            if (
              input.action === 'create' &&
              input.kind === 'task' &&
              values.zone === undefined
            ) {
              values = { ...values, zone: resolveZone(db, uid, workspace(db, uid)) }
            }
            const command = commandSchema.parse({ ...input, values, id: resolvedId })
            const { opId, res } = executeMutation(
              db,
              uid,
              command,
              operationId,
              baseCursor,
            )
            const after = workspace(db, uid),
              entity = after[resolvedId]
            const nextOccurrence =
              command.action === 'toggle' && command.completed === true
                ? Object.values(after).find(
                    (e): e is Task =>
                      e.kind === 'task' && e.previousId === resolvedId,
                  )
                : undefined
            return toolResult({
              ...res,
              operationId: opId,
              id: resolvedId,
              ...(entity?.kind === 'task'
                ? { task: describe(after, entity) }
                : entity
                  ? { item: entity }
                  : {}),
              ...(nextOccurrence
                ? { nextOccurrenceId: nextOccurrence.id }
                : {}),
            })
          },
        )

        server.registerTool(
          'batch_items',
          {
            description: allowDelete
              ? 'Atomically apply 1 to 500 item commands (create, edit, remove, toggle, skip) in a single transaction. For hierarchical creates, supply client-generated UUIDs so child tasks can reference parentId.'
              : 'Atomically apply 1 to 500 item commands (create, edit, toggle, skip; delete disabled for this token) in a single transaction. For hierarchical creates, supply client-generated UUIDs so child tasks can reference parentId.',
            annotations: {
              readOnlyHint: false,
              destructiveHint: allowDelete,
              idempotentHint: false,
              openWorldHint: false,
            },
            inputSchema: {
              operationId: id.optional(),
              baseCursor: z.number().int().nonnegative().optional(),
              commands: z
                .array(
                  z.object({
                    action: singleActionSchema,
                    kind: z.enum(['task', 'list', 'section']).default('task'),
                    id: id.optional(),
                    completed: z.boolean().optional(),
                    values: valuesSchema,
                  }),
                )
                .min(1)
                .max(500),
            },
          },
          async ({ operationId, baseCursor, commands }) => {
            const needsZone = commands.some(
              (cmd) =>
                cmd.action === 'create' &&
                cmd.kind === 'task' &&
                cmd.values.zone === undefined,
            )
            const defaultZone = needsZone
              ? resolveZone(db, uid, workspace(db, uid))
              : undefined
            const resolvedCommands = commands.map((cmd) => {
              const resolvedId =
                cmd.id ?? (cmd.action === 'create' ? randomUUID() : undefined)
              if (!resolvedId) throw new DomainError('请为非创建操作提供目标 ID')
              const values =
                cmd.action === 'create' &&
                cmd.kind === 'task' &&
                cmd.values.zone === undefined &&
                defaultZone
                  ? { ...cmd.values, zone: defaultZone }
                  : cmd.values
              return { ...cmd, values, id: resolvedId }
            })
            const batchId = resolvedCommands[0].id
            const command = commandSchema.parse({
              action: 'batch',
              id: batchId,
              kind: 'task',
              values: {},
              commands: resolvedCommands,
            })
            const { opId, res } = executeMutation(
              db,
              uid,
              command,
              operationId,
              baseCursor,
            )
            return toolResult({
              ...res,
              operationId: opId,
              count: resolvedCommands.length,
              ids: resolvedCommands.map((c) => c.id),
            })
          },
        )

        server.registerTool(
          'create_from_template',
          {
            description:
              'Instantiate a saved task template into a list (and optional section) atomically.',
            annotations: {
              readOnlyHint: false,
              destructiveHint: false,
              idempotentHint: false,
              openWorldHint: false,
            },
            inputSchema: {
              operationId: id.optional(),
              baseCursor: z.number().int().nonnegative().optional(),
              templateId: id,
              listId: id,
              sectionId: id.nullable().optional(),
              startDate: dateSchema.optional(),
              zone: zoneSchema.optional(),
            },
          },
          async ({
            operationId,
            baseCursor,
            templateId,
            listId,
            sectionId,
            startDate,
            zone: requestedZone,
          }) => {
            const tpl = (preferences(db, uid).templates ?? []).find(
              (t) => t.id === templateId,
            )
            if (!tpl) throw new DomainError('找不到指定模板', 404)
            const w = workspace(db, uid)
            const zone = resolveZone(db, uid, w, requestedZone)
            const anchorDate = Temporal.PlainDate.from(startDate ?? today(zone))
            const ids = tpl.items.map(() => randomUUID())
            const commands = tpl.items.map((item, i) => ({
              action: 'create' as const,
              kind: 'task' as const,
              id: ids[i],
              values: {
                title: item.title,
                notes: item.notes,
                tags: item.tags,
                ...(item.priority ? { priority: item.priority } : {}),
                zone,
                listId,
                ...(item.parent === null && sectionId !== undefined
                  ? { sectionId }
                  : {}),
                parentId: item.parent === null ? null : ids[item.parent],
                due:
                  item.offset === null
                    ? null
                    : anchorDate.add({ days: item.offset }).toString(),
                time: item.time,
              },
            }))
            const command = commandSchema.parse({
              action: 'batch',
              id: ids[0],
              kind: 'task',
              values: {},
              commands,
            })
            const { opId, res } = executeMutation(
              db,
              uid,
              command,
              operationId,
              baseCursor,
            )
            return toolResult({
              ...res,
              operationId: opId,
              rootId: ids[0],
              ids,
              count: ids.length,
            })
          },
        )

        server.registerTool(
          'restore_trash',
          {
            description:
              'Restore a deleted item or subtree from trash using the op ID returned by list_trash.',
            annotations: {
              readOnlyHint: false,
              destructiveHint: false,
              idempotentHint: false,
              openWorldHint: false,
            },
            inputSchema: {
              operationId: id.optional(),
              baseCursor: z.number().int().nonnegative().optional(),
              targetOpId: id,
            },
          },
          async ({ operationId, baseCursor, targetOpId }) => {
            if (!trashEntry(db, uid, targetOpId))
              throw new DomainError('找不到可恢复的删除记录', 404)
            const command = commandSchema.parse({
              action: 'undo',
              id: targetOpId,
              target: targetOpId,
              kind: 'task',
              values: {},
            })
            const { opId, res } = executeMutation(
              db,
              uid,
              command,
              operationId,
              baseCursor,
            )
            return toolResult({
              ...res,
              operationId: opId,
              restoredOpId: targetOpId,
            })
          },
        )
      }

      if (allowDelete) {
        server.registerTool(
          'undo_operation',
          {
            description:
              'Undo a previously applied operation by its operationId (may remove newly created items if undoing a creation).',
            annotations: {
              readOnlyHint: false,
              destructiveHint: true,
              idempotentHint: false,
              openWorldHint: false,
            },
            inputSchema: {
              operationId: id.optional(),
              baseCursor: z.number().int().nonnegative().optional(),
              targetOpId: id,
            },
          },
          async ({ operationId, baseCursor, targetOpId }) => {
            const command = commandSchema.parse({
              action: 'undo',
              id: targetOpId,
              target: targetOpId,
              kind: 'task',
              values: {},
            })
            const { opId, res } = executeMutation(
              db,
              uid,
              command,
              operationId,
              baseCursor,
            )
            return toolResult({
              ...res,
              operationId: opId,
              undoneOpId: targetOpId,
            })
          },
        )
      }

      server.registerResource(
        'today',
        'mintodo://today',
        {
          title: '今日待办与逾期事项',
          description: '当前账号的今日到期与已逾期未完成事项快照',
          mimeType: 'application/json',
        },
        async (uri) => {
          const data = buildAgenda(db, uid, undefined, 1, false)
          return {
            contents: [
              {
                uri: uri.href,
                mimeType: 'application/json',
                text: JSON.stringify({
                  zone: data.zone,
                  today: data.today,
                  cursor: data.cursor,
                  overdue: data.overdue,
                  dueToday: data.dueToday,
                }),
              },
            ],
          }
        },
      )

      server.registerResource(
        'lists',
        'mintodo://lists',
        {
          title: '列表与分区',
          description: '当前账号的所有列表、分区及未完成任务统计',
          mimeType: 'application/json',
        },
        async (uri) => ({
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(summarizeLists(workspace(db, uid))),
            },
          ],
        }),
      )

      server.registerPrompt(
        'daily_plan',
        {
          title: '每日规划',
          description: '查看今日与逾期任务并制定当天的执行顺序',
          argsSchema: {
            zone: zoneSchema.optional(),
          },
        },
        ({ zone }) => ({
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `请调用 agenda 工具${zone ? `（时区 ${zone}）` : ''}查看我的逾期、今日和近期任务，帮我按优先级和依赖关系排出今天的执行计划，并标出可能需要改期或拆分的事项。`,
              },
            },
          ],
        }),
      )

      server.registerPrompt(
        'weekly_review',
        {
          title: '周回顾',
          description: '回顾已完成任务与逾期事项，整理下周计划',
          argsSchema: {
            zone: zoneSchema.optional(),
          },
        },
        ({ zone }) => ({
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `请结合 agenda${zone ? `（时区 ${zone}）` : ''} 和 search_tasks(view="completed", includeNotes=false) 帮我做一次周回顾：总结近期完成情况、列出积压逾期任务，并给出下周整理建议。`,
              },
            },
          ],
        }),
      )

      server.registerPrompt(
        'breakdown_tasks',
        {
          title: '拆解并批量创建任务',
          description: '将一段文本、会议纪要或计划拆解为层级待办并原子写入',
          argsSchema: {
            text: z.string().min(1),
            listTitle: z.string().optional(),
          },
        },
        ({ text, listTitle }) => ({
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `请先调用 lists 确认目标列表${listTitle ? `（优先匹配「${listTitle}」）` : ''}，再把以下内容拆解为清晰的父子任务结构（含合理截止日期与标签），向我确认或直接使用 batch_items 一次性创建：\n\n${text}`,
              },
            },
          ],
        }),
      )

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      await server.connect(transport)
      p.hijack()
      p.raw.once('close', () => {
        void server.close()
      })
      await transport.handleRequest(r.raw, p.raw, r.body)
    },
  )
  for (const method of ['GET', 'DELETE'] as const)
    app.route({
      method,
      url: '/mcp',
      handler: async (r, p) => {
        appIdentity(db, r)
        return p.header('allow', 'POST').code(405).send()
      },
    })
}
