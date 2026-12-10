import { randomUUID } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import type { DB } from './store.ts'
import { head, mutate, receipt, workspace } from './store.ts'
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
  progress,
  subtree,
  today,
  zoneSchema,
} from '../shared/model.ts'
import type { Task, Workspace } from '../shared/model.ts'

const id = z.string().uuid()
const toolResult = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data) }],
})
function describe(w: Workspace, t: Task) {
  const summary = progress(w, t),
    list = w[t.listId],
    section = t.sectionId ? w[t.sectionId] : null
  return {
    ...t,
    done: summary.complete,
    progress: summary,
    listTitle: list?.kind === 'list' ? list.title : null,
    sectionTitle: section?.kind === 'section' ? section.title : null,
    path: ancestors(w, t).map((p) => p.title),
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
      const server = new McpServer({ name: 'MinTODO', version: '0.1.0' })
      server.registerTool(
        'lists',
        {
          description: 'List all lists and their sections, including stable IDs.',
        },
        async () =>
          toolResult(
            entries(workspace(db, uid)).filter((e) => e.kind !== 'task'),
          ),
      )
      server.registerTool(
        'search_tasks',
        {
          description:
            'Search tasks by text, date, date range, overdue status, tag, list, section and completion. Time zone is used for today.',
          inputSchema: {
            text: z.string().optional(),
            tag: z.string().optional(),
            listId: id.optional(),
            sectionId: id.optional(),
            view: z
              .enum(['all', 'today', 'scheduled', 'completed'])
              .default('all'),
            zone: zoneSchema.default('UTC'),
            due: dateSchema.optional(),
            dueBefore: dateSchema.optional(),
            dueAfter: dateSchema.optional(),
            overdue: z.boolean().optional(),
            minPercent: z.number().min(0).max(100).optional(),
            maxPercent: z.number().min(0).max(100).optional(),
            offset: z.number().int().nonnegative().default(0),
            limit: z.number().int().min(1).max(200).default(50),
          },
        },
        async (b) => {
          const w = workspace(db, uid),
            now = today(b.zone)
          const tasks = entries(w)
            .filter((e): e is Task => e.kind === 'task')
            .map((t) => describe(w, t))
            .filter((t) => {
              const date = calendarDue(t, b.zone)
              const overdueNow = !t.progress.complete && isOverdue(t, b.zone, now)
              return (
                (!b.text ||
                  [t.title, t.notes, t.location, ...t.tags]
                    .join(' ')
                    .toLowerCase()
                    .includes(b.text.toLowerCase())) &&
                (!b.tag || t.tags.includes(b.tag)) &&
                (!b.listId || t.listId === b.listId) &&
                (!b.sectionId || t.sectionId === b.sectionId) &&
                (!b.due || date === b.due) &&
                (!b.dueBefore || (!!date && date <= b.dueBefore)) &&
                (!b.dueAfter || (!!date && date >= b.dueAfter)) &&
                (b.overdue === undefined || overdueNow === b.overdue) &&
                t.progress.percent >= (b.minPercent ?? 0) &&
                t.progress.percent <= (b.maxPercent ?? 100) &&
                (b.view === 'all' ||
                  (b.view === 'completed'
                    ? t.progress.complete
                    : !t.progress.complete &&
                      !!date &&
                      (b.view === 'scheduled' || date <= now)))
              )
            })
          return toolResult({
            total: tasks.length,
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
          inputSchema: { id },
        },
        async (b) => {
          const w = workspace(db, uid),
            t = w[b.id]
          if (t?.kind !== 'task') throw new Error('找不到事项')
          return toolResult(subtree(w, t).map((item) => describe(w, item)))
        },
      )
      if (scope === 'write')
        server.registerTool(
          'change_item',
          {
            description:
              'Create, edit, remove or toggle a task, list or section. Supply a stable operationId (UUID) for idempotent retries. For create, id may be omitted to auto-generate a UUID. Task creation requires title and listId or parentId. Edit parentId/listId/sectionId to move, order to sort. Null clears optional values. Toggle sets completed on the subtree.',
            inputSchema: {
              operationId: id.optional(),
              baseCursor: z.number().int().nonnegative().optional(),
              action: z.enum(['create', 'edit', 'remove', 'toggle']),
              kind: z.enum(['task', 'list', 'section']).default('task'),
              id: id.optional(),
              completed: z.boolean().optional(),
              values: z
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
                  repeat: z.enum(['day', 'week', 'month']).nullable(),
                })
                .partial()
                .strict()
                .default({}),
            },
          },
          async ({ operationId, baseCursor, id: itemId, ...input }) => {
            const resolvedId =
              itemId ?? (input.action === 'create' ? randomUUID() : undefined)
            if (!resolvedId) throw new DomainError('请提供目标 ID')
            const opId = operationId ?? randomUUID()
            const command = commandSchema.parse({ ...input, id: resolvedId }),
              cursor = head(db, uid)
            const saved = receipt(db, uid, opId)
            const formatOutcome = (res: { cursor: number }) => {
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
            }
            if (saved)
              return formatOutcome(
                mutate(db, uid, {
                  opId,
                  base: cursor,
                  guards: [],
                  command,
                }),
              )
            if (baseCursor !== undefined && baseCursor !== cursor)
              throw new Error('工作区已更新，请重新读取后提交')
            const { mutation } = prepare(workspace(db, uid), command, cursor)
            return formatOutcome(mutate(db, uid, { ...mutation, opId }))
          },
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
