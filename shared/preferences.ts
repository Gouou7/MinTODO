import { z } from 'zod'
import { prioritySchema, zoneSchema } from './model.ts'

export const startView = z.enum(['inbox', 'today', 'last'])
const taskId = z.string().uuid()
const smartList = z.object({
  id: taskId,
  title: z.string().trim().min(1).max(100),
  tag: z.string().max(100),
  listId: taskId.nullable(),
  date: z.enum(['any', 'today', 'upcoming', 'none']),
  status: z.enum(['any', 'open', 'done']),
  priority: z.enum(['any', 'high', 'medium', 'low', 'none']).optional(),
}).strict()
const template = z.object({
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
export type SmartList = z.infer<typeof smartList>
export type TaskTemplate = z.infer<typeof template>
export const preferenceChange = z.object({
  opId: z.string().uuid(),
  showCompleted: z.boolean().optional(),
  startView: startView.optional(),
  timeZone: zoneSchema.optional(),
  collapsed: z.array(z.tuple([taskId, z.boolean()])).max(10000).optional(),
  pinned: z.tuple([taskId, z.boolean()]).optional(),
  smartList: z.union([smartList, z.object({ id: taskId, remove: z.literal(true) }).strict()]).optional(),
  template: z.union([template, z.object({ id: taskId, remove: z.literal(true) }).strict()]).optional(),
}).strict()

export type PreferenceChange = z.infer<typeof preferenceChange>
export type Preferences = {
  showCompleted: boolean
  startView: z.infer<typeof startView>
  timeZone?: string
  collapsedTaskIds: string[]
  pinnedTaskIds?: string[]
  smartLists?: SmartList[]
  templates?: TaskTemplate[]
}
export const defaultPreferences: Preferences = {
  showCompleted: false,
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
