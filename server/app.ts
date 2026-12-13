import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import limit from '@fastify/rate-limit'
import serve from '@fastify/static'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { z } from 'zod'
import { commandSchema, DomainError } from '../shared/model.ts'
import { authRoutes, isHttps, requireUser } from './auth.ts'
import { changePreferences, changesSince, mutate, openStore, preferences, purgeTrash, trash, trashEntry } from './store.ts'
import { preferenceChange } from '../shared/preferences.ts'
import { mcpRoutes } from './mcp.ts'
import type webpush from 'web-push'
import { pushService } from './push.ts'

const mutation = z.object({
  opId: z.string().uuid(),
  base: z.number().int().nonnegative(),
  command: commandSchema,
  guards: z.array(
    z.object({
      id: z.string().uuid(),
      fields: z.record(z.unknown()).nullable(),
    }),
  ),
  occurredAt: z.string().datetime().transform(s => new Date(s).toISOString()).optional(),
})
export async function createApp(
  file: string,
  schedule = true,
  send?: typeof webpush.sendNotification,
) {
  const app = Fastify({
      logger: schedule
        ? {
            level: process.env.LOG_LEVEL || 'warn',
            redact: ['req.headers.authorization', 'req.headers.cookie'],
          }
        : false,
      trustProxy:
        process.env.TRUST_PROXY === 'false'
          ? false
          : [
              '127.0.0.1',
              '::1',
              '10.0.0.0/8',
              '172.16.0.0/12',
              '192.168.0.0/16',
              'fc00::/7',
            ],
      bodyLimit: 4 * 1024 * 1024,
    }),
    db = openStore(file)
  if (
    schedule &&
    (!process.env.VAPID_SUBJECT ||
      process.env.VAPID_SUBJECT.includes('example.com'))
  ) {
    app.log.warn(
      'VAPID_SUBJECT is not configured with a real contact email; Web Push delivery may be rejected by push services',
    )
  }
  await app.register(cookie)
  await app.register(limit, { global: false })
  app.addHook('onRequest', async (r, p) => {
    p.header('X-Content-Type-Options', 'nosniff')
    if (r.url.startsWith('/api/') || r.url.startsWith('/mcp'))
      p.header('Cache-Control', 'no-store')
    if (r.method !== 'GET' && r.method !== 'HEAD' && r.url.startsWith('/api/')) {
      if (
        r.headers['sec-fetch-site'] &&
        r.headers['sec-fetch-site'] !== 'same-origin'
      )
        throw new DomainError('请在 MinTODO 页面内操作', 403)
      if (r.headers.origin) {
        const expected = URL.parse(
          (isHttps(r) ? 'https' : 'http') + '://' + r.host,
        )?.origin
        if (r.headers.origin !== expected)
          throw new DomainError('请在 MinTODO 页面内操作', 403)
      }
    }
  })
  app.setErrorHandler((e: Error & { statusCode?: number }, r, p) => {
    const code =
      e instanceof DomainError
        ? e.status
        : e instanceof z.ZodError
          ? 400
          : (e.statusCode ?? 500)
    if (code >= 500) r.log.error({ name: e.name }, 'request failed')
    p.code(code).send({
      error:
        code >= 500
          ? '服务器处理失败'
          : e instanceof z.ZodError
            ? e.issues.map((i) => i.path.join('.') + ' ' + i.message).join('，')
            : e.message,
    })
  })
  authRoutes(app, db)
  app.get('/api/health', async () => ({ ok: true }))
  app.get('/api/account/preferences', async r => preferences(db, requireUser(db, r).id))
  app.patch('/api/account/preferences', async r =>
    changePreferences(db, requireUser(db, r).id, preferenceChange.parse(r.body)),
  )
  app.get('/api/account/trash', async r => trash(db, requireUser(db, r).id))
  app.delete('/api/account/trash/:op', async r => {
    const uid = requireUser(db, r).id
    const { op } = z.object({ op: z.string().uuid() }).parse(r.params)
    purgeTrash(db, uid, op)
    return { ok: true }
  })
  app.post('/api/account/trash/:op/restore', async r => {
    const uid = requireUser(db, r).id
    const { op } = z.object({ op: z.string().uuid() }).parse(r.params)
    if (!trashEntry(db, uid, op)) throw new DomainError('找不到可恢复的删除记录', 404)
    return mutate(db, uid, {
      opId: crypto.randomUUID(), base: 0, guards: [],
      command: { action: 'undo', target: op, id: op, kind: 'task', values: {} },
    })
  })
  app.get('/api/sync', async (r) => {
    const u = requireUser(db, r),
      q = z
        .object({
          since: z.coerce.number().int().nonnegative().optional(),
          anchor: z.string().uuid().optional(),
        })
        .parse(r.query)
    return changesSince(db, u.id, q.since, q.anchor)
  })
  app.post('/api/operations', async (r) =>
    mutate(db, requireUser(db, r).id, mutation.parse(r.body)),
  )
  mcpRoutes(app, db)
  const tick = pushService(app, db, send)
  let active: Promise<void> | undefined
  const timer = schedule
    ? setInterval(() => {
        if (!active)
          active = tick()
            .catch(() => app.log.error('reminder tick failed'))
            .finally(() => {
              active = undefined
            })
      }, 10000)
    : null
  timer?.unref()
  const distDir = resolve(import.meta.dirname, '../dist')
  if (existsSync(resolve(distDir, 'index.html')))
    await app.register(serve, {
      root: distDir,
      setHeaders(res, path) {
        res.setHeader(
          'Cache-Control',
          path.includes('/assets/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        )
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
        )
      },
    })
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer)
    await active
    db.close()
  })
  return { app, db, tick }
}
