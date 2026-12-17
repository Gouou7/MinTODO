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
  describe,
  idSchema,
  readOnlyAnnotations,
  resolveZone,
  summarizeLists,
  toolResult,
} from './helpers.ts'

export function registerReadTools(server: McpServer, db: DB, uid: string) {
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
        'Search tasks by text, date, date range, completion date range, overdue status, tag, priority, list, section, parent, repeat, reminder and completion. Defaults to the account time zone. Set includeNotes=false for compact output.',
      annotations: readOnlyAnnotations,
      inputSchema: {
        text: z.string().optional(),
        tag: z.string().optional(),
        priority: prioritySchema.optional(),
        listId: idSchema.optional(),
        sectionId: idSchema.optional(),
        parentId: idSchema.optional(),
        topLevelOnly: z.boolean().optional(),
        view: z
          .enum(['all', 'today', 'scheduled', 'completed'])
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
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(200).default(50),
      },
    },
    async (b) => {
      const w = workspace(db, uid),
        times = completionTimes(db, uid),
        zone = resolveZone(db, uid, w, b.zone),
        now = today(zone)
      const matched = entries(w)
        .filter((e): e is Task => e.kind === 'task')
        .filter((t) => {
          const summary = progress(w, t)
          const date = calendarDue(t, zone)
          const overdueNow = !summary.complete && isOverdue(t, zone, now)
          const compAt = summary.complete ? (times[t.id] ?? null) : null
          const compDate = completionDateInZone(compAt, zone)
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
                  !!date &&
                  (b.view === 'scheduled' || date <= now)))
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
          const ca = times[a.id] ?? ''
          const cc = times[c.id] ?? ''
          return cc.localeCompare(ca) || a.order - c.order
        })
      }

      const tasks = matched.map((t) => describe(w, t, b.includeNotes, times))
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
        'Read a task and all descendants with leaf counts, progress and completion timestamps.',
      annotations: readOnlyAnnotations,
      inputSchema: { id: idSchema },
    },
    async (b) => {
      const w = workspace(db, uid),
        times = completionTimes(db, uid),
        t = w[b.id]
      if (t?.kind !== 'task') throw new DomainError('找不到事项', 404)
      return toolResult({
        tasks: subtree(w, t).map((item) => describe(w, item, true, times)),
      })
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
      toolResult(buildAgenda(db, uid, b.zone, b.days, b.includeNotes)),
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
