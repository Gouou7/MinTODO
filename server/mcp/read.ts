import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { DB } from '../store.ts'
import {
  changesSince,
  completionTimes,
  head,
  preferences,
  trash,
  workspace,
} from '../store.ts'
import {
  calendarDue,
  dateSchema,
  DomainError,
  entries,
  isOverdue,
  priorityRank,
  prioritySchema,
  progress,
  repeatSchema,
  subtree,
  today,
  zoneSchema,
} from '../../shared/model.ts'
import type { Task } from '../../shared/model.ts'
import {
  buildAgenda,
  completionDateInZone,
  describeForRead,
  detailSchema,
  idSchema,
  readOnlyAnnotations,
  resolveZone,
  summarizeLists,
  taskFilterShape,
  taskMatcher,
  toolResult,
} from './helpers.ts'

export function registerReadTools(server: McpServer, db: DB, uid: string) {
  server.registerTool(
    'lists',
    {
      description:
        'List lists and sections in sort order. List counts include all sections; parents and children each count as a task. Use grouped format to nest sections under their lists. Order values are sort weights, not consecutive positions.',
      annotations: readOnlyAnnotations,
      inputSchema: { format: z.enum(['flat', 'grouped']).default('flat') },
    },
    async ({ format }) => {
      const items = summarizeLists(workspace(db, uid))
      if (format === 'flat') return toolResult(items)
      const sectionsByList = new Map<string, typeof items>()
      for (const item of items) {
        if (item.kind !== 'section') continue
        const sections = sectionsByList.get(item.listId) ?? []
        sections.push(item)
        sectionsByList.set(item.listId, sections)
      }
      return toolResult({
        lists: items.filter((item) => item.kind === 'list')
          .map((item) => ({ ...item, sections: sectionsByList.get(item.id) ?? [] })),
      })
    },
  )

  server.registerTool(
    'search_tasks',
    {
      description:
        'Search tasks, including filters for list, section, tag, date and progress. Use view=open for all unfinished tasks, including undated tasks. Parent completion is calculated from its leaf tasks. Use detail=compact for summaries. If hasMore is true, pass nextOffset to read the next page.',
      annotations: readOnlyAnnotations,
      inputSchema: {
        text: z.string().optional(),
        ...taskFilterShape,
        priority: prioritySchema.optional(),
        parentId: idSchema.optional(),
        topLevelOnly: z.boolean().optional(),
        view: z
          .enum(['all', 'open', 'today', 'scheduled', 'completed'])
          .default('all'),
        zone: zoneSchema.optional(),
        due: dateSchema.optional(),
        dueBefore: dateSchema.optional(),
        dueAfter: dateSchema.optional(),
        hasDue: z.boolean().optional(),
        hasReminder: z.boolean().optional(),
        repeat: repeatSchema.optional(),
        overdue: z.boolean().optional(),
        completedAfter: dateSchema.optional().describe('YYYY-MM-DD in resolved time zone'),
        completedBefore: dateSchema.optional().describe('YYYY-MM-DD in resolved time zone'),
        minPercent: z.number().min(0).max(100).optional(),
        maxPercent: z.number().min(0).max(100).optional(),
        sort: z
          .enum(['order', 'due', 'priority', 'completedAt'])
          .default('order'),
        includeNotes: z.boolean().default(true),
        detail: detailSchema,
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(200).default(50),
      },
    },
    async (b) => {
      const w = workspace(db, uid),
        times = b.detail === 'full' || b.sort === 'completedAt' || b.completedAfter || b.completedBefore
          ? completionTimes(db, uid) : undefined,
        zone = resolveZone(db, uid, w, b.zone),
        now = today(zone)
      const matches = taskMatcher(b)
      const matched = entries(w)
        .filter((e): e is Task => e.kind === 'task')
        .filter(matches)
        .filter((t) => {
          const summary = progress(w, t)
          const date = calendarDue(t, zone)
          const overdueNow = b.overdue !== undefined && !summary.complete && isOverdue(t, zone, now)
          const compAt = summary.complete ? (times?.[t.id] ?? null) : null
          const compDate = b.completedAfter || b.completedBefore ? completionDateInZone(compAt, zone) : null
          return (
            (!b.text ||
              [t.title, t.notes, t.location, ...t.tags]
                .join(' ')
                .toLowerCase()
                .includes(b.text.toLowerCase())) &&
            (!b.priority || (t.priority ?? 'none') === b.priority) &&
            (!b.parentId || t.parentId === b.parentId) &&
            (!b.topLevelOnly || t.parentId === null) &&
            (!b.due || date === b.due) &&
            (!b.dueBefore || (!!date && date <= b.dueBefore)) &&
            (!b.dueAfter || (!!date && date >= b.dueAfter)) &&
            (b.hasDue === undefined || Boolean(date) === b.hasDue) &&
            (b.hasReminder === undefined || Boolean(t.remindAt) === b.hasReminder) &&
            (!b.repeat || t.repeat === b.repeat) &&
            (b.overdue === undefined || overdueNow === b.overdue) &&
            (!b.completedAfter || (!!compDate && compDate >= b.completedAfter)) &&
            (!b.completedBefore || (!!compDate && compDate <= b.completedBefore)) &&
            summary.percent >= (b.minPercent ?? 0) &&
            summary.percent <= (b.maxPercent ?? 100) &&
            (b.view === 'all' ||
              (b.view === 'completed'
                ? summary.complete
                : !summary.complete &&
                  (b.view === 'open' || (!!date && (b.view === 'scheduled' || date <= now)))))
          )
        })

      if (b.sort === 'due') {
        matched.sort((a, c) => {
          const da = calendarDue(a, zone) ?? '9999-99-99'
          const dc = calendarDue(c, zone) ?? '9999-99-99'
          return (
            da.localeCompare(dc) ||
            (a.time ?? '99:99').localeCompare(c.time ?? '99:99') ||
            a.order - c.order
          )
        })
      } else if (b.sort === 'priority') {
        matched.sort(
          (a, c) =>
            priorityRank[c.priority ?? 'none'] -
              priorityRank[a.priority ?? 'none'] || a.order - c.order,
        )
      } else if (b.sort === 'completedAt') {
        matched.sort((a, c) => {
          const ca = times?.[a.id] ?? ''
          const cc = times?.[c.id] ?? ''
          return cc.localeCompare(ca) || a.order - c.order
        })
      }

      const end = b.offset + b.limit
      const hasMore = end < matched.length
      return toolResult({
        total: matched.length,
        offset: b.offset,
        limit: b.limit,
        hasMore,
        nextOffset: hasMore ? end : null,
        zone,
        tasks: matched.slice(b.offset, end).map((t) => describeForRead(w, t, b.detail, b.includeNotes, times)),
        cursor: head(db, uid),
      })
    },
  )

  server.registerTool(
    'get_subtree',
    {
      description:
        'Read a task and all descendants. The full format includes leaf counts and completion timestamps; detail=compact returns planning fields.',
      annotations: readOnlyAnnotations,
      inputSchema: { id: idSchema, detail: detailSchema, includeNotes: z.boolean().default(true) },
    },
    async (b) => {
      const w = workspace(db, uid),
        times = b.detail === 'full' ? completionTimes(db, uid) : undefined,
        t = w[b.id]
      if (t?.kind !== 'task') throw new DomainError('找不到事项', 404)
      return toolResult({
        tasks: subtree(w, t).map((item) => describeForRead(w, item, b.detail, b.includeNotes, times)),
      })
    },
  )

  server.registerTool(
    'agenda',
    {
      description:
        'Get overdue, today, and upcoming tasks. Use detail=compact for planning. List counts use the same list, section and tag filters as the task groups, and include undated tasks.',
      annotations: readOnlyAnnotations,
      inputSchema: {
        zone: zoneSchema.optional(),
        days: z.number().int().min(1).max(90).default(7),
        includeNotes: z.boolean().default(false),
        detail: detailSchema,
        ...taskFilterShape,
      },
    },
    async (b) =>
      toolResult(buildAgenda(db, uid, b.zone, b.days, b.includeNotes, b.detail, b)),
  )

  server.registerTool(
    'changes_since',
    {
      description:
        'Fetch incremental workspace changes since a previous cursor, or a full snapshot when since is omitted or stale.',
      annotations: readOnlyAnnotations,
      inputSchema: {
        since: z.number().int().nonnegative().optional(),
        anchor: idSchema.optional(),
      },
    },
    async (b) => toolResult(changesSince(db, uid, b.since, b.anchor)),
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
}
