import { z } from 'zod'

export const AUTH_VERSION = '1'
export const usernameSchema = z.string().trim().regex(
  /^[\p{L}\p{N}_.-]{1,64}$/u,
  '用户名可使用文字、数字、点、下划线或短横线',
)
export const secretSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const ticketSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const otpSchema = z.string().trim().regex(/^\d{6}$/, '请输入 6 位验证码')
export const factorSchema = z.string().trim().min(1).max(64)

export const actionSchema = z.enum([
  'password', 'profile', 'totp-enable', 'totp-replace', 'totp-disable', 'totp-backup',
  'passkey-add', 'passkey-revoke', 'recovery-add', 'recovery-replace', 'recovery-revoke',
  'admin-delete',
])
export type SecurityAction = z.infer<typeof actionSchema>

export type TotpSetup = { secret: string; uri: string; setup: string }
export type Passkey = { id: string; name: string; createdAt: number; lastUsedAt: number | null }
export type SecurityStatus = {
  totp: boolean
  totpAvailable: boolean
  passkeys: Passkey[]
  passkeyAvailable: boolean
  passkeyHere: boolean
  recoveryCreatedAt: number | null
}
