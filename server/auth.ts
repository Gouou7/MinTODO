import {
  randomBytes,
  randomUUID,
  createHash,
  scrypt,
  timingSafeEqual,
} from 'node:crypto'
import { z } from 'zod'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { atomic, initialize } from './store.ts'
import type { DB } from './store.ts'
import { DomainError } from '../shared/model.ts'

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
const credentials = z.object({
  username: name,
  secret: z.string().regex(/^[a-f0-9]{64}$/),
  remember: z.boolean().default(false),
})
export type Identity = { id: string; username: string; role: string }
type Session = Identity & { device: string; remember: number }
export function session(db: DB, r: FastifyRequest): Session | undefined {
  return db
    .prepare(
      'SELECT u.id,u.username,u.role,d.id device,d.until remember FROM sessions s JOIN devices d ON s.device=d.id JOIN users u ON u.id=d.uid WHERE s.hash=? AND s.until>? AND u.disabled=0',
    )
    .get(digest(r.cookies.mt_session ?? ''), Date.now()) as Session | undefined
}
export function requireUser(db: DB, r: FastifyRequest) {
  const u = session(db, r)
  if (!u || r.headers['x-mintodo-account'] !== u.id)
    throw new DomainError('请重新登录此账号', 401)
  return u
}
export function appIdentity(db: DB, r: FastifyRequest) {
  const value = r.headers.authorization?.match(
    /^Bearer (mt_[A-Za-z0-9_-]+)$/,
  )?.[1]
  const row =
    value &&
    db
      .prepare(
        'SELECT t.uid,t.scope FROM tokens t JOIN users u ON u.id=t.uid WHERE hash=? AND (until IS NULL OR until>?) AND u.disabled=0',
      )
      .get(digest(value), Date.now())
  if (!row) throw new DomainError('应用令牌无效或已过期', 401)
  return { uid: String(row.uid), scope: String(row.scope) }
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
    'DELETE FROM devices WHERE until<=? AND NOT EXISTS(SELECT 1 FROM sessions s WHERE s.device=devices.id AND s.until>?)',
  ).run(now, now)
}

export function authRoutes(app: FastifyInstance, db: DB) {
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
      .prepare('SELECT id FROM devices WHERE uid=? AND browser=?')
      .get(uid, bh)
    const device = String(existing?.id ?? randomUUID()),
      raw = token()
    db.prepare(
      'INSERT INTO devices VALUES(?,?,?,?,?) ON CONFLICT(uid,browser) DO UPDATE SET until=excluded.until,label=excluded.label',
    ).run(
      device,
      uid,
      bh,
      (r.headers['user-agent'] ?? '浏览器').slice(0, 200),
      remember ? now + 90 * day : 0,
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
    return db.prepare('SELECT id,username,role FROM users WHERE id=?').get(uid)
  }
  const limit = { config: { rateLimit: { max: 24, timeWindow: '5 minutes' } } }
  app.get('/api/auth/state', async (r) => {
    const u = session(db, r)
    return {
      bootstrap: !db.prepare('SELECT 1 FROM users LIMIT 1').get(),
      user: u ? { id: u.id, username: u.username, role: u.role } : null,
      remembered: !!u && u.remember > Date.now(),
      accounts: db
        .prepare(
          'SELECT u.id,u.username FROM users u JOIN devices d ON d.uid=u.id WHERE d.browser=? AND d.until>? AND u.disabled=0',
        )
        .all(digest(r.cookies.mt_browser ?? ''), Date.now()),
    }
  })
  app.post('/api/auth/register', limit, async (r, p) => {
    const b = credentials
      .extend({ invite: z.string().max(200).optional() })
      .parse(r.body)
    const recovery = token(),
      passwordHash = await hash(b.secret)
    return atomic(db, () => {
      const first = !db.prepare('SELECT 1 FROM users LIMIT 1').get()
      if (
        !first &&
        !db
          .prepare(
            'DELETE FROM invites WHERE hash=? AND username=? AND until>? RETURNING hash',
          )
          .get(digest(b.invite ?? ''), b.username, Date.now())
      )
        throw new DomainError('激活码无效或已过期', 403)
      if (db.prepare('SELECT 1 FROM users WHERE username=?').get(b.username))
        throw new DomainError('用户名已使用', 409)
      const uid = randomUUID()
      db.prepare(
        'INSERT INTO users(id,username,role,password,recovery) VALUES(?,?,?,?,?)',
      ).run(
        uid,
        b.username,
        first ? 'admin' : 'user',
        passwordHash,
        digest(recovery),
      )
      initialize(db, uid)
      return { user: signIn(r, p, uid, b.remember), recovery }
    })
  })
  app.post('/api/auth/login', limit, async (r, p) => {
    const b = credentials.parse(r.body)
    const u = db
      .prepare('SELECT id,password FROM users WHERE username=? AND disabled=0')
      .get(b.username)
    const ok = await matches(b.secret, u ? String(u.password) : dummyHash)
    if (!u || !ok) throw new DomainError('用户名或密码错误', 401)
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
      db.prepare('DELETE FROM devices WHERE uid=?').run(u.id)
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
    db.prepare('DELETE FROM devices WHERE id=?').run(u.device)
    p.clearCookie('mt_session', cookie(r))
    return { ok: true }
  })
  app.post('/api/admin/invite', async (r) => {
    if (requireUser(db, r).role !== 'admin')
      throw new DomainError('需要管理员权限', 403)
    const { username } = z.object({ username: name }).parse(r.body),
      code = token()
    if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username))
      throw new DomainError('用户名已使用', 409)
    db.prepare('INSERT OR REPLACE INTO invites VALUES(?,?,?)').run(
      digest(code),
      username,
      Date.now() + day,
    )
    return { code }
  })
  app.get('/api/account/devices', async (r) => {
    const u = requireUser(db, r),
      now = Date.now()
    return db
      .prepare(
        'SELECT id,label,until,id=? current FROM devices WHERE uid=? AND (id=? OR until>? OR EXISTS(SELECT 1 FROM sessions s WHERE s.device=devices.id AND s.until>?))',
      )
      .all(u.device, u.id, u.device, now, now)
  })
  app.delete('/api/account/devices/:id', async (r) => {
    db.prepare('DELETE FROM devices WHERE uid=? AND id=?').run(
      requireUser(db, r).id,
      (r.params as { id: string }).id,
    )
    return { ok: true }
  })
  app.get('/api/account/tokens', async (r) =>
    db
      .prepare('SELECT id,name,scope,until FROM tokens WHERE uid=?')
      .all(requireUser(db, r).id),
  )
  app.post('/api/account/tokens', async (r) => {
    const u = requireUser(db, r),
      b = z
        .object({
          name: z.string().trim().min(1).max(100),
          scope: z.enum(['read', 'write']),
          until: z.number().int().positive().nullable(),
        })
        .parse(r.body)
    if (b.until && b.until <= Date.now())
      throw new DomainError('有效期需要晚于当前时间')
    const raw = 'mt_' + token()
    db.prepare('INSERT INTO tokens VALUES(?,?,?,?,?,?)').run(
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
