import { DomainError } from '../shared/model.ts'
import {
  IMAGE_TYPES, MAX_ACCOUNT_IMAGE_BYTES, MAX_ACCOUNT_IMAGES, MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE, MAX_IMAGE_PIXELS, MAX_TASK_IMAGES,
  type Attachment, type ImageType,
} from '../shared/attachments.ts'
import type { DB } from './store.ts'

export type AttachmentFile = Attachment & { data: Uint8Array }

function imageDimensions(mime: ImageType, b: Buffer): [number, number] | undefined {
  if (mime === 'image/png' && b.length >= 45 &&
    b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    b.toString('ascii', 12, 16) === 'IHDR' &&
    b.toString('ascii', b.length - 8, b.length - 4) === 'IEND') {
    return [b.readUInt32BE(16), b.readUInt32BE(20)]
  }
  if (mime === 'image/webp' && b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' &&
    b.readUInt32LE(4) === b.length - 8 && b.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = b.toString('ascii', 12, 16)
    if (chunk === 'VP8X' && !(b[20] & 2)) return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1]
    if (chunk === 'VP8L' && b[20] === 0x2f) {
      const bits = b.readUInt32LE(21)
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1]
    }
    if (chunk === 'VP8 ' && b[23] === 0x9d && b[24] === 1 && b[25] === 0x2a)
      return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff]
  }
  if (mime === 'image/jpeg' && b.length >= 16 && b.readUInt16BE(0) === 0xffd8 &&
    b.readUInt16BE(b.length - 2) === 0xffd9) {
    let i = 2
    while (i + 8 < b.length && b[i++] === 0xff) {
      while (b[i] === 0xff) i++
      const marker = b[i++]
      if (i + 7 >= b.length || marker === 0xda || marker === 0xd9) break
      const length = b.readUInt16BE(i)
      if (length < 2 || i + length > b.length) break
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8)
        return [b.readUInt16BE(i + 5), b.readUInt16BE(i + 3)]
      i += length
    }
  }
}

export function validateImage(mime: string, bytes: Uint8Array): asserts mime is ImageType {
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new DomainError('压缩后的图片不能超过 3 MiB', 413)
  if (!(IMAGE_TYPES as readonly string[]).includes(mime)) throw new DomainError('不支持此图片格式', 415)
  const size = imageDimensions(mime as ImageType, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  if (!size || size.some(n => n < 1 || n > MAX_IMAGE_EDGE) || size[0] * size[1] > MAX_IMAGE_PIXELS)
    throw new DomainError('图片无效或尺寸过大')
}

const metadata = 'id, task AS taskId, mime, length(data) AS bytes, created'

export function listAttachments(db: DB, uid: string, taskId: string): Attachment[] {
  return db.prepare(`SELECT ${metadata} FROM attachments
    WHERE uid=? AND task=? AND deleted_op IS NULL ORDER BY created,id`).all(uid, taskId) as Attachment[]
}

export function readAttachment(db: DB, uid: string, taskId: string, id: string): AttachmentFile {
  const file = db.prepare(`SELECT ${metadata}, data FROM attachments
    WHERE uid=? AND task=? AND id=? AND deleted_op IS NULL`).get(uid, taskId, id)
  if (!file) throw new DomainError('找不到图片', 404)
  return file as AttachmentFile
}

export function attachmentCounts(db: DB, uid: string) {
  const rows = db.prepare(`SELECT task,count(*) AS total FROM attachments
    WHERE uid=? AND deleted_op IS NULL GROUP BY task`).all(uid)
  return new Map(rows.map(row => [String(row.task), Number(row.total)]))
}

export function accountAttachments(db: DB, uid: string): AttachmentFile[] {
  return db.prepare(`SELECT ${metadata}, data FROM attachments
    WHERE uid=? AND deleted_op IS NULL ORDER BY task,created,id`).all(uid) as AttachmentFile[]
}

export function checkAttachmentQuota(db: DB, uid: string, added: readonly { bytes: number }[]) {
  const row = db.prepare("SELECT count(*) AS total, coalesce(sum(length(data)),0) AS bytes FROM attachments WHERE uid=? AND deleted_op IS NOT ''").get(uid)!
  if (Number(row.total) + added.length > MAX_ACCOUNT_IMAGES ||
    Number(row.bytes) + added.reduce((sum, file) => sum + file.bytes, 0) > MAX_ACCOUNT_IMAGE_BYTES)
    throw new DomainError('此账户的图片存储空间已满', 413)
}

export function insertAttachment(db: DB, uid: string, file: AttachmentFile) {
  db.prepare('INSERT INTO attachments(uid,task,id,mime,data,created) VALUES(?,?,?,?,?,?)')
    .run(uid, file.taskId, file.id, file.mime, file.data, file.created)
}

export function putAttachment(db: DB, uid: string, taskId: string, id: string, mime: string, data: Uint8Array) {
  validateImage(mime, data)
  const task = db.prepare("SELECT 1 FROM objects WHERE uid=? AND id=? AND json_extract(data, '$.kind')='task'").get(uid, taskId)
  if (!task) throw new DomainError('找不到事项', 404)
  const existing = db.prepare(`SELECT ${metadata}, data, deleted_op FROM attachments WHERE uid=? AND id=?`).get(uid, id)
  if (existing) {
    const file = existing as AttachmentFile & { deleted_op: string | null }
    if (file.deleted_op || file.taskId !== taskId || file.mime !== mime || !Buffer.from(file.data).equals(data))
      throw new DomainError('图片标识已被使用', 409)
    return listAttachments(db, uid, taskId).find(item => item.id === id)!
  }
  if (listAttachments(db, uid, taskId).length >= MAX_TASK_IMAGES)
    throw new DomainError('单个事项最多添加 20 张图片', 409)
  const file = { id, taskId, mime, bytes: data.byteLength, created: new Date().toISOString() }
  checkAttachmentQuota(db, uid, [file])
  insertAttachment(db, uid, { ...file, data })
  return file
}

export function removeAttachment(db: DB, uid: string, taskId: string, id: string) {
  // Keep a small tombstone so an upload retry cannot resurrect a removed image.
  db.prepare(`UPDATE attachments SET data=X'', deleted_op='', created=?
    WHERE uid=? AND task=? AND id=? AND deleted_op IS NOT ''`).run(new Date().toISOString(), uid, taskId, id)
}
