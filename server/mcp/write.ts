import { randomUUID } from 'node:crypto'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import type { DB } from '../store.ts'
import {
  changePreferences,
  preferences,
  receipt,
  trashEntry,
  workspace,
} from '../store.ts'
import {
  commandSchema,
  dateSchema,
  DomainError,
  prioritySchema,
  subtree,
  today,
  zoneSchema,
} from '../../shared/model.ts'
import type { Delta } from '../../shared/model.ts'
import { preferenceChange, type TaskTemplate } from '../../shared/preferences.ts'
import {
  commitMcpMutation,
  deterministicId,
  idSchema,
  resolveZone,
  toolResult,
} from './helpers.ts'
import { registerItemTools } from './items.ts'

const templateItemInput = z
  .object({
    title: z.string().trim().min(1).max(500),
    notes: z.string().max(50000).default(''),
    tags: z.array(z.string().max(100)).max(100).default([]),
    priority: prioritySchema.optional(),
    parent: z.number().int().nonnegative().nullable().default(null),
    offset: z.number().int().nullable().default(null),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .nullable()
      .default(null),
  })
  .strict()

export function registerWriteTools(
  server: McpServer,
  db: DB,
  uid: string,
  allowDelete: boolean,
) {
  registerItemTools(server, db, uid, allowDelete)

  server.registerTool(
    'create_from_template',
    {
      description:
        'Instantiate a saved task template into a list (and optional section) atomically. Supply operationId for idempotent retries.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        operationId: idSchema.optional(),
        baseCursor: z.number().int().nonnegative().optional(),
        templateId: idSchema,
        listId: idSchema,
        sectionId: idSchema.nullable().optional(),
        startDate: dateSchema.optional(),
        zone: zoneSchema.optional(),
      },
    },
    async (request) => commitMcpMutation(db, uid, 'create_from_template', request, (w, _legacy, operationId) => {
      const { templateId, listId, sectionId, startDate, zone: requestedZone } = request
      const tpl = (preferences(db, uid).templates ?? []).find(
        (t) => t.id === templateId,
      )
      if (!tpl) throw new DomainError('找不到指定模板', 404)
      const zone = resolveZone(db, uid, w, requestedZone)
      const anchorDate = Temporal.PlainDate.from(startDate ?? today(zone))
      const ids = tpl.items.map((_, i) =>
        deterministicId(operationId, `template:${i}`),
      )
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
      return {
        command,
        build: () => ({ rootId: ids[0], ids, count: ids.length }),
      }
    }),
  )

  server.registerTool(
    'save_template',
    {
      description:
        'Create or update a task template either from an existing task subtree (pass taskId) or from explicit items. Supply operationId for idempotent retries.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        operationId: idSchema.optional(),
        templateId: idSchema.optional(),
        title: z.string().trim().min(1).max(500).optional(),
        taskId: idSchema.optional(),
        items: z.array(templateItemInput).min(1).max(500).optional(),
      },
    },
    async ({ operationId, templateId, title, taskId, items }) => {
      if ((taskId ? 1 : 0) + (items ? 1 : 0) !== 1) {
        throw new DomainError('请提供 taskId 或 items 其中之一')
      }
      const opId = operationId ?? randomUUID()
      const resolvedTplId =
        templateId ?? deterministicId(operationId, 'template-save')
      let tpl: TaskTemplate
      if (taskId) {
        const w = workspace(db, uid)
        const root = w[taskId]
        if (root?.kind !== 'task') throw new DomainError('找不到事项', 404)
        const tree = subtree(w, root)
        const indexMap = new Map(tree.map((t, i) => [t.id, i]))
        const anchorDue = root.due ? Temporal.PlainDate.from(root.due) : null
        tpl = {
          id: resolvedTplId,
          title: title ?? root.title,
          items: tree.map((t) => {
            const offset =
              anchorDue && t.due
                ? anchorDue.until(Temporal.PlainDate.from(t.due)).days
                : t.time
                  ? 0
                  : null
            return {
              title: t.title,
              notes: t.notes,
              tags: t.tags,
              priority: t.priority,
              parent:
                t.id === root.id ? null : (indexMap.get(t.parentId!) ?? null),
              offset,
              time: t.time,
            }
          }),
        }
      } else {
        if (!title) throw new DomainError('创建模板时请提供 title')
        tpl = {
          id: resolvedTplId,
          title,
          items: items!,
        }
      }
      const patch = preferenceChange.parse({ opId, template: tpl })
      const next = changePreferences(db, uid, patch)
      const saved = (next.templates ?? []).find((t) => t.id === resolvedTplId)
      return toolResult({
        operationId: opId,
        template: saved ?? tpl,
      })
    },
  )

  if (allowDelete) {
    server.registerTool(
      'delete_template',
      {
        description: 'Delete a saved task template by its templateId.',
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        inputSchema: {
          operationId: idSchema.optional(),
          templateId: idSchema,
        },
      },
      async ({ operationId, templateId }) => {
        const existing = (preferences(db, uid).templates ?? []).find(
          (t) => t.id === templateId,
        )
        if (!existing) throw new DomainError('找不到指定模板', 404)
        const opId = operationId ?? randomUUID()
        const patch = preferenceChange.parse({
          opId,
          template: { id: templateId, remove: true },
        })
        changePreferences(db, uid, patch)
        return toolResult({
          operationId: opId,
          deletedTemplateId: templateId,
        })
      },
    )
  }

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
        operationId: idSchema.optional(),
        baseCursor: z.number().int().nonnegative().optional(),
        targetOpId: idSchema,
      },
    },
    async (request) => commitMcpMutation(db, uid, 'restore_trash', request, (_w, legacy) => {
      const { targetOpId } = request
      if (!legacy && !trashEntry(db, uid, targetOpId))
        throw new DomainError('找不到可恢复的删除记录', 404)
      const command = commandSchema.parse({
        action: 'undo',
        id: targetOpId,
        target: targetOpId,
        kind: 'task',
        values: {},
      })
      return { command, build: () => ({ restoredOpId: targetOpId }) }
    }),
  )

  server.registerTool(
    'undo_operation',
    {
      description: allowDelete
        ? 'Undo a previously applied operation by its operationId (may remove newly created items if undoing a creation).'
        : 'Undo a previously applied non-destructive operation by its operationId (undoing a creation is disabled for this token).',
      annotations: {
        readOnlyHint: false,
        destructiveHint: allowDelete,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        operationId: idSchema.optional(),
        baseCursor: z.number().int().nonnegative().optional(),
        targetOpId: idSchema,
      },
    },
    async (request) => {
      const { targetOpId } = request
      if (!allowDelete) {
        const target = receipt(db, uid, targetOpId)
        if (!target) throw new DomainError('找不到可撤销操作', 404)
        const targetChanges = JSON.parse(String(target.changes)) as Delta[]
        if (targetChanges.some((d) => !d.before && d.after)) {
          throw new DomainError(
            '当前令牌不允许执行会删除内容的撤销操作',
            403,
          )
        }
      }
      const command = commandSchema.parse({
        action: 'undo',
        id: targetOpId,
        target: targetOpId,
        kind: 'task',
        values: {},
      })
      return commitMcpMutation(db, uid, 'undo_operation', request, () => ({
        command,
        build: () => ({ undoneOpId: targetOpId }),
      }))
    },
  )
}
