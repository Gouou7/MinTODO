import {
  randomBytes,
  randomUUID,
  createHash,
  scrypt,
  timingSafeEqual,
} from 'node:crypto'
import { z } from 'zod'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { atomic, initialize, invalidateWorkspaceCache } from './store.ts'
import type { DB } from './store.ts'
import { DomainError } from '../shared/model.ts'
import { summarizeDeviceLabel } from '../shared/preferences.ts'
import { tagUser } from './log.ts'

const token = () => randomBytes(32).toString('base64url')
export const digest = (s: string) =>
  createHash('sha256').update(s).digest('hex')
const day = 86400000
function deriveScrypt(s: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(s, salt, 64, (err, key) => (err ? reject(err) : resolve(key)))
  })
}
async function hash(s: string) {
  const salt = randomBytes(16).toString('hex')
  return salt + ':' + (await deriveScrypt(s, salt)).toString('hex')
}
const dummyHash = '0'.repeat(32) + ':' + '0'.repeat(128)
async function matches(s: string, h: string) {
  const [salt, key] = h.split(':')
  return timingSafeEqual(await deriveScrypt(s, salt), Buffer.from(key, 'hex'))
}
const name = z
  .string()
  .trim()
  .regex(
    /^[\p{L}\p{N}_.-]{1,64}$/u,
    '用户名可使用文字、数字、点、下划线或短横线',
  )
const displayNameSchema = z.string().trim().max(64).optional()
const secretSchema = z.string().regex(/^[a-f0-9]{64}$/)
const credentials = z.object({
  username: name,
  secret: secretSchema,
  remember: z.boolean().default(false),
})
const avatarSchema = z.string().max(100_000).refine((value) => {
  const prefix = 'data:image/png;base64,'
  if (!value.startsWith(prefix)) return false
  const encoded = value.slice(prefix.length)
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false
  const png = Buffer.from(encoded, 'base64')
  return png.length >= 45 &&
    png.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
    png.readUInt32BE(16) === 128 && png.readUInt32BE(20) === 128 &&
    png.subarray(-12).toString('hex') === '0000000049454e44ae426082'
}, '头像格式无效')
const profileUpdate = z.object({
  expectedUsername: name,
  username: name.optional(),
  displayName: displayNameSchema,
  avatar: avatarSchema.nullable().optional(),
  currentSecret: secretSchema.optional(),
  newSecret: secretSchema.optional(),
})
export function allowRegistration() {
  return /^(1|true|yes|on)$/i.test(
    String(process.env.ALLOW_REGISTRATION ?? '').trim(),
  )
}
export type Identity = {
  id: string
  username: string
  displayName: string
  role: string
}
type Profile = Identity & { avatar: string | null }
type Session = Identity & { device: string; remember: number }
function toIdentity(row: Record<string, unknown>): Identity {
  const username = String(row.username)
  const displayName = String(row.display_name ?? row.displayName ?? '').trim() || username
  return {
    id: String(row.id),
    username,
    displayName,
    role: String(row.role),
  }
}
function toProfile(row: Record<string, unknown>): Profile {
  return {
    ...toIdentity(row),
    displayName: String(row.display_name ?? '').trim(),
    avatar: typeof row.avatar === 'string' ? row.avatar : null,
  }
}
function profileById(db: DB, uid: string) {
  const row = db
    .prepare('SELECT id,username,display_name,role,avatar FROM users WHERE id=?')
    .get(uid) as Record<string, unknown>
  return toProfile(row)
}
export function session(db: DB, r: FastifyRequest): Session | undefined {
  const row = db
    .prepare(
      'SELECT u.id,u.username,u.display_name,u.role,d.id device,d.until remember FROM sessions s JOIN devices d ON s.device=d.id JOIN users u ON u.id=d.uid WHERE s.hash=? AND s.until>? AND u.disabled=0',
    )
    .get(digest(r.cookies.mt_session ?? ''), Date.now()) as
    | Record<string, unknown>
    | undefined
  if (!row) return undefined
  tagUser(r, String(row.id))
  return {
    ...toIdentity(row),
    device: String(row.device),
    remember: Number(row.remember),
  }
}
export function requireUser(db: DB, r: FastifyRequest) {
  const u = session(db, r)
  if (!u || r.headers['x-mintodo-account'] !== u.id)
    throw new DomainError('请重新登录此账号', 401)
  return u
}
export const tokenScopeSchema = z.enum(['read', 'write_safe', 'write', 'calendar'])
export type TokenScope = z.infer<typeof tokenScopeSchema>

export function calendarIdentity(db: DB, rawToken: string | undefined) {
  const value = rawToken?.match(/^(mt_[A-Za-z0-9_-]+)$/)?.[1]
  const now = Date.now()
  const row =
    value &&
    db
      .prepare(
        'SELECT t.id,t.uid,t.scope,t.last_used_at FROM tokens t JOIN users u ON u.id=t.uid WHERE hash=? AND (until IS NULL OR until>?) AND u.disabled=0',
      )
      .get(digest(value), now)
  if (!row) throw new DomainError('日历订阅令牌无效或已过期', 401)
  if (!row.last_used_at || now - Number(row.last_used_at) >= 60_000) {
    db.prepare('UPDATE tokens SET last_used_at=? WHERE id=?').run(now, row.id)
  }
  return {
    id: String(row.id),
    uid: String(row.uid),
    scope: String(row.scope) as TokenScope,
  }
}

export function appIdentity(db: DB, r: FastifyRequest) {
  const value = r.headers.authorization?.match(
    /^Bearer (mt_[A-Za-z0-9_-]+)$/,
  )?.[1]
  const now = Date.now()
  const row =
    value &&
    db
      .prepare(
        "SELECT t.id,t.uid,t.scope,t.last_used_at FROM tokens t JOIN users u ON u.id=t.uid WHERE hash=? AND t.scope<>'calendar' AND (until IS NULL OR until>?) AND u.disabled=0",
      )
      .get(digest(value), now)
  if (!row) throw new DomainError('应用令牌无效或已过期', 401)
  tagUser(r, String(row.uid))
  if (!row.last_used_at || now - Number(row.last_used_at) >= 60_000) {
    db.prepare('UPDATE tokens SET last_used_at=? WHERE id=?').run(now, row.id)
  }
  return {
    id: String(row.id),
    uid: String(row.uid),
    scope: String(row.scope) as TokenScope,
  }
}
export function isHttps(r: FastifyRequest) {
  const forwarded = String(r.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase()
  return r.protocol === 'https' || forwarded === 'https'
}
export function cleanupExpired(db: DB, now = Date.now()) {
  db.prepare('DELETE FROM invites WHERE until<=?').run(now)
  db.prepare('DELETE FROM sessions WHERE until<=?').run(now)
  db.prepare(
    'UPDATE devices SET until=0, logged_out_at=? WHERE logged_out_at IS NULL AND until<=? AND NOT EXISTS(SELECT 1 FROM sessions s WHERE s.device=devices.id AND s.until>?)',
  ).run(now, now, now)
  db.prepare(
    'DELETE FROM devices WHERE logged_out_at IS NOT NULL AND logged_out_at<=?',
  ).run(now - 30 * day)
}

export function authRoutes(
  app: FastifyInstance,
  db: DB,
  options?: {
    onNewDeviceLogin?: (uid: string, deviceId: string, deviceSummary: string) => void
  },
) {
  const cookie = (r: FastifyRequest) => ({
    path: '/',
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: isHttps(r),
  })
  function signIn(
    r: FastifyRequest,
    p: FastifyReply,
    uid: string,
    remember: boolean,
  ) {
    const browser = r.cookies.mt_browser || token(),
      bh = digest(browser),
      now = Date.now()
    db.prepare(
      'DELETE FROM subscriptions WHERE device IN (SELECT id FROM devices WHERE browser=? AND uid<>?)',
    ).run(bh, uid)
    const existing = db
      .prepare('SELECT id, until, created_at, first_device, logged_out_at FROM devices WHERE uid=? AND browser=?')
      .get(uid, bh) as
      | {
          id: string
          until: number
          created_at: number
          first_device: number
          logged_out_at: number | null
        }
      | undefined
    const hasActiveSession = existing
      ? Boolean(
          db
            .prepare('SELECT 1 FROM sessions WHERE device=? AND until>?')
            .get(existing.id, now),
        )
      : false
    const isNewLogin =
      !existing ||
      existing.logged_out_at !== null ||
      (Number(existing.until) <= now && !hasActiveSession)
    const userRow = db
      .prepare('SELECT role FROM users WHERE id=?')
      .get(uid) as { role?: string } | undefined
    const existingDeviceCount = Number(
      (
        db
          .prepare('SELECT COUNT(*) AS count FROM devices WHERE uid=?')
          .get(uid) as { count?: number } | undefined
      )?.count ?? 0,
    )
    const firstDevice = existing
      ? Number(existing.first_device ?? 0)
      : userRow?.role === 'admin' && existingDeviceCount === 0
        ? 1
        : 0
    const createdAt = isNewLogin ? now : Number(existing?.created_at ?? now)
    const device = String(existing?.id ?? randomUUID()),
      raw = token(),
      label = (r.headers['user-agent'] ?? '浏览器').slice(0, 200)
    db.prepare(
      'INSERT INTO devices(id,uid,browser,label,until,created_at,first_device,logged_out_at) VALUES(?,?,?,?,?,?,?,NULL) ON CONFLICT(uid,browser) DO UPDATE SET until=excluded.until,label=excluded.label,created_at=excluded.created_at,first_device=excluded.first_device,logged_out_at=NULL',
    ).run(
      device,
      uid,
      bh,
      label,
      remember ? now + 90 * day : 0,
      createdAt,
      firstDevice,
    )
    db.prepare('DELETE FROM sessions WHERE hash=? OR device=? OR until<=?').run(
      digest(r.cookies.mt_session ?? ''),
      device,
      now,
    )
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(
      digest(raw),
      device,
      now + 7 * day,
    )
    p.setCookie('mt_browser', browser, { ...cookie(r), maxAge: 90 * 86400 })
    p.setCookie('mt_session', raw, {
      ...cookie(r),
      ...(remember ? { maxAge: 7 * 86400 } : {}),
    })
    if (isNewLogin && options?.onNewDeviceLogin) {
      options.onNewDeviceLogin(uid, device, summarizeDeviceLabel(label))
    }
    tagUser(r, uid)
    r.log.info(
      { module: 'auth', uid, device, newDevice: isNewLogin, client: summarizeDeviceLabel(label) },
      'signed in',
    )
    return profileById(db, uid)
  }
  const limit = { config: { rateLimit: { max: 24, timeWindow: '5 minutes' } } }
  const loginFailures = new Map<string, { count: number; until: number }>()
  function checkLoginBackoff(username: string) {
    const key = username.trim().toLowerCase()
    const now = Date.now()
    const entry = loginFailures.get(key)
    if (entry && entry.until > now) {
      throw new DomainError('登录尝试过于频繁，请稍后再试', 429)
    }
    return key
  }
  function recordLoginFailure(key: string) {
    const now = Date.now()
    if (loginFailures.size > 1000) {
      for (const [k, v] of loginFailures) {
        if (v.until <= now) loginFailures.delete(k)
      }
    }
    const prev = loginFailures.get(key)
    const count = (prev?.count ?? 0) + 1
    const delay = count >= 5 ? Math.min(15 * 60_000, 15_000 * 2 ** (count - 5)) : 0
    loginFailures.set(key, { count, until: now + delay })
  }
  app.get('/api/auth/state', async (r) => {
    const u = session(db, r)
    const rows = db
      .prepare(
        'SELECT u.id,u.username,u.display_name,u.role,u.avatar FROM users u JOIN devices d ON d.uid=u.id WHERE d.browser=? AND d.until>? AND u.disabled=0',
      )
      .all(digest(r.cookies.mt_browser ?? ''), Date.now()) as Record<
      string,
      unknown
    >[]
    return {
      bootstrap: !db.prepare('SELECT 1 FROM users LIMIT 1').get(),
      allowRegistration: allowRegistration(),
      user: u ? profileById(db, u.id) : null,
      remembered: !!u && u.remember > Date.now(),
      accounts: rows.map(toProfile),
    }
  })
  app.patch('/api/account/profile', limit, async (r) => {
    const user = requireUser(db, r)
    const b = profileUpdate.parse(r.body)
    const staleProfile = () => new DomainError('用户名或密码已更新，请刷新页面后再试', 409)
    if (b.expectedUsername !== user.username) throw staleProfile()

    const username = b.username ?? user.username
    let previousPassword: string | undefined
    let password: string | null = null
    if (username !== user.username) {
      if (!b.currentSecret || !b.newSecret)
        throw new DomainError('修改用户名需要验证当前密码', 400)
      const row = db.prepare('SELECT password FROM users WHERE id=?').get(user.id)
      if (typeof row?.password !== 'string') throw staleProfile()
      previousPassword = row.password
      if (!(await matches(b.currentSecret, previousPassword)))
        throw new DomainError('当前密码不正确', 403)
      password = await hash(b.newSecret)
    }

    return atomic(db, () => {
      const active = requireUser(db, r)
      if (active.username !== user.username) throw staleProfile()
      if (previousPassword !== undefined) {
        const row = db.prepare('SELECT password FROM users WHERE id=?').get(user.id)
        if (row?.password !== previousPassword) throw staleProfile()
        const taken = db.prepare('SELECT 1 FROM users WHERE username=? AND id<>?').get(username, user.id)
        const reserved = db.prepare('SELECT 1 FROM invites WHERE username=? AND until>?').get(username, Date.now())
        if (taken || reserved) throw new DomainError('用户名已被占用', 409)
      }
      db.prepare(`
        UPDATE users
        SET username=?, display_name=COALESCE(?, display_name),
            avatar=CASE WHEN ? THEN ? ELSE avatar END, password=COALESCE(?, password)
        WHERE id=?
      `).run(username, b.displayName ?? null, Number(b.avatar !== undefined), b.avatar ?? null, password, user.id)
      return { user: profileById(db, user.id) }
    })
  })
  app.post('/api/account/password', limit, async (r) => {
    const user = requireUser(db, r)
    const b = z
      .object({
        currentSecret: secretSchema,
        newSecret: secretSchema,
        revokeOtherDevices: z.boolean().default(false),
      })
      .parse(r.body)
    const row = db
      .prepare('SELECT password FROM users WHERE id=? AND disabled=0')
      .get(user.id) as Record<string, unknown> | undefined
    if (!row || !(await matches(b.currentSecret, String(row.password))))
      throw new DomainError('当前密码不正确', 403)
    const nextHash = await hash(b.newSecret)
    atomic(db, () => {
      db.prepare('UPDATE users SET password=? WHERE id=?').run(nextHash, user.id)
      if (b.revokeOtherDevices) {
        const now = Date.now()
        db.prepare(
          'DELETE FROM sessions WHERE device IN (SELECT id FROM devices WHERE uid=? AND id<>?)',
        ).run(user.id, user.device)
        db.prepare(
          'DELETE FROM subscriptions WHERE device IN (SELECT id FROM devices WHERE uid=? AND id<>?)',
        ).run(user.id, user.device)
        db.prepare(
          'UPDATE devices SET until=0, logged_out_at=COALESCE(logged_out_at, ?) WHERE uid=? AND id<>?',
        ).run(now, user.id, user.device)
      }
    })
    return { ok: true }
  })
  app.post('/api/account/recovery/rotate', limit, async (r) => {
    const user = requireUser(db, r)
    const b = z.object({ currentSecret: secretSchema }).parse(r.body)
    const row = db
      .prepare('SELECT password FROM users WHERE id=? AND disabled=0')
      .get(user.id) as Record<string, unknown> | undefined
    if (!row || !(await matches(b.currentSecret, String(row.password))))
      throw new DomainError('当前密码不正确', 403)
    const recovery = token()
    db.prepare('UPDATE users SET recovery=? WHERE id=?').run(
      digest(recovery),
      user.id,
    )
    return { recovery }
  })
  app.post('/api/auth/register', limit, async (r, p) => {
    const b = credentials
      .extend({
        invite: z.string().trim().max(200).optional(),
        displayName: displayNameSchema,
      })
      .parse(r.body)
    const recovery = token(),
      passwordHash = await hash(b.secret)
    return atomic(db, () => {
      const first = !db.prepare('SELECT 1 FROM users LIMIT 1').get()
      let inviteDisplayName = ''
      if (!first) {
        const hasInvite = !!b.invite
        if (hasInvite) {
          const inviteRow = db
            .prepare(
              'DELETE FROM invites WHERE hash=? AND username=? AND until>? RETURNING display_name',
            )
            .get(digest(b.invite!), b.username, Date.now()) as
            | Record<string, unknown>
            | undefined
          if (!inviteRow) throw new DomainError('激活码无效或已过期', 403)
          inviteDisplayName = String(inviteRow.display_name ?? '').trim()
        } else if (!allowRegistration()) {
          throw new DomainError('当前未开放公开注册，请使用管理员提供的激活码', 403)
        }
      }
      if (db.prepare('SELECT 1 FROM users WHERE username=?').get(b.username))
        throw new DomainError('用户名已使用', 409)
      const uid = randomUUID()
      const displayName =
        (b.displayName && b.displayName.trim()) || inviteDisplayName
      db.prepare(
        'INSERT INTO users(id,username,display_name,role,password,recovery) VALUES(?,?,?,?,?,?)',
      ).run(
        uid,
        b.username,
        displayName,
        first ? 'admin' : 'user',
        passwordHash,
        digest(recovery),
      )
      initialize(db, uid)
      r.log.info({ module: 'auth', uid, username: b.username, role: first ? 'admin' : 'user' }, 'user registered')
      return { user: signIn(r, p, uid, b.remember), recovery }
    })
  })
  app.post('/api/auth/login', limit, async (r, p) => {
    const b = credentials.parse(r.body)
    const backoffKey = checkLoginBackoff(b.username)
    const u = db
      .prepare('SELECT id,password FROM users WHERE username=? AND disabled=0')
      .get(b.username)
    const ok = await matches(b.secret, u ? String(u.password) : dummyHash)
    if (!u || !ok) {
      recordLoginFailure(backoffKey)
      r.log.warn({ module: 'auth', username: b.username, ip: r.ip }, 'login failed')
      throw new DomainError('用户名或密码错误', 401)
    }
    loginFailures.delete(backoffKey)
    return { user: signIn(r, p, String(u.id), b.remember) }
  })
  app.post('/api/auth/resume', limit, async (r, p) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(r.body)
    if (
      !db
        .prepare(
          'SELECT 1 FROM devices d JOIN users u ON u.id=d.uid WHERE uid=? AND browser=? AND until>? AND u.disabled=0',
        )
        .get(id, digest(r.cookies.mt_browser ?? ''), Date.now())
    )
      throw new DomainError('请使用密码登录', 401)
    return { user: signIn(r, p, id, true) }
  })
  app.post('/api/auth/recover', limit, async (r, p) => {
    const b = credentials
        .extend({ recovery: z.string().max(200) })
        .parse(r.body),
      recovery = token(),
      passwordHash = await hash(b.secret)
    return atomic(db, () => {
      const u = db
        .prepare(
          'UPDATE users SET password=?,recovery=? WHERE username=? AND recovery=? AND disabled=0 RETURNING id',
        )
        .get(passwordHash, digest(recovery), b.username, digest(b.recovery))
      if (!u) throw new DomainError('账号或恢复密钥无效', 403)
      const now = Date.now()
      db.prepare(
        'DELETE FROM sessions WHERE device IN (SELECT id FROM devices WHERE uid=?)',
      ).run(u.id)
      db.prepare(
        'DELETE FROM subscriptions WHERE device IN (SELECT id FROM devices WHERE uid=?)',
      ).run(u.id)
      db.prepare(
        'UPDATE devices SET until=0, logged_out_at=COALESCE(logged_out_at, ?) WHERE uid=?',
      ).run(now, u.id)
      db.prepare('DELETE FROM tokens WHERE uid=?').run(u.id)
      return { user: signIn(r, p, String(u.id), b.remember), recovery }
    })
  })
  app.post('/api/auth/switch', async (r, p) => {
    requireUser(db, r)
    db.prepare('DELETE FROM sessions WHERE hash=?').run(
      digest(r.cookies.mt_session ?? ''),
    )
    p.clearCookie('mt_session', cookie(r))
    return { ok: true }
  })
  app.post('/api/auth/logout', async (r, p) => {
    const u = requireUser(db, r)
    const now = Date.now()
    db.prepare('DELETE FROM sessions WHERE device=?').run(u.device)
    db.prepare('DELETE FROM subscriptions WHERE device=?').run(u.device)
    db.prepare('UPDATE devices SET until=0, logged_out_at=? WHERE id=?').run(
      now,
      u.device,
    )
    p.clearCookie('mt_session', cookie(r))
    return { ok: true }
  })
  function requireAdmin(r: FastifyRequest) {
    const u = requireUser(db, r)
    if (u.role !== 'admin') throw new DomainError('需要管理员权限', 403)
    return u
  }
  app.get('/api/admin/users', async (r) => {
    requireAdmin(r)
    const now = Date.now()
    const users = (
      db
        .prepare(
          `SELECT u.id, u.username, u.display_name, u.role, u.disabled,
            (SELECT COUNT(*) FROM objects o WHERE o.uid=u.id AND json_extract(o.data,'$.kind')='task') taskCount,
            (SELECT COUNT(*) FROM devices d WHERE d.uid=u.id AND (d.until>? OR EXISTS(SELECT 1 FROM sessions s WHERE s.device=d.id AND s.until>?))) deviceCount
           FROM users u ORDER BY CASE WHEN u.role='admin' THEN 0 ELSE 1 END, u.username COLLATE NOCASE`,
        )
        .all(now, now) as Record<string, unknown>[]
    ).map((row) => ({
      ...toIdentity(row),
      disabled: Boolean(row.disabled),
      taskCount: Number(row.taskCount ?? 0),
      deviceCount: Number(row.deviceCount ?? 0),
    }))
    const invites = (
      db
        .prepare(
          'SELECT id, username, display_name, until FROM invites WHERE until>? ORDER BY until DESC',
        )
        .all(now) as Record<string, unknown>[]
    ).map((row) => {
      const username = String(row.username)
      return {
        id: String(row.id),
        username,
        displayName: String(row.display_name ?? '').trim() || username,
        until: Number(row.until),
      }
    })
    return { allowRegistration: allowRegistration(), users, invites }
  })
  app.post('/api/admin/invite', async (r) => {
    requireAdmin(r)
    const { username, displayName, expiresInHours } = z
      .object({
        username: name,
        displayName: displayNameSchema,
        expiresInHours: z.number().int().min(1).max(720).default(72),
      })
      .parse(r.body)
    const code = token()
    if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username))
      throw new DomainError('用户名已使用', 409)
    const id = randomUUID()
    const until = Date.now() + expiresInHours * 3600000
    const cleanDisplay = (displayName && displayName.trim()) || username
    db.prepare(
      'INSERT OR REPLACE INTO invites(hash, username, until, id, display_name) VALUES(?,?,?,?,?)',
    ).run(digest(code), username, until, id, cleanDisplay)
    return { id, code, username, displayName: cleanDisplay, until }
  })
  app.delete('/api/admin/invites/:id', async (r) => {
    requireAdmin(r)
    const { id } = z.object({ id: z.string().min(1) }).parse(r.params)
    db.prepare('DELETE FROM invites WHERE id=?').run(id)
    return { ok: true }
  })
  app.patch('/api/admin/users/:id', async (r) => {
    const admin = requireAdmin(r)
    const { id } = z.object({ id: z.string().uuid() }).parse(r.params)
    const { disabled } = z.object({ disabled: z.boolean() }).parse(r.body)
    if (id === admin.id)
      throw new DomainError('不能禁用当前登录的管理员账号', 400)
    const updated = atomic(db, () => {
      const res = db
        .prepare('UPDATE users SET disabled=? WHERE id=?')
        .run(disabled ? 1 : 0, id)
      if (!res.changes) return false
      if (disabled) {
        db.prepare('DELETE FROM devices WHERE uid=?').run(id)
        db.prepare('DELETE FROM tokens WHERE uid=?').run(id)
      }
      return true
    })
    if (!updated) throw new DomainError('找不到该用户', 404)
    return { ok: true }
  })
  app.delete('/api/admin/users/:id', async (r) => {
    const admin = requireAdmin(r)
    const { id } = z.object({ id: z.string().uuid() }).parse(r.params)
    const b = z
      .object({
        confirmationUsername: z.string().trim().min(1),
        secret: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .parse(r.body)
    if (id === admin.id)
      throw new DomainError('不能删除当前登录的管理员账号', 400)
    const adminRow = db
      .prepare('SELECT password FROM users WHERE id=? AND disabled=0')
      .get(admin.id) as Record<string, unknown> | undefined
    if (!adminRow || !(await matches(b.secret, String(adminRow.password))))
      throw new DomainError('管理员密码错误', 401)
    const deleted = atomic(db, () => {
      const target = db
        .prepare('SELECT id, username FROM users WHERE id=?')
        .get(id) as Record<string, unknown> | undefined
      if (!target) return 'missing'
      if (
        String(target.username).toLowerCase() !==
        b.confirmationUsername.toLowerCase()
      )
        return 'mismatch'
      db.prepare('DELETE FROM deliveries WHERE uid=?').run(id)
      db.prepare('DELETE FROM alarms WHERE uid=?').run(id)
      db.prepare('DELETE FROM trash WHERE uid=?').run(id)
      db.prepare('DELETE FROM task_completion WHERE uid=?').run(id)
      db.prepare('DELETE FROM preference_operations WHERE uid=?').run(id)
      db.prepare('DELETE FROM preferences WHERE uid=?').run(id)
      db.prepare('DELETE FROM revisions WHERE uid=?').run(id)
      db.prepare('DELETE FROM objects WHERE uid=?').run(id)
      db.prepare('DELETE FROM tokens WHERE uid=?').run(id)
      db.prepare('DELETE FROM devices WHERE uid=?').run(id)
      db.prepare('DELETE FROM users WHERE id=?').run(id)
      invalidateWorkspaceCache(db, id)
      return 'ok'
    })
    if (deleted === 'missing') throw new DomainError('找不到该用户', 404)
    if (deleted === 'mismatch')
      throw new DomainError('确认用户名不匹配', 400)
    return { ok: true }
  })
  app.get('/api/account/devices', async (r) => {
    const u = requireUser(db, r),
      now = Date.now(),
      retentionCutoff = now - 30 * day
    const currentRow = db
      .prepare('SELECT created_at, first_device FROM devices WHERE id=? AND uid=?')
      .get(u.device, u.id) as
      | { created_at?: number; first_device?: number }
      | undefined
    const canManageOthers =
      Boolean(currentRow?.first_device) ||
      now - Number(currentRow?.created_at ?? 0) >= day
    const rows = db
      .prepare(
        `SELECT id, label, until, created_at AS createdAt, logged_out_at AS loggedOutAt, (id=?) AS current
         FROM devices
         WHERE uid=?
           AND (
             id=?
             OR (logged_out_at IS NOT NULL AND logged_out_at>?)
             OR (logged_out_at IS NULL AND (until>? OR EXISTS(SELECT 1 FROM sessions s WHERE s.device=devices.id AND s.until>?)))
           )
         ORDER BY (id=?) DESC, (logged_out_at IS NOT NULL) ASC, COALESCE(logged_out_at, created_at) DESC`,
      )
      .all(u.device, u.id, u.device, retentionCutoff, now, now, u.device) as Record<
      string,
      unknown
    >[]
    return rows.map((row) => ({
      id: String(row.id),
      label: String(row.label),
      until: Number(row.until),
      createdAt: Number(row.createdAt ?? 0),
      loggedOutAt:
        row.loggedOutAt === null || row.loggedOutAt === undefined
          ? null
          : Number(row.loggedOutAt),
      loggedOut: row.loggedOutAt !== null && row.loggedOutAt !== undefined,
      current: Boolean(row.current),
      canManageOthers,
    }))
  })
  app.delete('/api/account/devices/:id', async (r) => {
    const u = requireUser(db, r)
    const targetId = (r.params as { id: string }).id
    const now = Date.now()
    const target = db
      .prepare('SELECT id, logged_out_at FROM devices WHERE uid=? AND id=?')
      .get(u.id, targetId) as
      | { id: string; logged_out_at: number | null }
      | undefined
    if (!target) return { ok: true }
    if (target.logged_out_at !== null) {
      db.prepare('DELETE FROM devices WHERE uid=? AND id=?').run(u.id, targetId)
      return { ok: true }
    }
    if (targetId !== u.device) {
      const currentRow = db
        .prepare('SELECT created_at, first_device FROM devices WHERE id=? AND uid=?')
        .get(u.device, u.id) as
        | { created_at?: number; first_device?: number }
        | undefined
      const canManageOthers =
        Boolean(currentRow?.first_device) ||
        now - Number(currentRow?.created_at ?? 0) >= day
      if (!canManageOthers) {
        throw new DomainError(
          '当前设备刚登录不久，暂无法移除其他设备，请稍后再试',
          403,
        )
      }
    }
    db.prepare('DELETE FROM sessions WHERE device=?').run(targetId)
    db.prepare('DELETE FROM subscriptions WHERE device=?').run(targetId)
    db.prepare(
      'UPDATE devices SET until=0, logged_out_at=? WHERE uid=? AND id=?',
    ).run(now, u.id, targetId)
    return { ok: true }
  })
  app.get('/api/account/tokens', async (r) =>
    db
      .prepare('SELECT id,name,scope,until,last_used_at AS lastUsedAt FROM tokens WHERE uid=?')
      .all(requireUser(db, r).id),
  )
  app.post('/api/account/tokens', limit, async (r) => {
    const u = requireUser(db, r),
      b = z
        .object({
          name: z.string().trim().min(1).max(100),
          scope: tokenScopeSchema,
          until: z.number().int().positive().nullable(),
        })
        .parse(r.body)
    if (b.until && b.until <= Date.now())
      throw new DomainError('有效期需要晚于当前时间')
    const raw = 'mt_' + token()
    db.prepare(
      'INSERT INTO tokens(id,uid,name,scope,hash,until,last_used_at) VALUES(?,?,?,?,?,?,NULL)',
    ).run(
      randomUUID(),
      u.id,
      b.name,
      b.scope,
      digest(raw),
      b.until,
    )
    return { token: raw }
  })
  app.delete('/api/account/tokens/:id', async (r) => {
    db.prepare('DELETE FROM tokens WHERE uid=? AND id=?').run(
      requireUser(db, r).id,
      (r.params as { id: string }).id,
    )
    return { ok: true }
  })
}
