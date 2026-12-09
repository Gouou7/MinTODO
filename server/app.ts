import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import limit from '@fastify/rate-limit'
import serve from '@fastify/static'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { z } from 'zod'
import { commandSchema, DomainError } from '../shared/model.ts'
import { authRoutes, requireUser } from './auth.ts'
import { changesSince, mutate, openStore } from './store.ts'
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
})
export async function createApp(
  file: string,
  origin: string,
  schedule = true,
  send?: typeof webpush.sendNotification,
) {
  const app = Fastify({ logger: false, bodyLimit: 4 * 1024 * 1024 }),
    db = openStore(file)
  await app.register(cookie)
  await app.register(limit, { global: false })
  app.addHook('onRequest', async (r, p) => {
    p.header('X-Content-Type-Options', 'nosniff')
    if (r.url.startsWith('/api/') || r.url.startsWith('/mcp'))
      p.header('Cache-Control', 'no-store')
    if (
      r.method !== 'GET' &&
      r.method !== 'HEAD' &&
      (r.url.startsWith('/api/') ||
        (r.url.startsWith('/mcp') && r.headers.origin)) &&
      r.headers.origin !== origin
    )
      throw new DomainError('请求来源不匹配', 403)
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
  authRoutes(app, db, origin.startsWith('https://'))
  app.get('/api/health', async () => ({ ok: true }))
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
  if (existsSync('dist/index.html'))
    await app.register(serve, {
      root: resolve('dist'),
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
