import { createHash } from 'node:crypto'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { z } from 'zod'
import { DomainError } from '../shared/model.ts'
import { MAX_BACKUP_BYTES, parseAndNormalizeBackup, type BackupPayload } from '../shared/backup.ts'
import {
  IMAGE_TYPES, MAX_ACCOUNT_IMAGE_BYTES, MAX_ACCOUNT_IMAGES,
  MAX_IMAGE_BYTES, MAX_TASK_IMAGES, MAX_ZIP_BYTES,
} from '../shared/attachments.ts'
import { validateImage, type AttachmentFile } from './attachments.ts'

const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const checksum = z.string().regex(/^[a-f0-9]{64}$/)
const manifestSchema = z.object({
  version: z.literal(1),
  backup: checksum,
  images: z.array(z.object({
    id: z.string().uuid(),
    taskId: z.string().uuid(),
    mime: z.enum(IMAGE_TYPES),
    created: z.string().datetime(),
    checksum,
  }).strict()).max(MAX_ACCOUNT_IMAGES),
}).strict()

export function buildBackupZip(payload: BackupPayload, attachments: AttachmentFile[]) {
  const backup = strToU8(JSON.stringify(payload))
  if (backup.length > MAX_BACKUP_BYTES) throw new DomainError('任务备份超过大小上限', 413)
  const files: Record<string, Uint8Array> = { 'backup.json': backup }
  const images = attachments.map(({ data, bytes: _bytes, ...metadata }) => {
    files[`images/${metadata.id}`] = data
    return { ...metadata, checksum: digest(data) }
  })
  files['manifest.json'] = strToU8(JSON.stringify({ version: 1, backup: digest(backup), images }))
  // Image data is already encoded. Stored entries also let import bound memory
  // without trusting claimed DEFLATE output sizes.
  return Buffer.from(zipSync(files, { level: 0 }))
}

export function readBackupZip(data: Uint8Array) {
  if (data.length > MAX_ZIP_BYTES) throw new DomainError('ZIP 备份超过大小上限', 413)
  try {
    const names = new Set<string>()
    let imageBytes = 0
    const files = unzipSync(data, { filter(entry) {
      const { name, size, originalSize, compression } = entry
      const image = /^images\/[a-f\d-]{36}$/i.test(name)
      const limit = image ? MAX_IMAGE_BYTES
        : name === 'backup.json' ? MAX_BACKUP_BYTES
        : name === 'manifest.json' ? 512 * 1024 : 0
      if (!limit || size < 1 || size > limit || size !== originalSize || compression !== 0 ||
        names.has(name) || names.size >= MAX_ACCOUNT_IMAGES + 2)
        throw new DomainError('ZIP 备份含有无效文件')
      if (image && (imageBytes += size) > MAX_ACCOUNT_IMAGE_BYTES)
        throw new DomainError('ZIP 内的图片超过大小上限')
      names.add(name)
      return true
    } })
    const manifest = manifestSchema.parse(JSON.parse(strFromU8(files['manifest.json'])))
    const backupData = files['backup.json']
    if (!backupData || digest(backupData) !== manifest.backup || names.size !== manifest.images.length + 2)
      throw new DomainError('ZIP 备份不完整或已损坏')
    const payload = parseAndNormalizeBackup(JSON.parse(strFromU8(backupData)))
    const counts = new Map<string, number>()
    const attachments = manifest.images.map(({ checksum, ...file }) => {
      if (!names.delete(`images/${file.id}`) || payload.workspace[file.taskId]?.kind !== 'task')
        throw new DomainError('备份中的图片关联不正确')
      const bytes = files[`images/${file.id}`]
      if (!bytes || digest(bytes) !== checksum) throw new DomainError('备份中的图片已损坏')
      validateImage(file.mime, bytes)
      const count = (counts.get(file.taskId) ?? 0) + 1
      if (count > MAX_TASK_IMAGES) throw new DomainError('备份中的单个事项图片过多')
      counts.set(file.taskId, count)
      return { ...file, bytes: bytes.byteLength, data: bytes }
    })
    return { payload, attachments }
  } catch (e) {
    if (e instanceof DomainError) throw e
    throw new DomainError('文件不是有效的 MinTODO ZIP 备份')
  }
}
