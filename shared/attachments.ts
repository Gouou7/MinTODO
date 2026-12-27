export const IMAGE_TYPES = ['image/webp', 'image/png', 'image/jpeg'] as const
export type ImageType = (typeof IMAGE_TYPES)[number]

const MiB = 1024 * 1024
export const MAX_IMAGE_BYTES = 3 * MiB
export const MAX_IMAGE_EDGE = 8192
export const MAX_IMAGE_PIXELS = 16_000_000
export const MAX_TASK_IMAGES = 20
export const MAX_ACCOUNT_IMAGES = 1000
export const MAX_ACCOUNT_IMAGE_BYTES = 64 * MiB
export const MAX_ZIP_BYTES = 96 * MiB

export type Attachment = {
  id: string
  taskId: string
  mime: ImageType
  bytes: number
  created: string
}
