import { z } from 'zod'
import { v5 } from 'uuid'
import {
  defaultSectionId,
  DomainError,
  equal,
  listSchema,
  progress,
  sectionSchema,
  taskSchema,
  validateWorkspace,
  type Entity,
  type List,
  type Section,
  type Task,
  type Workspace,
} from './model.ts'
import type { CompletionTimes } from './completions.ts'
import {
  defaultPreferences,
  preferencesSchema,
  type Preferences,
  type SmartList,
  type TaskTemplate,
} from './preferences.ts'

export const BACKUP_VERSION = 1 as const
export const MAX_BACKUP_BYTES = 16 * 1024 * 1024
export const MAX_BACKUP_ENTITIES = 50000

const uuidSchema = z.string().uuid()
const isoDateTimeSchema = z
  .string()
  .datetime()
  .transform((v) => new Date(v).toISOString())

export const importModeSchema = z.enum(['merge', 'replace'])
export type ImportMode = z.infer<typeof importModeSchema>

export type BackupPayload = {
  version: typeof BACKUP_VERSION
  exportedAt: string
  workspace: Workspace
  preferences: Preferences
  completionTimes: Record<string, string>
}

export type BackupSummary = {
  exportedAt: string | null
  lists: number
  customLists: number
  sections: number
  tasks: number
  completedTasks: number
  smartLists: number
  templates: number
}

export type ImportStats = {
  lists: number
  sections: number
  tasks: number
  completedTasks: number
  smartLists: number
  templates: number
}

const INBOX_NAMESPACE = '7f6d2c36-6e7e-4a7d-9b9c-491b4c2d5d1a'

function sanitizePreferences(w: Workspace, raw: Preferences): Preferences {
  const isTask = (id: string) => w[id]?.kind === 'task'
  const isList = (id: string) => w[id]?.kind === 'list'
  const collapsedTaskIds = [...new Set((raw.collapsedTaskIds ?? []).filter(isTask))]
  const pinnedTaskIds =
    raw.pinnedTaskIds !== undefined
      ? [...new Set(raw.pinnedTaskIds.filter(isTask))]
      : undefined
  const smartLists =
    raw.smartLists !== undefined
      ? raw.smartLists.map((item) => ({
          ...item,
          listId: item.listId && isList(item.listId) ? item.listId : null,
        }))
      : undefined
  return {
    showCompleted: raw.showCompleted ?? defaultPreferences.showCompleted,
    startView: raw.startView ?? defaultPreferences.startView,
    ...(raw.timeZone !== undefined ? { timeZone: raw.timeZone } : {}),
    collapsedTaskIds,
    ...(pinnedTaskIds !== undefined ? { pinnedTaskIds } : {}),
    ...(smartLists !== undefined ? { smartLists } : {}),
    ...(raw.templates !== undefined ? { templates: raw.templates } : {}),
    ...(raw.trashRetention !== undefined ? { trashRetention: raw.trashRetention } : {}),
  }
}

function sanitizeCompletionTimes(
  w: Workspace,
  times: CompletionTimes | Record<string, string | null> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {}
  if (!times) return out
  for (const [id, at] of Object.entries(times)) {
    if (typeof at !== 'string' || !at) continue
    const entity = w[id]
    if (entity?.kind === 'task' && progress(w, entity).complete) {
      out[id] = at
    }
  }
  return out
}

export function buildBackupPayload(
  w: Workspace,
  prefs: Preferences,
  times: CompletionTimes,
  exportedAt = new Date().toISOString(),
): BackupPayload {
  return {
    version: BACKUP_VERSION,
    exportedAt,
    workspace: { ...w },
    preferences: sanitizePreferences(w, prefs),
    completionTimes: sanitizeCompletionTimes(w, times),
  }
}

export function parseAndNormalizeBackup(raw: unknown): BackupPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DomainError('备份文件格式无效，应为 JSON 对象')
  }
  const obj = raw as Record<string, unknown>
  if (obj.version !== BACKUP_VERSION) {
    throw new DomainError(
      obj.version === undefined
        ? '备份文件缺少版本号，可能不是 MinTODO 导出的备份文件'
        : `不支持的备份版本（version: ${String(obj.version)}）`,
    )
  }
  let exportedAt = new Date().toISOString()
  if (obj.exportedAt !== undefined) {
    const parsedTime = isoDateTimeSchema.safeParse(obj.exportedAt)
    if (!parsedTime.success) {
      throw new DomainError('备份文件的导出时间格式无效')
    }
    exportedAt = parsedTime.data
  }
  if (!obj.workspace || typeof obj.workspace !== 'object' || Array.isArray(obj.workspace)) {
    throw new DomainError('备份文件缺少有效的 workspace 数据')
  }
  const rawWorkspace = obj.workspace as Record<string, unknown>
  const keys = Object.keys(rawWorkspace)
  if (keys.length > MAX_BACKUP_ENTITIES) {
    throw new DomainError(`备份文件包含过多条目（上限 ${MAX_BACKUP_ENTITIES} 条）`)
  }

  const w: Workspace = {}
  for (const key of keys) {
    if (!uuidSchema.safeParse(key).success) {
      throw new DomainError(`工作区条目键名不是有效的 UUID：${key}`)
    }
    const item = rawWorkspace[key]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new DomainError(`工作区条目 ${key} 格式无效`)
    }
    const kind = (item as { kind?: unknown }).kind
    let parsed: Entity
    try {
      if (kind === 'list') parsed = listSchema.strict().parse(item)
      else if (kind === 'section') parsed = sectionSchema.strict().parse(item)
      else if (kind === 'task') parsed = taskSchema.strict().parse(item)
      else throw new DomainError(`工作区条目 ${key} 的类型无效`)
    } catch (err) {
      if (err instanceof DomainError) throw err
      if (err instanceof z.ZodError) {
        const detail = err.issues.map((i) => i.path.join('.') + ' ' + i.message).join('，')
        throw new DomainError(`工作区条目 ${key} 校验失败：${detail}`)
      }
      throw err
    }
    if (parsed.id !== key) {
      throw new DomainError(`工作区条目键名与内部 id 不一致：${key}`)
    }
    w[key] = parsed
  }

  // Ensure exactly one inbox list exists.
  const inboxLists = Object.values(w).filter(
    (e): e is List => e.kind === 'list' && e.inbox,
  )
  if (inboxLists.length > 1) {
    throw new DomainError('备份文件中包含多个收件箱列表')
  }
  if (inboxLists.length === 0) {
    const minOrder = Math.min(0, ...Object.values(w).map((e) => e.order))
    const primary = v5('default-inbox', INBOX_NAMESPACE)
    const inboxId = w[primary] ? v5('default-inbox:fallback', INBOX_NAMESPACE) : primary
    w[inboxId] = {
      id: inboxId,
      kind: 'list',
      title: '收件箱',
      inbox: true,
      order: minOrder - 1,
    }
  }

  // Backward-compatibility normalization for pre-v10 backups (lists without sections or tasks with sectionId: null).
  const allLists = Object.values(w).filter((e): e is List => e.kind === 'list')
  for (const list of allLists) {
    const listSections = Object.values(w)
      .filter((e): e is Section => e.kind === 'section' && e.listId === list.id)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    const unsectioned = Object.values(w).filter(
      (e): e is Task => e.kind === 'task' && e.listId === list.id && e.sectionId === null,
    )
    if (unsectioned.length === 0 && listSections.length > 0) continue
    const primaryId = defaultSectionId(list.id)
    const secId = w[primaryId] ? v5('default-section:import', list.id) : primaryId
    const order = listSections.length ? listSections[0].order - 1 : list.order
    w[secId] = {
      id: secId,
      kind: 'section',
      listId: list.id,
      title: '事项',
      order,
    }
    for (const task of unsectioned) {
      w[task.id] = { ...task, sectionId: secId }
    }
  }

  // Validate full domain invariants (references, cycles, repeat rules, due/time rules).
  validateWorkspace(w)

  // Clear dangling previousId references.
  for (const entity of Object.values(w)) {
    if (entity.kind === 'task' && entity.previousId && w[entity.previousId]?.kind !== 'task') {
      w[entity.id] = { ...entity, previousId: null }
    }
  }

  // Validate & sanitize preferences.
  let parsedPrefs: Preferences = defaultPreferences
  if (obj.preferences !== undefined) {
    try {
      parsedPrefs = preferencesSchema.parse(obj.preferences)
    } catch (err) {
      if (err instanceof z.ZodError) {
        const detail = err.issues.map((i) => i.path.join('.') + ' ' + i.message).join('，')
        throw new DomainError(`偏好设置校验失败：${detail}`)
      }
      throw err
    }
  }
  const preferences = sanitizePreferences(w, parsedPrefs)

  // Validate & sanitize completionTimes.
  const rawCompletionTimes: Record<string, string | null> = {}
  if (obj.completionTimes !== undefined) {
    if (
      !obj.completionTimes ||
      typeof obj.completionTimes !== 'object' ||
      Array.isArray(obj.completionTimes)
    ) {
      throw new DomainError('完成时间记录格式无效')
    }
    for (const [id, value] of Object.entries(obj.completionTimes as Record<string, unknown>)) {
      if (!uuidSchema.safeParse(id).success) {
        throw new DomainError(`完成时间记录包含无效任务 ID：${id}`)
      }
      if (value === null) continue
      const parsedAt = isoDateTimeSchema.safeParse(value)
      if (!parsedAt.success) {
        throw new DomainError(`完成时间记录 ${id} 的时间戳无效`)
      }
      rawCompletionTimes[id] = parsedAt.data
    }
  }
  const completionTimes = sanitizeCompletionTimes(w, rawCompletionTimes)

  return {
    version: BACKUP_VERSION,
    exportedAt,
    workspace: w,
    preferences,
    completionTimes,
  }
}

export function summarizeBackup(backup: BackupPayload): BackupSummary {
  let lists = 0
  let customLists = 0
  let sections = 0
  let tasks = 0
  let completedTasks = 0
  for (const entity of Object.values(backup.workspace)) {
    if (entity.kind === 'list') {
      lists++
      if (!entity.inbox) customLists++
    } else if (entity.kind === 'section') {
      sections++
    } else {
      tasks++
      if (progress(backup.workspace, entity).complete) completedTasks++
    }
  }
  return {
    exportedAt: backup.exportedAt ?? null,
    lists,
    customLists,
    sections,
    tasks,
    completedTasks,
    smartLists: backup.preferences.smartLists?.length ?? 0,
    templates: backup.preferences.templates?.length ?? 0,
  }
}

export function mergeBackupIntoWorkspace(
  currentWorkspace: Workspace,
  currentPrefs: Preferences,
  backup: BackupPayload,
  opId: string,
): {
  workspace: Workspace
  preferences: Preferences
  addedCompletionTimes: Record<string, string>
  taskMap: Map<string, string>
  stats: ImportStats
} {
  const nextWorkspace: Workspace = { ...currentWorkspace }
  const currentMaxOrder = Math.max(0, ...Object.values(nextWorkspace).map((e) => e.order))
  const backupMinOrder = Math.min(0, ...Object.values(backup.workspace).map((e) => e.order))
  const orderOffset = currentMaxOrder - backupMinOrder + 1

  let targetInbox = Object.values(nextWorkspace).find(
    (e): e is List => e.kind === 'list' && e.inbox,
  )
  if (!targetInbox) {
    const inboxId = v5('merge-target-inbox', opId)
    targetInbox = {
      id: inboxId,
      kind: 'list',
      title: '收件箱',
      inbox: true,
      order: 0,
    }
    nextWorkspace[inboxId] = targetInbox
  }

  const targetInboxSections = Object.values(nextWorkspace)
    .filter((e): e is Section => e.kind === 'section' && e.listId === targetInbox.id)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  let targetInboxDefaultSection = targetInboxSections[0]
  if (!targetInboxDefaultSection) {
    const primary = defaultSectionId(targetInbox.id)
    const secId = nextWorkspace[primary] ? v5('merge-default-section', opId) : primary
    targetInboxDefaultSection = {
      id: secId,
      kind: 'section',
      listId: targetInbox.id,
      title: '事项',
      order: targetInbox.order + 1,
    }
    nextWorkspace[secId] = targetInboxDefaultSection
  }

  const remap = (oldId: string) => v5(oldId, opId)
  const listMap = new Map<string, string>()
  const sectionMap = new Map<string, string>()
  const taskMap = new Map<string, string>()

  const sourceInbox = Object.values(backup.workspace).find(
    (e): e is List => e.kind === 'list' && e.inbox,
  )
  const sourceInboxDefaultSection = sourceInbox
    ? Object.values(backup.workspace)
        .filter((e): e is Section => e.kind === 'section' && e.listId === sourceInbox.id)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))[0]
    : undefined

  let addedLists = 0
  let addedSections = 0
  let addedTasks = 0
  let addedCompletedTasks = 0

  // 1. Map & insert lists.
  for (const entity of Object.values(backup.workspace)) {
    if (entity.kind !== 'list') continue
    if (entity.inbox) {
      listMap.set(entity.id, targetInbox.id)
      continue
    }
    const newId = remap(entity.id)
    listMap.set(entity.id, newId)
    nextWorkspace[newId] = {
      ...entity,
      id: newId,
      inbox: false,
      order: entity.order + orderOffset,
    }
    addedLists++
  }

  // 2. Map & insert sections.
  for (const entity of Object.values(backup.workspace)) {
    if (entity.kind !== 'section') continue
    if (
      sourceInboxDefaultSection &&
      entity.id === sourceInboxDefaultSection.id &&
      entity.title === '事项'
    ) {
      sectionMap.set(entity.id, targetInboxDefaultSection.id)
      continue
    }
    const newId = remap(entity.id)
    sectionMap.set(entity.id, newId)
    nextWorkspace[newId] = {
      ...entity,
      id: newId,
      listId: listMap.get(entity.listId) ?? targetInbox.id,
      order: entity.order + orderOffset,
    }
    addedSections++
  }

  // 3. Pre-assign all task IDs so parentId and previousId can be remapped in one pass.
  for (const entity of Object.values(backup.workspace)) {
    if (entity.kind === 'task') {
      taskMap.set(entity.id, remap(entity.id))
    }
  }

  // 4. Insert remapped tasks.
  for (const entity of Object.values(backup.workspace)) {
    if (entity.kind !== 'task') continue
    const newId = taskMap.get(entity.id)!
    const mapped: Task = {
      ...entity,
      id: newId,
      listId: listMap.get(entity.listId) ?? targetInbox.id,
      sectionId: entity.sectionId
        ? (sectionMap.get(entity.sectionId) ?? targetInboxDefaultSection.id)
        : targetInboxDefaultSection.id,
      parentId: entity.parentId ? (taskMap.get(entity.parentId) ?? null) : null,
      previousId: entity.previousId ? (taskMap.get(entity.previousId) ?? null) : null,
      order: entity.order + orderOffset,
    }
    nextWorkspace[newId] = mapped
    addedTasks++
  }

  if (Object.keys(nextWorkspace).length > MAX_BACKUP_ENTITIES) {
    throw new DomainError(`合并后工作区总条目超出上限（${MAX_BACKUP_ENTITIES} 条）`)
  }
  validateWorkspace(nextWorkspace)

  for (const entity of Object.values(backup.workspace)) {
    if (entity.kind === 'task') {
      const mapped = nextWorkspace[taskMap.get(entity.id)!] as Task
      if (progress(nextWorkspace, mapped).complete) addedCompletedTasks++
    }
  }

  // 5. Remap completionTimes.
  const addedCompletionTimes: Record<string, string> = {}
  for (const [oldId, at] of Object.entries(backup.completionTimes)) {
    const newId = taskMap.get(oldId)
    if (!newId) continue
    const task = nextWorkspace[newId]
    if (task?.kind === 'task' && progress(nextWorkspace, task).complete) {
      addedCompletionTimes[newId] = at
    }
  }

  // 6. Merge preferences (preserve existing global toggles; append deduped smartLists & templates).
  const collapsedSet = new Set(currentPrefs.collapsedTaskIds ?? [])
  for (const oldId of backup.preferences.collapsedTaskIds ?? []) {
    const mapped = taskMap.get(oldId)
    if (mapped && nextWorkspace[mapped]?.kind === 'task') collapsedSet.add(mapped)
  }
  const pinnedSet = new Set(currentPrefs.pinnedTaskIds ?? [])
  for (const oldId of backup.preferences.pinnedTaskIds ?? []) {
    const mapped = taskMap.get(oldId)
    if (mapped && nextWorkspace[mapped]?.kind === 'task') pinnedSet.add(mapped)
  }

  const existingSmartLists: SmartList[] = [...(currentPrefs.smartLists ?? [])]
  let addedSmartLists = 0
  for (const sl of backup.preferences.smartLists ?? []) {
    if (existingSmartLists.length >= 500) break
    const mappedListId = sl.listId ? (listMap.get(sl.listId) ?? null) : null
    const candidate: SmartList = {
      ...sl,
      id: v5('smartList:' + sl.id, opId),
      listId: mappedListId,
    }
    const duplicate = existingSmartLists.some(
      (item) =>
        item.title === candidate.title &&
        item.tag === candidate.tag &&
        item.listId === candidate.listId &&
        item.date === candidate.date &&
        item.status === candidate.status &&
        (item.priority ?? 'any') === (candidate.priority ?? 'any'),
    )
    if (!duplicate) {
      existingSmartLists.push(candidate)
      addedSmartLists++
    }
  }

  const existingTemplates: TaskTemplate[] = [...(currentPrefs.templates ?? [])]
  let addedTemplates = 0
  for (const tpl of backup.preferences.templates ?? []) {
    if (existingTemplates.length >= 500) break
    const candidate: TaskTemplate = {
      ...tpl,
      id: v5('template:' + tpl.id, opId),
    }
    const duplicate = existingTemplates.some(
      (item) => item.title === candidate.title && equal(item.items, candidate.items),
    )
    if (!duplicate) {
      existingTemplates.push(candidate)
      addedTemplates++
    }
  }

  const nextPrefs: Preferences = sanitizePreferences(nextWorkspace, {
    ...currentPrefs,
    collapsedTaskIds: [...collapsedSet],
    ...(pinnedSet.size > 0 || currentPrefs.pinnedTaskIds !== undefined
      ? { pinnedTaskIds: [...pinnedSet] }
      : {}),
    ...(existingSmartLists.length > 0 || currentPrefs.smartLists !== undefined
      ? { smartLists: existingSmartLists }
      : {}),
    ...(existingTemplates.length > 0 || currentPrefs.templates !== undefined
      ? { templates: existingTemplates }
      : {}),
  })

  return {
    workspace: nextWorkspace,
    preferences: nextPrefs,
    addedCompletionTimes,
    taskMap,
    stats: {
      lists: addedLists,
      sections: addedSections,
      tasks: addedTasks,
      completedTasks: addedCompletedTasks,
      smartLists: addedSmartLists,
      templates: addedTemplates,
    },
  }
}
