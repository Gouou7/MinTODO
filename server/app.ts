import Fastify, { LogController, type FastifyBaseLogger } from 'fastify'
import cookie from '@fastify/cookie'
import limit from '@fastify/rate-limit'
import serve from '@fastify/static'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { z } from 'zod'
import { commandSchema, DomainError, MIN_SYNC_PROTOCOL } from '../shared/model.ts'
import { authRoutes, calendarIdentity, isHttps, requireUser, session } from './auth.ts'
import {
  archiveCompletedTasks,
  atomic,
  changePreferences,
  changesSince,
  cleanupTrash,
  completionTimes,
  head,
  importBackup,
  mutateAndNotify,
  openStore,
  preferences,
  purgeTrash,
  subscribeWorkspace,
  trash,
  trashEntry,
  workspace,
} from './store.ts'
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_ZIP_BYTES } from '../shared/attachments.ts'
import { accountAttachments, attachmentCounts, listAttachments, putAttachment, readAttachment, removeAttachment } from './attachments.ts'
import { buildBackupZip, readBackupZip } from './backup-zip.ts'
import { workspaceToIcs, workspaceToMarkdown } from './export.ts'
import { buildBackupPayload, importModeSchema, MAX_BACKUP_BYTES } from '../shared/backup.ts'
import { preferenceChange } from '../shared/preferences.ts'
import { mcpRoutes } from './mcp.ts'
import webpush from 'web-push'
import { notifyNewDeviceLogin, pushService } from './push.ts'
import { logger, logRequest, requestId, tagMeta, tagReason } from './log.ts'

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
  customLogger?: FastifyBaseLogger,
) {
  const logInstance = customLogger ?? (schedule ? (logger as FastifyBaseLogger) : undefined)
  const app = Fastify({
      ...(logInstance ? { loggerInstance: logInstance } : { logger: false }),
      logController: new LogController({ disableRequestLogging: true }),
      requestIdHeader: false,
      genReqId: requestId,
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
    db = openStore(file, app.log)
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
  app.addHook('onResponse', async (r, p) => logRequest(r, p))
  app.addHook('onRequest', async (r, p) => {
    p.header('X-Request-Id', r.id)
    p.header('X-Content-Type-Options', 'nosniff')
    if (r.url.startsWith('/api/') || r.url.startsWith('/mcp'))
      p.header('Cache-Control', 'no-store')
    if (r.method !== 'GET' && r.method !== 'HEAD' && r.url.startsWith('/api/')) {
      if (
        r.headers['sec-fetch-site'] &&
        r.headers['sec-fetch-site'] !== 'same-origin'
      ) {
        tagMeta(r, { secFetchSite: r.headers['sec-fetch-site'] })
        throw new DomainError('请在 MinTODO 页面内操作', 403)
      }
      if (r.headers.origin) {
        const expected = URL.parse(
          (isHttps(r) ? 'https' : 'http') + '://' + r.host,
        )?.origin
        if (r.headers.origin !== expected) {
          tagMeta(r, { origin: r.headers.origin, expected })
          throw new DomainError('请在 MinTODO 页面内操作', 403)
        }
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
    const message =
      e instanceof z.ZodError
        ? e.issues.map((i) => i.path.join('.') + ' ' + i.message).join('，')
        : e.message
    if (code >= 500) r.log.error({ err: e }, 'request failed')
    else tagReason(r, message)
    p.code(code).send({ error: code >= 500 ? '服务器处理失败' : message })
  })
  const sseClosers = new Map<() => void, { uid: string; active: () => boolean; revoke: () => void }>()
  authRoutes(app, db, {
    onSessionRevocation: uid => {
      for (const stream of sseClosers.values()) {
        if (stream.uid === uid && !stream.active()) stream.revoke()
      }
    },
    onNewDeviceLogin: (uid, deviceId, deviceSummary) => {
      void notifyNewDeviceLogin(
        app,
        db,
        send ?? webpush.sendNotification,
        uid,
        deviceId,
        deviceSummary,
      )
    },
  })
  app.get('/api/health', async () => ({ ok: true }))
  const requireSyncProtocol = (r: { headers: Record<string, string | string[] | undefined> }) => {
    const raw = r.headers['x-mintodo-protocol']
    const value = Array.isArray(raw) ? raw[0] : raw
    const version = Number(value)
    if (!Number.isInteger(version) || version < MIN_SYNC_PROTOCOL) {
      tagMeta(r, { protocol: value ?? 'missing', minProtocol: MIN_SYNC_PROTOCOL })
      throw new DomainError('客户端版本过低，请刷新页面以继续同步', 426)
    }
  }
  app.get('/api/account/preferences', async r => {
    requireSyncProtocol(r)
    return preferences(db, requireUser(db, r).id)
  })
  app.patch('/api/account/preferences', async r => {
    requireSyncProtocol(r)
    return changePreferences(db, requireUser(db, r).id, preferenceChange.parse(r.body))
  })
  app.get('/api/account/trash', async r => {
    requireSyncProtocol(r)
    return trash(db, requireUser(db, r).id)
  })
  app.delete('/api/account/trash/:op', async r => {
    requireSyncProtocol(r)
    const uid = requireUser(db, r).id
    const { op } = z.object({ op: z.string().uuid() }).parse(r.params)
    purgeTrash(db, uid, op)
    return { ok: true }
  })
  app.post('/api/account/trash/:op/restore', async r => {
    requireSyncProtocol(r)
    const uid = requireUser(db, r).id
    const { op } = z.object({ op: z.string().uuid() }).parse(r.params)
    if (!trashEntry(db, uid, op)) throw new DomainError('找不到可恢复的删除记录', 404)
    return mutateAndNotify(db, uid, {
      opId: crypto.randomUUID(), base: 0, guards: [],
      command: { action: 'undo', target: op, id: op, kind: 'task', values: {} },
    })
  })
  app.addContentTypeParser([...IMAGE_TYPES, 'application/zip'], { parseAs: 'buffer' }, (_r, body, done) => done(null, body))
  const attachmentsPath = '/api/tasks/:taskId/attachments'
  const taskParams = z.object({ taskId: z.string().uuid() })
  const imageParams = taskParams.extend({ id: z.string().uuid() })
  app.get(attachmentsPath, async r => {
    const { id: uid } = requireUser(db, r)
    const { taskId } = taskParams.parse(r.params)
    return listAttachments(db, uid, taskId)
  })
  app.get(attachmentsPath + '/:id', async (r, p) => {
    const { id: uid } = requireUser(db, r)
    const { taskId, id } = imageParams.parse(r.params)
    const file = readAttachment(db, uid, taskId, id)
    return p.type(file.mime).send(Buffer.from(file.data))
  })
  app.put(attachmentsPath + '/:id', { bodyLimit: MAX_IMAGE_BYTES }, async r => {
    const { id: uid } = requireUser(db, r)
    const { taskId, id } = imageParams.parse(r.params)
    if (!Buffer.isBuffer(r.body)) throw new DomainError('请求没有包含图片')
    const data = r.body
    return atomic(db, () => {
      cleanupTrash(db, uid)
      return putAttachment(db, uid, taskId, id, r.headers['content-type'] ?? '', data)
    })
  })
  app.delete(attachmentsPath + '/:id', async r => {
    const { id: uid } = requireUser(db, r)
    const { taskId, id } = imageParams.parse(r.params)
    removeAttachment(db, uid, taskId, id)
    return { ok: true }
  })
  app.get(
    '/api/account/export',
    { config: { rateLimit: { max: 20, timeWindow: '5 minutes' } } },
    async (r, p) => {
      const u = requireUser(db, r)
      const { format } = z
        .object({ format: z.enum(['json', 'markdown', 'zip']).default('json') })
        .parse(r.query)
      const day = new Date().toISOString().slice(0, 10)
      const w = workspace(db, u.id)
      if (format === 'markdown') {
        return p
          .header('Content-Type', 'text/markdown; charset=utf-8')
          .header(
            'Content-Disposition',
            `attachment; filename="mintodo-${day}.md"`,
          )
          .send(workspaceToMarkdown(w))
      }
      const payload = buildBackupPayload(w, preferences(db, u.id), completionTimes(db, u.id))
      if (format === 'zip') {
        return p
          .type('application/zip')
          .header('Content-Disposition', `attachment; filename="mintodo-${day}.zip"`)
          .send(buildBackupZip(payload, accountAttachments(db, u.id)))
      }
      return p
        .header('Content-Type', 'application/json; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="mintodo-${day}.json"`)
        .send(JSON.stringify(payload, null, 2))
    },
  )
  app.post(
    '/api/account/import',
    {
      bodyLimit: MAX_BACKUP_BYTES + 1024 * 1024,
      config: { rateLimit: { max: 10, timeWindow: '5 minutes' } },
    },
    async (r) => {
      requireSyncProtocol(r)
      const u = requireUser(db, r)
      const body = z
        .object({
          opId: z.string().uuid(),
          mode: importModeSchema,
          data: z.unknown(),
        })
        .strict()
        .parse(r.body)
      const result = importBackup(db, u.id, {
        opId: body.opId,
        mode: body.mode,
        data: body.data,
      })
      r.log.info(
        { module: 'import', uid: u.id, mode: body.mode, cursor: result.cursor, stats: result.stats },
        'account backup imported',
      )
      return result
    },
  )
  app.post('/api/account/import-zip', {
    onRequest: async r => { requireSyncProtocol(r); requireUser(db, r) },
    bodyLimit: MAX_ZIP_BYTES,
    config: { rateLimit: { max: 10, timeWindow: '5 minutes' } },
  }, async r => {
    const u = requireUser(db, r)
    const { opId, mode } = z.object({ opId: z.string().uuid(), mode: importModeSchema }).parse(r.query)
    if (!Buffer.isBuffer(r.body) || r.headers['content-type'] !== 'application/zip')
      throw new DomainError('请选择 ZIP 备份', 415)
    const { payload, attachments } = readBackupZip(r.body)
    return importBackup(db, u.id, { opId, mode, data: payload, attachments })
  })
  app.post(
    '/api/account/archive-completed',
    { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } },
    async (r) => {
      const u = requireUser(db, r)
      const { olderThanDays } = z
        .object({
          olderThanDays: z.number().int().min(1).max(3650).default(90),
        })
        .parse(r.body ?? {})
      return archiveCompletedTasks(db, u.id, olderThanDays)
    },
  )
  app.get(
    '/api/calendar.ics',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (r, p) => {
      const q = z
        .object({ token: z.string().min(1).optional() })
        .parse(r.query)
      const bearer = r.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
      const { uid } = calendarIdentity(db, q.token ?? bearer)
      return p
        .header('Content-Type', 'text/calendar; charset=utf-8')
        .header('Cache-Control', 'no-store')
        .send(workspaceToIcs(workspace(db, uid)))
    },
  )
  app.get('/api/events', async (r, p) => {
    const u = session(db, r)
    const { account } = z.object({ account: z.string().uuid() }).parse(r.query)
    if (!u || u.id !== account) {
      throw new DomainError('请重新登录此账号', 401)
    }
    p.hijack()
    p.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    })
    const active = () => session(db, r)?.id === u.id
    const sendCursor = (cursor: number) => {
      if (!active()) return revoke()
      if (!p.raw.destroyed && !p.raw.writableEnded) {
        p.raw.write(`data: ${JSON.stringify({ cursor })}\n\n`)
      }
    }
    const openedAt = performance.now()
    r.log.debug({ module: 'sse', uid: u.id }, 'event stream opened')
    const unsubscribe = subscribeWorkspace(db, u.id, sendCursor)
    const ping = setInterval(() => {
      if (!active()) return revoke()
      if (!p.raw.destroyed && !p.raw.writableEnded) {
        p.raw.write(': ping\n\n')
      }
    }, 25000)
    ping.unref()
    const cleanup = () => {
      if (!sseClosers.delete(cleanup)) return
      clearInterval(ping)
      unsubscribe()
      r.log.debug(
        { module: 'sse', uid: u.id, durationMs: Math.round(performance.now() - openedAt) },
        'event stream closed',
      )
      if (!p.raw.destroyed && !p.raw.writableEnded) p.raw.end()
    }
    const revoke = () => {
      if (!p.raw.destroyed && !p.raw.writableEnded) p.raw.write('event: auth-revoked\ndata: {}\n\n')
      cleanup()
    }
    sseClosers.set(cleanup, { uid: u.id, active, revoke })
    r.raw.once('close', cleanup)
    sendCursor(head(db, u.id))
  })
  app.get('/api/sync', async (r) => {
    requireSyncProtocol(r)
    const u = requireUser(db, r),
      q = z
        .object({
          since: z.coerce.number().int().nonnegative().optional(),
          anchor: z.string().uuid().optional(),
        })
        .parse(r.query)
    const res = changesSince(db, u.id, q.since, q.anchor)
    tagMeta(r, { sync: 'workspace' in res ? 'snapshot' : 'delta', cursor: res.cursor })
    return { ...res, attachmentTaskIds: [...attachmentCounts(db, u.id).keys()] }
  })
  app.post(
    '/api/operations',
    { config: { rateLimit: { max: 180, timeWindow: '1 minute' } } },
    async (r) => {
      requireSyncProtocol(r)
      const uid = requireUser(db, r).id
      const body = mutation.parse(r.body)
      tagMeta(
        r,
        body.command.action === 'batch'
          ? { action: 'batch', count: body.command.commands?.length ?? 0 }
          : { action: body.command.action, kind: body.command.kind },
      )
      const res = mutateAndNotify(db, uid, body)
      tagMeta(r, { cursor: res.cursor })
      return res
    },
  )
  mcpRoutes(app, db)
  const tick = pushService(app, db, send)
  let active: Promise<void> | undefined
  const timer = schedule
    ? setInterval(() => {
        if (!active)
          active = tick()
            .catch((err) => app.log.error({ err, module: 'push' }, 'reminder tick failed'))
            .finally(() => {
              active = undefined
            })
      }, 10000)
    : null
  timer?.unref()
  app.get('/manifest.webmanifest', async (r, p) => {
    const chPlatform = String(r.headers['sec-ch-ua-platform'] || '')
    const ua = String(r.headers['user-agent'] || '')
    const isWindows = /windows/i.test(chPlatform) || /windows/i.test(ua)
    const isIOS = /iphone|ipad|ipod/i.test(ua)
    const chScheme = String(r.headers['sec-ch-prefers-color-scheme'] || '').toLowerCase()
    const isLight = chScheme === 'light'
    const base = isIOS
      ? 'icon'
      : isWindows
        ? (isLight ? 'icon_light_circle' : 'icon_circle')
        : (isLight ? 'icon_light' : 'icon')
    p.header('Content-Type', 'application/manifest+json; charset=utf-8')
    p.header('Cache-Control', 'no-cache')
    p.header('Vary', 'User-Agent, Sec-CH-UA-Platform, Sec-CH-Prefers-Color-Scheme')
    return {
      id: '/',
      name: 'MinTODO',
      short_name: 'MinTODO',
      lang: 'zh-CN',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#f8faf8',
      theme_color: '#195744',
      icons: [
        {
          src: `/${base}-192.png`,
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: `/${base}-512.png`,
          sizes: '512x512',
          type: 'image/png',
          purpose: isWindows ? 'any' : 'any maskable',
        },
      ],
    }
  })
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
        if (path.endsWith('index.html')) {
          res.setHeader('Accept-CH', 'Sec-CH-UA-Platform, Sec-CH-Prefers-Color-Scheme')
        }
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
        )
      },
    })
  app.addHook('onClose', async () => {
    for (const close of sseClosers.keys()) close()
    if (timer) clearInterval(timer)
    await active
    db.close()
  })
  return { app, db, tick }
}
