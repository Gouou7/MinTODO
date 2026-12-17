import { randomUUID } from 'node:crypto'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import type { DB } from '../store.ts'
import {
  changePreferences,
  completionTimes,
  preferences,
  receipt,
  trashEntry,
  workspace,
} from '../store.ts'
import {
  commandSchema,
  dateSchema,
  DomainError,
  execute,
  prioritySchema,
  subtree,
  today,
  zoneSchema,
} from '../../shared/model.ts'
import type { Delta, Task } from '../../shared/model.ts'
import { preferenceChange, type TaskTemplate } from '../../shared/preferences.ts'
import {
  computeRelativeOrder,
  describe,
  deterministicId,
  executeMutation,
  idSchema,
  resolveZone,
  toolResult,
  valuesSchema,
} from './helpers.ts'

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
  const singleActionSchema = allowDelete
    ? z.enum(['create', 'edit', 'remove', 'toggle', 'skip'])
    : z.enum(['create', 'edit', 'toggle', 'skip'])

  server.registerTool(
    'change_item',
    {
      description: allowDelete
        ? 'Create, edit, remove, toggle or skip a task, list or section. Supply a stable operationId (UUID) for idempotent retries. For create, id may be omitted (derived deterministically from operationId when supplied). Task creation requires title and listId or parentId. Edit parentId/listId/sectionId to move (moving a subtask to another list or section requires setting parentId: null or a parentId in the destination). Use order or beforeId/afterId to sort. Null clears optional values. Toggle sets completed on the subtree. Skip advances a recurring task without completing it.'
        : 'Create, edit, toggle or skip a task, list or section (delete is disabled for this token). Supply a stable operationId (UUID) for idempotent retries. For create, id may be omitted (derived deterministically from operationId when supplied). Task creation requires title and listId or parentId. Edit parentId/listId/sectionId to move (moving a subtask to another list or section requires setting parentId: null or a parentId in the destination). Use order or beforeId/afterId to sort. Null clears optional values. Toggle sets completed on the subtree. Skip advances a recurring task without completing it.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: allowDelete,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        operationId: idSchema.optional(),
        baseCursor: z.number().int().nonnegative().optional(),
        action: singleActionSchema,
        kind: z.enum(['task', 'list', 'section']).default('task'),
        id: idSchema.optional(),
        completed: z.boolean().optional(),
        beforeId: idSchema.optional(),
        afterId: idSchema.optional(),
        values: valuesSchema,
      },
    },
    async ({ operationId, baseCursor, id: itemId, beforeId, afterId, ...input }) => {
      const resolvedId =
        itemId ??
        (input.action === 'create'
          ? deterministicId(operationId, 'change:0')
          : undefined)
      if (!resolvedId) throw new DomainError('请提供目标 ID')
      let values = { ...input.values }
      const current = workspace(db, uid)
      if (
        input.action === 'create' &&
        input.kind === 'task' &&
        values.zone === undefined
      ) {
        values = { ...values, zone: resolveZone(db, uid, current) }
      }
      if (beforeId || afterId) {
        if (input.action !== 'create' && input.action !== 'edit') {
          throw new DomainError('仅 create 或 edit 操作支持 beforeId/afterId')
        }
        const computedOrder = computeRelativeOrder(
          current,
          input.kind,
          resolvedId,
          values,
          beforeId,
          afterId,
        )
        if (computedOrder !== undefined) values.order = computedOrder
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
        times = completionTimes(db, uid),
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
          ? { task: describe(after, entity, true, times) }
          : entity
            ? { item: entity }
            : {}),
        ...(nextOccurrence ? { nextOccurrenceId: nextOccurrence.id } : {}),
      })
    },
  )

  server.registerTool(
    'batch_items',
    {
      description: allowDelete
        ? 'Atomically apply 1 to 500 item commands (create, edit, remove, toggle, skip) in a single transaction. Supply operationId for idempotent retries (omitted create IDs are derived deterministically from operationId). For hierarchical creates, supply client-generated UUIDs so child tasks can reference parentId. Moving a subtask across lists/sections requires parentId: null. Supports beforeId/afterId for relative ordering.'
        : 'Atomically apply 1 to 500 item commands (create, edit, toggle, skip; delete disabled for this token) in a single transaction. Supply operationId for idempotent retries (omitted create IDs are derived deterministically from operationId). For hierarchical creates, supply client-generated UUIDs so child tasks can reference parentId. Moving a subtask across lists/sections requires parentId: null. Supports beforeId/afterId for relative ordering.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: allowDelete,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        operationId: idSchema.optional(),
        baseCursor: z.number().int().nonnegative().optional(),
        commands: z
          .array(
            z.object({
              action: singleActionSchema,
              kind: z.enum(['task', 'list', 'section']).default('task'),
              id: idSchema.optional(),
              completed: z.boolean().optional(),
              beforeId: idSchema.optional(),
              afterId: idSchema.optional(),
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
      const needsOrder = commands.some((cmd) => cmd.beforeId || cmd.afterId)
      let sim = workspace(db, uid)
      const defaultZone = needsZone ? resolveZone(db, uid, sim) : undefined
      const resolvedCommands = commands.map((cmd, index) => {
        const { beforeId, afterId, ...rest } = cmd
        const resolvedId =
          rest.id ??
          (rest.action === 'create'
            ? deterministicId(operationId, `batch:${index}`)
            : undefined)
        if (!resolvedId) throw new DomainError('请为非创建操作提供目标 ID')
        const values =
          rest.action === 'create' &&
          rest.kind === 'task' &&
          rest.values.zone === undefined &&
          defaultZone
            ? { ...rest.values, zone: defaultZone }
            : { ...rest.values }
        if (beforeId || afterId) {
          if (rest.action !== 'create' && rest.action !== 'edit') {
            throw new DomainError('仅 create 或 edit 操作支持 beforeId/afterId')
          }
          const computedOrder = computeRelativeOrder(
            sim,
            rest.kind,
            resolvedId,
            values,
            beforeId,
            afterId,
          )
          if (computedOrder !== undefined) values.order = computedOrder
        }
        const resolved = { ...rest, values, id: resolvedId }
        if (needsOrder) {
          sim = execute(sim, commandSchema.parse(resolved))
        }
        return resolved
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
    async ({ operationId, baseCursor, targetOpId }) => {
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
