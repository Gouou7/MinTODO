import { z } from 'zod'
import { prioritySchema, zoneSchema } from './model.ts'

export const startView = z.enum(['inbox', 'today', 'last'])
export const trashRetention = z.enum(['7d', '30d', '365d', 'forever', 'off'])
export type TrashRetention = z.infer<typeof trashRetention>
export const completedVisibility = z.enum(['1d', '3d', '7d', '30d', 'all', 'off'])
export type CompletedVisibility = z.infer<typeof completedVisibility>
export const showCompletedSetting = z.union([z.boolean(), completedVisibility])
export type ShowCompletedSetting = z.infer<typeof showCompletedSetting>

export function resolveCompletedVisibility(
  value: ShowCompletedSetting | undefined,
): CompletedVisibility {
  if (value === true) return 'all'
  if (value === false) return 'off'
  return value ?? '7d'
}
const taskId = z.string().uuid()
export const smartListSchema = z.object({
  id: taskId,
  title: z.string().trim().min(1).max(100),
  tag: z.string().max(100),
  listId: taskId.nullable(),
  date: z.enum(['any', 'today', 'upcoming', 'none']),
  status: z.enum(['any', 'open', 'done']),
  priority: z.enum(['any', 'high', 'medium', 'low', 'none']).optional(),
}).strict()
export const templateSchema = z.object({
  id: taskId,
  title: z.string().trim().min(1).max(500),
  items: z.array(z.object({
    title: z.string().trim().min(1).max(500),
    notes: z.string().max(50000),
    tags: z.array(z.string().max(100)).max(100),
    priority: prioritySchema.optional(),
    parent: z.number().int().nonnegative().nullable(),
    offset: z.number().int().nullable(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  }).strict()).min(1).max(500),
}).strict().refine(t => t.items.every((item, i) =>
  (item.parent === null || item.parent < i) && (item.time === null || item.offset !== null)))
export type SmartList = z.infer<typeof smartListSchema>
export type TaskTemplate = z.infer<typeof templateSchema>
export const preferencesSchema = z.object({
  showCompleted: showCompletedSetting.default('7d'),
  startView: startView.default('inbox'),
  timeZone: zoneSchema.optional(),
  collapsedTaskIds: z.array(taskId).max(50000).default([]),
  pinnedTaskIds: z.array(taskId).max(50000).optional(),
  smartLists: z.array(smartListSchema).max(500).optional(),
  templates: z.array(templateSchema).max(500).optional(),
  trashRetention: trashRetention.optional(),
}).strict()
export const preferenceChange = z.object({
  opId: z.string().uuid(),
  showCompleted: showCompletedSetting.optional(),
  startView: startView.optional(),
  timeZone: zoneSchema.optional(),
  collapsed: z.array(z.tuple([taskId, z.boolean()])).max(10000).optional(),
  pinned: z.tuple([taskId, z.boolean()]).optional(),
  smartList: z.union([smartListSchema, z.object({ id: taskId, remove: z.literal(true) }).strict()]).optional(),
  template: z.union([templateSchema, z.object({ id: taskId, remove: z.literal(true) }).strict()]).optional(),
  trashRetention: trashRetention.optional(),
}).strict()

export type PreferenceChange = z.infer<typeof preferenceChange>
export type Preferences = {
  showCompleted: ShowCompletedSetting
  startView: z.infer<typeof startView>
  timeZone?: string
  collapsedTaskIds: string[]
  pinnedTaskIds?: string[]
  smartLists?: SmartList[]
  templates?: TaskTemplate[]
  trashRetention?: TrashRetention
}
export const defaultPreferences: Preferences = {
  showCompleted: '7d',
  startView: 'inbox',
  collapsedTaskIds: [],
}

export function applyPreference(prefs: Preferences, change: PreferenceChange): Preferences {
  const ids = new Set(prefs.collapsedTaskIds)
  for (const [id, closed] of change.collapsed ?? []) {
    if (closed) ids.add(id)
    else ids.delete(id)
  }
  const next = {
    ...prefs,
    showCompleted: change.showCompleted ?? prefs.showCompleted,
    startView: change.startView ?? prefs.startView,
    ...(change.timeZone !== undefined ? { timeZone: change.timeZone } : {}),
    ...(change.trashRetention !== undefined ? { trashRetention: change.trashRetention } : {}),
    collapsedTaskIds: [...ids],
  }
  if (change.pinned) {
    const pinned = new Set(prefs.pinnedTaskIds)
    const [id, pin] = change.pinned
    if (pin) pinned.add(id)
    else pinned.delete(id)
    next.pinnedTaskIds = [...pinned]
  }
  if (change.smartList) next.smartLists = updateItems(prefs.smartLists, change.smartList)
  if (change.template) next.templates = updateItems(prefs.templates, change.template)
  return next
}

function updateItems<T extends { id: string }>(items: T[] = [], change: T | { id: string; remove: true }) {
  if ('remove' in change) return items.filter(item => item.id !== change.id)
  return items.some(item => item.id === change.id)
    ? items.map(item => (item.id === change.id ? change : item))
    : [...items, change]
}

export function summarizeDeviceLabel(label: string) {
  const ua = label.trim()
  if (!ua) return '未知设备'
  const os = /iphone/i.test(ua)
    ? 'iPhone'
    : /ipad/i.test(ua)
      ? 'iPad'
      : /android/i.test(ua)
        ? 'Android'
        : /windows/i.test(ua)
          ? 'Windows'
          : /macintosh|mac os x/i.test(ua)
            ? 'macOS'
            : /linux/i.test(ua)
              ? 'Linux'
              : ''
  const client = /electron\//i.test(ua)
    ? '桌面客户端'
    : /edg\//i.test(ua)
      ? 'Edge'
      : /opr\/|opera/i.test(ua)
        ? 'Opera'
        : /firefox\//i.test(ua)
          ? 'Firefox'
          : /chrome\/|crios\//i.test(ua)
            ? 'Chrome'
            : /safari\//i.test(ua)
              ? 'Safari'
              : ''
  if (os && client) return `${os} · ${client}`
  if (os) return os
  if (client) return client
  return ua.length > 32 ? `${ua.slice(0, 32)}…` : ua
}
