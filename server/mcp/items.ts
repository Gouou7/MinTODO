import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import {
  commandSchema, diff, DomainError, execute, guardsFor, progress, startBatch, tagsSchema,
  type Command, type Delta, type Entity, type Task, type Workspace,
} from '../../shared/model.ts'
import type { CompletionTimes } from '../../shared/completions.ts'
import type { DB } from '../store.ts'
import {
  commitMcpMutation, computeRelativeOrder, describe, deterministicId,
  idSchema, itemValues, resolveZone, toolResult,
} from './helpers.ts'

const reference = z.string().trim().min(1).max(100)
const values = z.object(itemValues).partial().strict().default({})
const batchValues = z.object({
  ...itemValues,
  listRef: reference,
  sectionRef: reference,
  parentRef: reference,
}).partial().strict().default({})
const itemShape = {
  kind: z.enum(['task', 'list', 'section']).default('task'),
  id: idSchema.optional().describe('Required for existing items. Create may omit it.'),
  completed: z.boolean().optional().describe('Required for toggle (set completion on the subtree). Optional for task creation (default false).'),
  beforeId: idSchema.optional().describe('Place before a sibling. Do not combine with afterId or values.order.'),
  afterId: idSchema.optional().describe('Place after a sibling. Do not combine with beforeId or values.order.'),
}
const batchShape = {
  ...itemShape,
  action: z.enum(['create', 'edit', 'remove', 'toggle', 'skip']),
  ref: reference.optional().describe('Unique name for an item created by this command. Later commands can use it.'),
  idRef: reference.optional(),
  beforeRef: reference.optional(),
  afterRef: reference.optional(),
  values: batchValues,
}
const batchItem = z.object(batchShape)
type ItemInput = z.infer<typeof batchItem>
type ItemKind = ItemInput['kind']

class ItemInputError extends DomainError {
  readonly code: string
  constructor(code: string, field: string, message: string) {
    super(message, 400, field)
    this.code = code
  }
}

function reportError(error: unknown, input?: ItemInput, commandIndex?: number) {
  if (!(error instanceof DomainError) && !(error instanceof z.ZodError)) throw error
  const issue = error instanceof z.ZodError ? error.issues[0] : undefined
  const domainCodes: Record<number, string> = { 404: 'NOT_FOUND', 409: 'CONFLICT', 410: 'RECEIPT_PURGED' }
  const code = error instanceof ItemInputError ? error.code
    : error instanceof DomainError ? domainCodes[error.status] : undefined
  const message = issue?.message ?? error.message
  return {
    isError: true as const,
    ...toolResult({
      code: code ?? 'INVALID_ARGUMENT',
      ...(commandIndex === undefined ? {} : { commandIndex }),
      ...(input ? { action: input.action } : {}),
      field: error instanceof DomainError ? error.field ?? (input ? 'values' : 'arguments')
        : ['values', ...issue!.path].join('.'),
      message: commandIndex === undefined ? message : `第 ${commandIndex + 1} 条命令：${message}`,
    }),
  }
}

class BatchItemError extends Error {
  readonly error: unknown
  readonly input: ItemInput
  readonly index: number
  constructor(error: unknown, input: ItemInput, index: number) {
    super('Invalid batch item')
    this.error = error
    this.input = input
    this.index = index
  }
}

type References = Map<string, { id: string; kind: ItemKind }>

function resolveReference(
  refs: References, ref: string | undefined, id: string | null | undefined, kind: ItemKind, field: string,
) {
  if (ref === undefined) return id
  if (id !== undefined) throw new ItemInputError('CONFLICTING_FIELDS', field, '不能同时指定 ID 和临时引用')
  const target = refs.get(ref)
  if (!target) throw new ItemInputError('UNKNOWN_REF', field, '请引用前面已声明的临时名称')
  if (target.kind !== kind) throw new ItemInputError('REF_KIND_MISMATCH', field, '临时引用的对象类型不匹配')
  return target.id
}

function resolveItem(
  input: ItemInput, w: Workspace, refs: References, operationId: string, salt: string,
  defaultZone: () => string, legacy: boolean,
) {
  const { action, kind, completed, ref, idRef, beforeRef, afterRef } = input
  const { listRef, sectionRef, parentRef, addTags, removeTags, ...v } = input.values
  if (ref !== undefined && (action !== 'create' || refs.has(ref)))
    throw new ItemInputError('INVALID_REF', 'ref', 'ref 只能用于创建，且在批量请求内必须唯一')
  if (idRef !== undefined && action === 'create')
    throw new ItemInputError('INVALID_REF', 'idRef', '创建对象时请用 ref 声明临时名称')
  const id = resolveReference(refs, idRef, input.id, kind, 'idRef')
    ?? (action === 'create' ? deterministicId(operationId, salt) : undefined)
  if (!id) throw new ItemInputError('MISSING_ID', 'id', '请提供目标 ID 或 idRef')
  if (!legacy) {
    if (action === 'toggle' && completed === undefined)
      throw new ItemInputError('MISSING_COMPLETED', 'completed', 'toggle 需要指定 completed，取值为 true 或 false')
    if (completed !== undefined && action !== 'toggle' && !(action === 'create' && kind === 'task'))
      throw new ItemInputError('UNSUPPORTED_FIELD', 'completed', '只有创建事项和 toggle 支持 completed')
  }

  if (listRef !== undefined)
    v.listId = resolveReference(refs, listRef, v.listId, 'list', 'values.listRef')!
  if (sectionRef !== undefined)
    v.sectionId = resolveReference(refs, sectionRef, v.sectionId, 'section', 'values.sectionRef')
  if (parentRef !== undefined)
    v.parentId = resolveReference(refs, parentRef, v.parentId, 'task', 'values.parentRef')

  if (action === 'create') {
    if (!legacy && !v.title?.trim())
      throw new ItemInputError('MISSING_TITLE', 'values.title', '创建对象时请提供标题')
    if (!legacy && (kind === 'section' || (kind === 'task' && !v.parentId)) && !v.listId)
      throw new ItemInputError('MISSING_LIST', 'values.listId', '请提供目标列表或父事项')
    if (kind === 'task' && v.zone === undefined) v.zone = defaultZone()
  }
  if (!legacy && v.remindAt) v.remindAt = new Date(v.remindAt).toISOString()

  if (addTags !== undefined || removeTags !== undefined) {
    const task = w[id]
    if (action !== 'edit' || task?.kind !== 'task')
      throw new ItemInputError('UNSUPPORTED_FIELD', 'values.addTags/removeTags', '只能在编辑现有事项时增量修改标签')
    if (v.tags !== undefined)
      throw new ItemInputError('CONFLICTING_FIELDS', 'values.tags', '不能同时替换和增量修改标签')
    const added = addTags ?? []
    const removed = new Set(removeTags)
    if (added.some((tag) => removed.has(tag)))
      throw new ItemInputError('CONFLICTING_FIELDS', 'values.addTags/removeTags', '同一标签不能同时添加和移除')
    const nextTags = tagsSchema.safeParse([...new Set([...task.tags, ...added])].filter((tag) => !removed.has(tag)))
    if (!nextTags.success)
      throw new ItemInputError('INVALID_TAGS', 'values.addTags', '更新后的标签列表最多包含 100 个有效标签')
    v.tags = nextTags.data
  }
  const beforeId = resolveReference(refs, beforeRef, input.beforeId, kind, 'beforeRef')
  const afterId = resolveReference(refs, afterRef, input.afterId, kind, 'afterRef')
  if (beforeId || afterId) {
    if (action !== 'create' && action !== 'edit')
      throw new ItemInputError('UNSUPPORTED_FIELD', beforeId ? 'beforeId' : 'afterId', '仅 create 或 edit 支持相对排序')
    try {
      v.order = computeRelativeOrder(w, kind, id, v, beforeId ?? undefined, afterId ?? undefined, legacy)
    } catch (err) {
      if (!(err instanceof DomainError)) throw err
      throw new DomainError(err.message, err.status, beforeId ? 'beforeId' : 'afterId')
    }
  }
  if (ref !== undefined) refs.set(ref, { id, kind })
  return { action, kind, id, values: v, ...(completed === undefined ? {} : { completed }) }
}

function taskSuccessors(state: Workspace) {
  const successors = new Map<string, string>()
  for (const item of Object.values(state)) {
    if (item.kind === 'task' && item.previousId && !successors.has(item.previousId))
      successors.set(item.previousId, item.id)
  }
  return successors
}

function newOccurrences(changes: Delta[]) {
  const pairs = changes.flatMap(({ before, after }) =>
    !before && after?.kind === 'task' && after.previousId ? [[after.previousId, after.id]] : [],
  )
  return pairs.length ? { nextOccurrences: Object.fromEntries(pairs) } : {}
}

function weekdayWarning(task: Entity | undefined, command: Command, commandIndex?: number) {
  if (task?.kind !== 'task' || task.repeat !== 'weekday' || !task.due ||
      (command.action !== 'create' && !(command.action === 'edit' && ('due' in command.values || 'repeat' in command.values))) ||
      Temporal.PlainDate.from(task.due).dayOfWeek <= 5) return []
  return [{
    code: 'WEEKDAY_START_ON_WEEKEND',
    id: task.id,
    ...(commandIndex === undefined ? {} : { commandIndex }),
    message: '工作日重复事项的首次日期在周末，已保留所选日期，后续按工作日递推。',
  }]
}

const operationShape = {
  operationId: idSchema.optional().describe('Keep the same UUID and request when retrying.'),
  baseCursor: z.number().int().nonnegative().optional(),
}

export function registerItemTools(server: McpServer, db: DB, uid: string, allowDelete: boolean) {
  const action = allowDelete ? batchShape.action : z.enum(['create', 'edit', 'toggle', 'skip'])
  const annotations = { readOnlyHint: false, destructiveHint: allowDelete, idempotentHint: false, openWorldHint: false }
  const allowed = allowDelete ? 'create, edit, remove, toggle or skip' : 'create, edit, toggle or skip (deletion disabled)'
  server.registerTool('change_item', {
    description: `Actions: ${allowed}. Task creation requires title and listId or parentId; completed defaults to false. Toggle requires completed and sets completion on the entire subtree. To move a subtask, supply parentId: null or a parent in the destination. Use order or beforeId/afterId for relative sorting. tags replaces existing tags; addTags/removeTags update them incrementally. Retry with the same operationId.`,
    annotations,
    inputSchema: { ...operationShape, ...itemShape, action, values },
  }, async (request) => {
    try {
      return commitMcpMutation(db, uid, 'change_item', request, (current, legacy, operationId) => {
        const command = commandSchema.parse(resolveItem(request, current, new Map(), operationId, 'change:0',
          () => resolveZone(db, uid, current), legacy))
        const guards = legacy ? [] : guardsFor(diff(current, execute(current, command)))
        return {
          command, guards,
          build(after, times, changes) {
            const entity = after[command.id]
            const nextOccurrenceId = command.completed === true ? taskSuccessors(after).get(command.id) : undefined
            const warnings = weekdayWarning(entity, command)
            return {
              id: command.id,
              ...(entity?.kind === 'task' ? { task: describe(after, entity, true, times) } : entity ? { item: entity } : {}),
              ...(nextOccurrenceId ? { nextOccurrenceId } : {}),
              ...newOccurrences(changes),
              ...(warnings.length ? { warnings } : {}),
            }
          },
        }
      })
    } catch (err) {
      return reportError(err, request)
    }
  })

  server.registerTool('batch_items', {
    description: `Apply 1–500 commands in order in one transaction. Actions: ${allowed}. Create lists, sections and tasks first using ref, then refer to them with values.listRef, values.sectionRef, values.parentRef, idRef, beforeRef or afterRef. Explicit UUIDs are also accepted. Task creates can set completed; toggles must set it and affect the entire subtree. Retry with the same operationId.`,
    annotations,
    inputSchema: {
      ...operationShape,
      commands: z.array(batchItem.extend({ action })).min(1).max(500),
      resultDetail: z.enum(['ids', 'summary', 'full']).default('ids'),
    },
  }, async (request) => {
    try {
      return commitMcpMutation(db, uid, 'batch_items', request, (current, legacy, operationId) => {
        const refs: References = new Map()
        const batch = startBatch(current)
        let sim = current
        let zone: string | undefined
        const originalTargets: (Entity | undefined)[] = []
        const simulate = !legacy || request.commands.some(({ beforeId, afterId }) => beforeId || afterId)
        const commands = request.commands.map((input, index) => {
          try {
            const cmd = commandSchema.parse(resolveItem(input, sim, refs, operationId, `batch:${index}`,
              () => zone ??= resolveZone(db, uid, current), legacy))
            const prior = sim[cmd.id]
            if (simulate) sim = batch.apply(legacy && cmd.action !== 'toggle' ? { ...cmd, completed: undefined } : cmd)
            originalTargets.push(sim[cmd.id] ?? prior)
            return cmd
          } catch (err) {
            throw new BatchItemError(err, input, index)
          }
        })
        const command = commandSchema.parse({ action: 'batch', kind: 'task', id: commands[0].id, commands })
        const guards = legacy ? [] : guardsFor(diff(current, batch.finish()))
        return {
          command, guards,
          build: (after, times, changes) =>
            batchResult(after, times, changes, commands, originalTargets, refs, request.resultDetail),
        }
      })
    } catch (err) {
      return err instanceof BatchItemError ? reportError(err.error, err.input, err.index) : reportError(err)
    }
  })
}

function batchResult(
  after: Workspace, times: CompletionTimes, changes: Delta[], commands: Command[],
  originalTargets: (Entity | undefined)[], refs: References, detail: 'ids' | 'summary' | 'full',
) {
  const warnings = commands.flatMap((command, index) => weekdayWarning(after[command.id], command, index))
  const successors = detail === 'ids' ? undefined : taskSuccessors(after)
  const results = detail === 'ids' ? undefined : commands.map((command, commandIndex) => {
    const { action, id } = command
    const entity = after[id]
    const known = entity ?? originalTargets[commandIndex]
    const task: Task | undefined = entity?.kind === 'task' ? entity : undefined
    const nextOccurrenceId = successors?.get(id)
    return {
      commandIndex, action, kind: known?.kind ?? command.kind, id,
      title: known?.title ?? null,
      deleted: !entity,
      ...(task ? { done: progress(after, task).complete } : {}),
      ...(nextOccurrenceId ? { nextOccurrenceId } : {}),
      ...(detail === 'full' && entity ? { item: task ? describe(after, task, true, times) : entity } : {}),
    }
  })
  return {
    count: commands.length,
    ids: commands.map((command) => command.id),
    refs: Object.fromEntries([...refs].map(([ref, value]) => [ref, value.id])),
    ...(results ? { results } : {}),
    ...newOccurrences(changes),
    ...(warnings.length ? { warnings } : {}),
  }
}
