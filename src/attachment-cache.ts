import Dexie, { type Table } from 'dexie'
import {
  MAX_ACCOUNT_IMAGE_BYTES, MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, MAX_IMAGE_PIXELS, MAX_TASK_IMAGES,
  type Attachment,
} from '../shared/attachments'
import type { Workspace } from '../shared/model'
import { api, ApiError } from './lib/api'

type Key = [string, string]
type CachedList = { uid: string; taskId: string; items: Attachment[]; generation?: string }
type CachedImage = { uid: string; id: string; blob: Blob; touched: number }
type ImageChange = { uid: string; taskId: string; id: string; created: string; blob?: Blob; failed?: boolean }
const store = new Dexie('mintodo-attachments') as Dexie & {
  lists: Table<CachedList, Key>
  images: Table<CachedImage, Key>
  changes: Table<ImageChange, Key>
}
store.version(1).stores({
  lists: '[uid+taskId],uid',
  images: '[uid+id],uid',
  changes: '[uid+id],[uid+taskId],uid',
})

const path = (taskId: string) => '/tasks/' + taskId + '/attachments'
const byTask = (uid: string, taskId: string) => store.changes.where('[uid+taskId]').equals([uid, taskId])
const accountControllers = new Map<string, AbortController>()

export function trackAttachmentAccount(uid: string) {
  const controller = new AbortController()
  accountControllers.set(uid, controller)
  return () => {
    controller.abort()
    if (accountControllers.get(uid) === controller) accountControllers.delete(uid)
  }
}
export const pendingAttachments = (uid: string) => store.changes.where('uid').equals(uid).count()

export async function localAttachmentSummary(uid: string): Promise<{
  exactCounts: Map<string, number>
  pendingAdded: Set<string>
}> {
  return store.transaction('r', store.lists, store.changes, async () => {
    const lists = await store.lists.where('uid').equals(uid).toArray()
    const changes = await store.changes.where('uid').equals(uid).toArray()
    const exactCounts = new Map<string, number>()
    const pendingByTask = new Map<string, ImageChange[]>()
    for (const change of changes) {
      let arr = pendingByTask.get(change.taskId)
      if (!arr) pendingByTask.set(change.taskId, arr = [])
      arr.push(change)
    }
    const pendingAdded = new Set<string>()
    for (const list of lists) {
      const taskChanges = pendingByTask.get(list.taskId) ?? []
      const pendingIds = new Set(taskChanges.map(change => change.id))
      const count = list.items.filter(item => !pendingIds.has(item.id)).length +
        taskChanges.filter(change => Boolean(change.blob)).length
      exactCounts.set(list.taskId, count)
    }
    for (const [taskId, taskChanges] of pendingByTask) {
      if (!exactCounts.has(taskId) && taskChanges.some(change => Boolean(change.blob)))
        pendingAdded.add(taskId)
    }
    return { exactCounts, pendingAdded }
  })
}

export async function clearAttachments(uid: string) {
  await store.transaction('rw', store.lists, store.images, store.changes, async () => {
    await store.lists.where('uid').equals(uid).delete()
    await store.images.where('uid').equals(uid).delete()
    await store.changes.where('uid').equals(uid).delete()
  })
}

export type LocalImage = Pick<Attachment, 'id' | 'created'> & { pending?: boolean; failed?: boolean }

export async function localAttachments(uid: string, taskId: string): Promise<LocalImage[]> {
  return store.transaction('r', store.lists, store.changes, async () => {
    const remote = (await store.lists.get([uid, taskId]))?.items ?? []
    const changes = await byTask(uid, taskId).toArray()
    const pending = new Map(changes.map(change => [change.id, change]))
    return [
      ...remote.filter(item => !pending.has(item.id)),
      ...changes.filter(item => item.blob).map(item => ({ ...item, pending: true })),
    ].sort(compareImages)
  })
}

function compareImages(a: LocalImage, b: LocalImage) {
  return a.created.localeCompare(b.created) || a.id.localeCompare(b.id)
}

export async function refreshAttachments(uid: string, taskId: string, signal?: AbortSignal) {
  const key: Key = [uid, taskId]
  const before = await store.lists.get(key)
  const items = await api<Attachment[]>(path(taskId), 'GET', undefined, uid, { signal, timeoutMs: 20_000 })
  if (signal?.aborted) return
  await store.transaction('rw', store.lists, store.images, async () => {
    const latest = await store.lists.get(key)
    if (latest?.generation !== before?.generation || signal?.aborted) return
    const currentIds = new Set(items.map(item => item.id))
    const removed = latest?.items.filter(item => !currentIds.has(item.id)) ?? []
    await store.images.bulkDelete(removed.map(item => [uid, item.id]))
    await store.lists.put({ uid, taskId, items, generation: crypto.randomUUID() })
  })
}

async function cacheImage(uid: string, id: string, blob: Blob) {
  await store.transaction('rw', store.images, async () => {
    await store.images.put({ uid, id, blob, touched: Date.now() })
    const items = await store.images.where('uid').equals(uid).sortBy('touched')
    let bytes = items.reduce((sum, item) => sum + item.blob.size, 0)
    for (const item of items) {
      if (bytes <= 24 * 1024 * 1024) break
      await store.images.delete([uid, item.id])
      bytes -= item.blob.size
    }
  })
}

export async function attachmentBlob(uid: string, taskId: string, id: string, signal: AbortSignal) {
  const pending = await store.changes.get([uid, id])
  if (pending?.blob) return pending.blob
  const cached = await store.images.get([uid, id])
  if (cached) {
    void store.images.update([uid, id], { touched: Date.now() }).catch(() => {})
    return cached.blob
  }
  if (!navigator.onLine) return
  const blob = await api<Blob>(path(taskId) + '/' + id, 'GET', undefined, uid, { response: 'blob', signal, timeoutMs: 30_000 })
  if (!signal.aborted) await cacheImage(uid, id, blob).catch(() => {})
  return blob
}

function encode(canvas: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法压缩这张图片')), type, quality)
  })
}

export async function compressAttachment(file: File) {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片')
  if (file.size > 32 * 1024 * 1024) throw new Error('所选图片不能超过 32 MiB')
  const image = await createImageBitmap(file).catch(() => { throw new Error('无法读取这张图片') })
  const canvas = document.createElement('canvas')
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法压缩这张图片')
    let scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(image.width, image.height),
      Math.sqrt(MAX_IMAGE_PIXELS / (image.width * image.height)))
    // Keep dimensions and sharp text first, then reduce quality or dimensions
    // in small steps when a picture still exceeds the upload limit.
    for (let attempt = 0; attempt < 5; attempt++, scale *= 0.82) {
      canvas.width = Math.max(1, Math.floor(image.width * scale))
      canvas.height = Math.max(1, Math.floor(image.height * scale))
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      const blob = await encode(canvas, 'image/webp', 0.94)
      if (blob.size <= MAX_IMAGE_BYTES) return blob
      if (blob.type === 'image/webp') {
        const smaller = await encode(canvas, 'image/webp', 0.86)
        if (smaller.size <= MAX_IMAGE_BYTES) return smaller
      }
    }
    throw new Error('压缩后的图片仍过大')
  } finally {
    image.close()
    canvas.width = canvas.height = 0
  }
}

export async function queueAttachment(uid: string, taskId: string, blob: Blob) {
  await store.transaction('rw', store.changes, store.lists, async () => {
    if ((await localAttachments(uid, taskId)).length >= MAX_TASK_IMAGES)
      throw new Error('单个事项最多添加 20 张图片')
    const queued = await store.changes.where('uid').equals(uid).toArray()
    if (queued.reduce((sum, item) => sum + (item.blob?.size ?? 0), blob.size) > MAX_ACCOUNT_IMAGE_BYTES)
      throw new Error('待上传图片已达到本机上限')
    await store.changes.add({ uid, taskId, id: crypto.randomUUID(), created: new Date().toISOString(), blob })
  })
}

export async function queueAttachmentRemoval(uid: string, taskId: string, id: string) {
  await store.transaction('rw', store.changes, store.images, async () => {
    await store.changes.put({ uid, taskId, id, created: new Date().toISOString() })
    await store.images.delete([uid, id])
  })
}

export async function flushAttachments(uid: string, confirmed: Workspace, taskQueueSettled: boolean) {
  const signal = accountControllers.get(uid)?.signal
  if (!signal || signal.aborted) return
  const changes = await store.changes.where('uid').equals(uid).sortBy('created')
  for (const change of changes) {
    if (!navigator.onLine || signal?.aborted) break
    const key: Key = [uid, change.id]
    // A new task still in the normal sync queue has no server attachment target.
    if (change.blob && confirmed[change.taskId]?.kind !== 'task') {
      if (taskQueueSettled) await store.changes.delete(key)
      continue
    }
    try {
      const options = { signal, timeoutMs: 30_000 }
      const meta = change.blob
        ? await api<Attachment>(path(change.taskId) + '/' + change.id, 'PUT', change.blob, uid, options)
        : (await api(path(change.taskId) + '/' + change.id, 'DELETE', undefined, uid, options), undefined)
      await store.transaction('rw', store.changes, store.lists, async () => {
        const listKey: Key = [uid, change.taskId]
        const items = (await store.lists.get(listKey))?.items.filter(item => item.id !== change.id) ?? []
        if (meta) items.push(meta)
        await store.lists.put({ uid, taskId: change.taskId, items, generation: crypto.randomUUID() })
        const current = await store.changes.get(key)
        if (current?.created === change.created && Boolean(current.blob) === Boolean(change.blob))
          await store.changes.delete(key)
      })
      if (meta && change.blob && !(await store.changes.get(key))) await cacheImage(uid, change.id, change.blob).catch(() => {})
    } catch (e) {
      if (signal?.aborted || !navigator.onLine) break
      if (e instanceof ApiError && [401, 426].includes(e.status)) throw e
      await store.changes.update(key, { failed: true })
    }
  }
}
