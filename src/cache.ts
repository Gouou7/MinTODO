import { api, ApiError } from './lib/api'
import { clearAttachments, flushAttachments, localAttachmentSummary, pendingAttachments, trackAttachmentAccount } from './attachment-cache'
export { api, ApiError } from './lib/api'
import Dexie, { liveQuery } from 'dexie'
import type { Table } from 'dexie'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  applyDelta,
  prepare,
  validateWorkspace,
  DomainError,
  equal,
} from '../shared/model.ts'
import { completionDelta, type CompletionDelta, type CompletionTimes } from '../shared/completions.ts'
import { applyPreference, defaultPreferences, type PreferenceChange, type Preferences } from '../shared/preferences.ts'
import { buildBackupPayload, type BackupPayload, type ImportMode } from '../shared/backup.ts'
import type {
  Delta,
  Input,
  Mutation,
  Workspace,
  Fields,
} from '../shared/model.ts'
export type User = {
  id: string
  username: string
  displayName?: string
  avatar?: string | null
  role: string
}
type Pending = {
  mutation: Mutation
  delta: Delta[]
  undoDelta?: Delta[]
  undoTimes?: CompletionTimes
  completion?: CompletionDelta
}
type UndoEntry = { op: string; id: string; delta: Delta[]; completion?: CompletionDelta }
export type Local = {
  uid: string
  cursor: number
  anchor?: string
  initialized: boolean
  confirmed: Workspace
  view: Workspace
  queue: Pending[]
  undo?: UndoEntry
  undoHistory?: UndoEntry[]
  completionTimes?: CompletionTimes
  confirmedCompletionTimes?: CompletionTimes
  preferences?: Preferences
  preferenceQueue?: PreferenceChange[]
  attachmentTaskIds?: string[]
  conflict?: string
}
const db = new Dexie('mintodo-v1') as Dexie & { accounts: Table<Local, string> }
db.version(1).stores({ accounts: 'uid' })
const empty = (uid: string): Local => ({
  uid,
  cursor: 0,
  initialized: false,
  confirmed: {},
  view: {},
  queue: [],
})
function rebuild(row: Local) {
  let view = row.confirmed
  const times = { ...row.confirmedCompletionTimes }
  for (const pending of row.queue) {
    const next = applyDelta(view, pending.delta)
    try {
      validateWorkspace(next)
    } catch (e) {
      // Opposite offline moves can create a cycle when overlaid on a new server tree.
      // Keep the draft queued and show the last structurally valid tree until resolved.
      if (e instanceof DomainError) break
      throw e
    }
    const completion = completionDelta(view, next, times,
      pending.mutation.occurredAt ?? new Date().toISOString(), pending.undoTimes)
    updateCompletionTimes(times, completion.after)
    view = next
  }
  row.view = view
  row.completionTimes = times
}
function updateCompletionTimes(times: CompletionTimes, updates: CompletionTimes) {
  for (const [id, at] of Object.entries(updates)) {
    if (at) times[id] = at
    else delete times[id]
  }
}
async function write(uid: string, fn: (s: Local) => void) {
  await db.transaction('rw', db.accounts, async () => {
    const row = (await db.accounts.get(uid)) ?? empty(uid)
    fn(row)
    await db.accounts.put(row)
  })
}
export type StoragePersistence = 'persisted' | 'not-persisted' | 'unsupported'
let persistRequested = false
export async function getStoragePersistence(): Promise<StoragePersistence> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persisted) {
    return 'unsupported'
  }
  try {
    return (await navigator.storage.persisted()) ? 'persisted' : 'not-persisted'
  } catch {
    return 'unsupported'
  }
}
export async function ensurePersistentStorage(force = false): Promise<StoragePersistence> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return 'unsupported'
  }
  if (!force && persistRequested) return getStoragePersistence()
  persistRequested = true
  try {
    if (await navigator.storage.persisted?.()) return 'persisted'
    return (await navigator.storage.persist()) ? 'persisted' : 'not-persisted'
  } catch {
    return 'unsupported'
  }
}

export async function edit(uid: string, input: Input, original?: Fields) {
  void ensurePersistentStorage()
  await write(uid, (row) => {
    const undo = input.action === 'undo' ? row.undo : undefined
    if (input.action === 'undo' && (!undo || (input.target && input.target !== undo.op)))
      throw new DomainError('该操作已无法撤销', 409)
    const { mutation, result, changes } = prepare(
      row.view,
      { ...input, ...(undo ? { target: undo.op } : {}) },
      row.cursor,
      undo?.delta,
    )
    if (original && Object.keys(original).length) {
      const guard = mutation.guards.find((g) => g.id === input.id)
      if (guard?.fields) Object.assign(guard.fields, original)
      else mutation.guards.push({ id: input.id, fields: original })
    }
    if (!changes.length) return
    mutation.occurredAt = new Date().toISOString()
    const times = row.completionTimes ??= {}
    const undoTimes = undo ? undo.completion?.before ?? {} : undefined
    const completion = completionDelta(row.view, result, times, mutation.occurredAt, undoTimes)
    updateCompletionTimes(times, completion.after)
    row.view = result
    row.queue.push({ mutation, delta: changes, undoDelta: undo?.delta, undoTimes, completion })
    const history = [...(row.undoHistory ?? (row.undo ? [row.undo] : []))]
    if (undo) history.pop()
    else if (input.kind === undefined || input.kind === 'task')
      history.push({ op: mutation.opId, id: input.id, delta: changes, completion })
    row.undoHistory = history.slice(-20)
    row.undo = row.undoHistory.at(-1)
  })
}
export function undoLast(row: Local) {
  if (row.undo)
    return edit(row.uid, {
      action: 'undo',
      id: row.undo.id,
      target: row.undo.op,
    })
}
export async function forgetCache(uid: string) {
  await clearAttachments(uid)
  await db.accounts.delete(uid)
}
export async function localBackupState(uid: string): Promise<{
  pending: number
  conflict: boolean
  taskCount: number
  customListCount: number
  snapshot: BackupPayload | null
}> {
  const [row, imagesPending] = await Promise.all([db.accounts.get(uid), pendingAttachments(uid)])
  if (!row || !row.initialized) {
    return {
      pending: (row?.queue.length ?? 0) + (row?.preferenceQueue?.length ?? 0) + imagesPending,
      conflict: Boolean(row?.conflict),
      taskCount: 0,
      customListCount: 0,
      snapshot: null,
    }
  }
  let taskCount = 0
  let customListCount = 0
  for (const entity of Object.values(row.view)) {
    if (entity.kind === 'task') taskCount++
    else if (entity.kind === 'list' && !entity.inbox) customListCount++
  }
  return {
    pending: row.queue.length + (row.preferenceQueue?.length ?? 0) + imagesPending,
    conflict: Boolean(row.conflict),
    taskCount,
    customListCount,
    snapshot: buildBackupPayload(
      row.view,
      effectivePreferences(row),
      row.completionTimes ?? {},
    ),
  }
}
export async function syncAll(uid: string) {
  await sync(uid)
  await syncPreferences(uid)
}
export async function refreshAfterImport(uid: string, mode: ImportMode) {
  if (mode === 'replace') {
    await clearAttachments(uid)
    await write(uid, (row) => {
      row.queue = []
      row.preferenceQueue = []
      row.undo = undefined
      row.undoHistory = []
      delete row.conflict
      row.initialized = false
    })
  }
  await syncAll(uid)
}
export async function pendingCount(uid: string) {
  const [row, imagesPending] = await Promise.all([db.accounts.get(uid), pendingAttachments(uid)])
  return (row?.queue.length ?? 0) + (row?.preferenceQueue?.length ?? 0) + imagesPending
}
export async function pendingCounts(uids: string[]): Promise<Record<string, number>> {
  const rows = await db.accounts.bulkGet(uids)
  const out: Record<string, number> = {}
  for (let i = 0; i < uids.length; i++) {
    const row = rows[i]
    out[uids[i]] = (row?.queue.length ?? 0) + (row?.preferenceQueue?.length ?? 0) + await pendingAttachments(uids[i])
  }
  return out
}
type Sync = {
  cursor: number
  anchor?: string
  workspace?: Workspace
  updates?: Record<string, Workspace[string] | null>
  completionTimes?: CompletionTimes
  attachmentTaskIds?: string[]
}
async function pull(uid: string) {
  const row = await db.accounts.get(uid)
  const initialized = row?.initialized && row.confirmedCompletionTimes !== undefined
  const result = await api<Sync>(
    '/sync' +
      (initialized
        ? '?since=' + row.cursor + (row.anchor ? '&anchor=' + row.anchor : '')
        : ''),
    'GET',
    undefined,
    uid,
  )
  const attachmentIdsChanged =
    Array.isArray(result.attachmentTaskIds) &&
    !equal(row?.attachmentTaskIds ?? [], result.attachmentTaskIds)
  if (
    row?.initialized &&
    row.cursor === result.cursor &&
    !result.workspace &&
    !Object.keys(result.updates ?? {}).length &&
    !attachmentIdsChanged
  )
    return
  await write(uid, (s) => {
    if (s.initialized && (s.cursor !== row?.cursor || s.anchor !== row?.anchor))
      return
    if (result.workspace) {
      s.confirmed = result.workspace
      s.confirmedCompletionTimes = {}
    }
    updateCompletionTimes(s.confirmedCompletionTimes ??= {}, result.completionTimes ?? {})
    for (const [id, value] of Object.entries(result.updates ?? {})) {
      if (value) s.confirmed[id] = value
      else delete s.confirmed[id]
    }
    if (Array.isArray(result.attachmentTaskIds))
      s.attachmentTaskIds = result.attachmentTaskIds
    s.anchor = result.anchor
    s.cursor = result.cursor
    s.initialized = true
    rebuild(s)
  })
}
const running = new Map<string, Promise<void>>()
export async function syncNewAttachments(uid: string) {
  await running.get(uid)?.catch(() => {})
  await sync(uid)
}

export function sync(uid: string): Promise<void> {
  const active = running.get(uid)
  if (active) return active
  async function work() {
    if (!navigator.onLine) return
    await pull(uid)
    for (;;) {
      const row = await db.accounts.get(uid),
        first = row?.queue[0]
      if (!row || row.conflict || !first) break
      try {
        await api('/operations', 'POST', first.mutation, uid)
      } catch (e) {
        if (e instanceof ApiError && [400, 404, 409].includes(e.status)) {
          await pull(uid)
          await write(uid, (s) => {
            if (s.queue[0]?.mutation.opId === first.mutation.opId)
              s.conflict = (e as Error).message
          })
          break
        }
        throw e
      }
      // Keep optimistic edits until the matching confirmed state is durable.
      await pull(uid)
      await write(uid, (s) => {
        s.queue = s.queue.filter((p) => p.mutation.opId !== first.mutation.opId)
        rebuild(s)
      })
    }
  }
  const task = (async () => {
    const syncAccount = async () => {
      await work()
      const row = await db.accounts.get(uid)
      if (row && navigator.onLine) await flushAttachments(uid, row.confirmed, !row.conflict && row.queue.length === 0)
    }
    if (navigator.locks)
      await navigator.locks.request('mintodo-sync-' + uid, syncAccount)
    else await syncAccount()
  })().finally(() => running.delete(uid))
  running.set(uid, task)
  return task
}
export async function resolveConflict(uid: string, local: boolean) {
  await write(uid, (s) => {
    const first = s.queue[0]
    if (!first || !s.conflict) return
    if (local) {
      let command = first.mutation.command
      // If the remote server deleted the entity while we edited it locally, recreate it instead of failing with 404.
      if (command.action === 'edit' && !s.confirmed[command.id]) {
        const draft = first.delta.find((d) => d.id === command.id)?.after
        if (draft) {
          if (draft.kind === 'task') {
            const inbox = Object.values(s.confirmed).find(
              (e) => e.kind === 'list' && e.inbox,
            )
            const listExists = s.confirmed[draft.listId]?.kind === 'list'
            const listId = listExists ? draft.listId : inbox?.id
            if (listId) {
              const sectionValid =
                listExists &&
                !!draft.sectionId &&
                s.confirmed[draft.sectionId]?.kind === 'section'
              const parentValid =
                listExists &&
                !!draft.parentId &&
                s.confirmed[draft.parentId]?.kind === 'task'
              command = {
                action: 'create',
                kind: 'task',
                id: draft.id,
                values: {
                  title: draft.title,
                  order: draft.order,
                  listId,
                  sectionId: sectionValid ? draft.sectionId : null,
                  parentId: parentValid ? draft.parentId : null,
                  notes: draft.notes,
                  due: draft.due,
                  time: draft.time,
                  zone: draft.zone,
                  remindAt: draft.remindAt,
                  location: draft.location,
                  tags: draft.tags,
                  repeat: draft.repeat,
                },
              }
            }
          } else if (draft.kind === 'list') {
            command = {
              action: 'create',
              kind: 'list',
              id: draft.id,
              values: { title: draft.title, order: draft.order },
            }
          } else if (
            draft.kind === 'section' &&
            s.confirmed[draft.listId]?.kind === 'list'
          ) {
            command = {
              action: 'create',
              kind: 'section',
              id: draft.id,
              values: {
                title: draft.title,
                order: draft.order,
                listId: draft.listId,
              },
            }
          }
        }
      }
      const { mutation, changes } = prepare(
        s.confirmed,
        command,
        s.cursor,
        first.undoDelta,
      )
      mutation.occurredAt = first.mutation.occurredAt
      const completion = completionDelta(s.confirmed, applyDelta(s.confirmed, changes),
        s.confirmedCompletionTimes ?? {}, mutation.occurredAt ?? new Date().toISOString(),
        first.undoTimes)
      s.queue[0] = { ...first, mutation, delta: changes, completion }
      s.undoHistory = (s.undoHistory ?? (s.undo ? [s.undo] : [])).map(entry =>
        entry.op === first.mutation.opId
          ? { id: mutation.command.id, op: mutation.opId, delta: changes, completion }
          : entry)
      s.undo = s.undoHistory.at(-1)
    } else {
      s.queue.shift()
      s.undoHistory = (s.undoHistory ?? (s.undo ? [s.undo] : []))
        .filter(entry => entry.op !== first.mutation.opId)
      s.undo = s.undoHistory.at(-1)
    }
    delete s.conflict
    rebuild(s)
  })
}
export function effectivePreferences(data?: Local) {
  return (data?.preferenceQueue ?? []).reduce(applyPreference, data?.preferences ?? defaultPreferences)
}

export async function savePreference(uid: string, change: Omit<PreferenceChange, 'opId'>) {
  await write(uid, row => {
    (row.preferenceQueue ??= []).push({ ...change, opId: crypto.randomUUID() })
  })
  void syncPreferences(uid).catch(() => {})
}

const preferenceSync = new Map<string, Promise<void>>()
function syncPreferences(uid: string): Promise<void> {
  const active = preferenceSync.get(uid)
  if (active) return active
  async function work() {
    if (!navigator.onLine) return
    let next = await api<Preferences>('/account/preferences', 'GET', undefined, uid)
    for (;;) {
      const row = await db.accounts.get(uid)
      const change = row?.preferenceQueue?.[0]
      if (!change) break
      const newTasks = new Set(row.queue.flatMap(p => p.delta
        .filter(d => !d.before && d.after?.kind === 'task').map(d => d.id)))
      if ((change.collapsed ?? []).concat(change.pinned ? [change.pinned] : [])
        .some(([id, enabled]) => enabled && newTasks.has(id) && !row.confirmed[id]))
        break
      next = await api<Preferences>('/account/preferences', 'PATCH', change, uid)
      await write(uid, latest => {
        latest.preferences = next
        latest.preferenceQueue = latest.preferenceQueue?.filter(p => p.opId !== change.opId)
      })
    }
    await db.transaction('rw', db.accounts, async () => {
      const row = (await db.accounts.get(uid)) ?? empty(uid)
      if (equal(row.preferences, next)) return
      row.preferences = next
      await db.accounts.put(row)
    })
  }
  const task = (async () => {
    if (navigator.locks) await navigator.locks.request('mintodo-preferences-' + uid, work)
    else await work()
  })().finally(() => preferenceSync.delete(uid))
  preferenceSync.set(uid, task)
  return task
}

export function useWorkspace(uid: string, onAuth: () => void, syncEnabled = true) {
  const [data, setData] = useState<Local>(),
    [error, setError] = useState(''),
    [imagesPending, setImagesPending] = useState(0),
    [localImages, setLocalImages] = useState<{ exactCounts: Map<string, number>; pendingAdded: Set<string> }>(() => ({
      exactCounts: new Map(),
      pendingAdded: new Set(),
    })),
    [offline, setOffline] = useState(!navigator.onLine)
  const refreshRef = useRef<() => Promise<boolean>>(async () => false)
  const retrySync = useCallback(() => refreshRef.current(), [])
  useEffect(() => {
    let alive = true
    const sub = liveQuery(() => db.accounts.get(uid)).subscribe((v) => {
      if (alive) setData(v)
    })
    const imageSub = liveQuery(() => pendingAttachments(uid)).subscribe({
      next: count => { if (alive) setImagesPending(count) },
      error: () => {},
    })
    const summarySub = liveQuery(() => localAttachmentSummary(uid)).subscribe({
      next: summary => { if (alive) setLocalImages(summary) },
      error: () => {},
    })
    void ensurePersistentStorage()
    return () => {
      alive = false
      sub.unsubscribe()
      imageSub.unsubscribe()
      summarySub.unsubscribe()
    }
  }, [uid])
  const imageTaskIds = useMemo<ReadonlySet<string>>(() => {
    const ids = new Set<string>(data?.attachmentTaskIds ?? [])
    for (const [taskId, count] of localImages.exactCounts) {
      if (count > 0) ids.add(taskId)
      else ids.delete(taskId)
    }
    for (const taskId of localImages.pendingAdded) ids.add(taskId)
    return ids
  }, [data?.attachmentTaskIds, localImages])
  useEffect(() => {
    if (!syncEnabled) {
      const updateOnline = () => setOffline(!navigator.onLine)
      refreshRef.current = async () => {
        updateOnline()
        return false
      }
      updateOnline()
      window.addEventListener('online', updateOnline)
      window.addEventListener('offline', updateOnline)
      return () => {
        refreshRef.current = async () => false
        window.removeEventListener('online', updateOnline)
        window.removeEventListener('offline', updateOnline)
      }
    }
    let alive = true
    const untrackAttachments = trackAttachmentAccount(uid)
    const refresh = async (): Promise<boolean> => {
      if (!alive) return false
      setOffline(!navigator.onLine)
      void syncPreferences(uid).catch(() => {})
      try {
        await sync(uid)
        if (alive) setError('')
        return true
      } catch (e) {
        if (alive) {
          if (e instanceof ApiError && e.status === 401) onAuth()
          else setError('暂时无法同步，将保留本机更改。')
        }
        return false
      }
    }
    refreshRef.current = refresh
    void refresh()
    let source: EventSource | null = null
    let sseConnected = false
    const connectEvents = () => {
      if (!alive || !navigator.onLine || typeof EventSource === 'undefined') return
      source?.close()
      source = new EventSource('/api/events?account=' + encodeURIComponent(uid))
      source.onopen = () => {
        sseConnected = true
      }
      source.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data) as { cursor?: number }
          if (typeof payload.cursor === 'number') {
            void db.accounts.get(uid).then((row) => {
              if (alive && (!row || row.cursor !== payload.cursor)) {
                void refresh()
              }
            })
          }
        } catch {
          // ignore malformed SSE payloads
        }
      }
      source.addEventListener('auth-revoked', () => {
        if (alive) onAuth()
      })
      source.onerror = () => {
        sseConnected = false
      }
    }
    connectEvents()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refresh()
        if (!sseConnected) connectEvents()
      }
    }
    const onOnline = () => {
      void refresh()
      connectEvents()
    }
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden' && !sseConnected) void refresh()
    }, 10000)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      alive = false
      refreshRef.current = async () => false
      untrackAttachments()
      source?.close()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [uid, onAuth, syncEnabled])
  return { data, error, offline, imagesPending, imageTaskIds, retrySync }
}
export async function derivedSecret(username: string, password: string) {
  const enc = new TextEncoder(),
    key = await crypto.subtle.importKey(
      'raw',
      enc.encode(password),
      'PBKDF2',
      false,
      ['deriveBits'],
    )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      iterations: 310000,
      salt: enc.encode('MinTODO/account/v1/' + username.trim().toLowerCase()),
    },
    key,
    256,
  )
  return Array.from(new Uint8Array(bits), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('')
}
