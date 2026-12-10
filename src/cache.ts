import Dexie, { liveQuery } from 'dexie'
import type { Table } from 'dexie'
import { useEffect, useState } from 'react'
import {
  applyDelta,
  prepare,
  validateWorkspace,
  DomainError,
} from '../shared/model.ts'
import type {
  Delta,
  Input,
  Mutation,
  Workspace,
  Fields,
} from '../shared/model.ts'
export type User = { id: string; username: string; role: string }
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export async function api<T = any>(
  path: string,
  method = 'GET',
  body?: unknown,
  uid?: string,
): Promise<T> {
  const r = await fetch('/api' + path, {
    method,
    cache: 'no-store',
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(uid ? { 'x-mintodo-account': uid } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await r.json()
  if (!r.ok) throw new ApiError(r.status, json.error || '请求失败')
  return json as T
}
type Pending = { mutation: Mutation; delta: Delta[]; undoDelta?: Delta[] }
export type Local = {
  uid: string
  cursor: number
  anchor?: string
  initialized: boolean
  confirmed: Workspace
  view: Workspace
  queue: Pending[]
  undo?: { op: string; id: string; delta: Delta[] }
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
    view = next
  }
  row.view = view
}
async function write(uid: string, fn: (s: Local) => void) {
  await db.transaction('rw', db.accounts, async () => {
    const row = (await db.accounts.get(uid)) ?? empty(uid)
    fn(row)
    await db.accounts.put(row)
  })
}
export async function edit(uid: string, input: Input, original?: Fields) {
  await write(uid, (row) => {
    const undo = input.action === 'undo' ? row.undo : undefined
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
    row.view = result
    row.queue.push({ mutation, delta: changes, undoDelta: undo?.delta })
    if (input.action === 'toggle')
      row.undo = { op: mutation.opId, id: input.id, delta: changes }
    else delete row.undo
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
export const forgetCache = (uid: string) => db.accounts.delete(uid)
export async function pendingCount(uid: string) {
  return (await db.accounts.get(uid))?.queue.length ?? 0
}
type Sync = {
  cursor: number
  anchor?: string
  workspace?: Workspace
  updates?: Record<string, Workspace[string] | null>
}
async function pull(uid: string) {
  const row = await db.accounts.get(uid)
  const result = await api<Sync>(
    '/sync' +
      (row?.initialized
        ? '?since=' + row.cursor + (row.anchor ? '&anchor=' + row.anchor : '')
        : ''),
    'GET',
    undefined,
    uid,
  )
  if (
    row?.initialized &&
    row.cursor === result.cursor &&
    !result.workspace &&
    !Object.keys(result.updates ?? {}).length
  )
    return
  await write(uid, (s) => {
    if (s.initialized && (s.cursor !== row?.cursor || s.anchor !== row?.anchor))
      return
    if (result.workspace) s.confirmed = result.workspace
    for (const [id, value] of Object.entries(result.updates ?? {})) {
      if (value) s.confirmed[id] = value
      else delete s.confirmed[id]
    }
    s.anchor = result.anchor
    s.cursor = result.cursor
    s.initialized = true
    rebuild(s)
  })
}
const running = new Map<string, Promise<void>>()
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
    if (navigator.locks)
      await navigator.locks.request('mintodo-sync-' + uid, work)
    else await work()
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
      s.queue[0] = { mutation, delta: changes, undoDelta: first.undoDelta }
      if (s.undo?.op === first.mutation.opId)
        s.undo = { id: mutation.command.id, op: mutation.opId, delta: changes }
    } else {
      s.queue.shift()
      if (s.undo?.op === first.mutation.opId) delete s.undo
    }
    delete s.conflict
    rebuild(s)
  })
}
export function useWorkspace(uid: string, onAuth: () => void) {
  const [data, setData] = useState<Local>(),
    [error, setError] = useState(''),
    [offline, setOffline] = useState(!navigator.onLine)
  useEffect(() => {
    let alive = true
    const sub = liveQuery(() => db.accounts.get(uid)).subscribe((v) => {
      if (alive) setData(v)
    })
    const refresh = async () => {
      if (!alive) return
      setOffline(!navigator.onLine)
      try {
        await sync(uid)
        if (alive) setError('')
      } catch (e) {
        if (alive) {
          if (e instanceof ApiError && e.status === 401) onAuth()
          else setError('暂时无法同步，将保留本机更改。')
        }
      }
    }
    void refresh()
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void refresh()
    }, 8000)
    window.addEventListener('online', refresh)
    window.addEventListener('offline', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      alive = false
      sub.unsubscribe()
      clearInterval(timer)
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [uid, onAuth])
  return { data, error, offline }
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
