import webpush from 'web-push'
import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import type { DB } from './store.ts'
import { DomainError } from '../shared/model.ts'
import { cleanupExpired, requireUser, session, digest } from './auth.ts'

/** 推送失败原因：优先取推送服务返回的响应体，其次是网络错误信息（如 DNS、超时）。 */
function pushReason(e: unknown) {
  const body = (e as { body?: unknown }).body
  const text = typeof body === 'string' && body.trim() ? body.trim() : e instanceof Error ? e.message : String(e)
  return text.slice(0, 300)
}
function validEndpoint(s: string) {
  try {
    const u = new URL(s)
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      (u.hostname === 'fcm.googleapis.com' ||
        [
          'push.apple.com',
          'push.services.mozilla.com',
          'notify.windows.com',
        ].some(
          (domain) =>
            u.hostname === domain || u.hostname.endsWith('.' + domain),
        ))
    )
  } catch {
    return false
  }
}
const subscription = z.object({
  endpoint: z.string().max(4096).refine(validEndpoint, '不支持此推送服务地址'),
  keys: z.object({
    p256dh: z.string().regex(/^[\w-]{87}$/),
    auth: z.string().regex(/^[\w-]{22}$/),
  }),
})
const testPushBody = z
  .object({
    delay: z.number().int().min(0).max(30).default(0),
  })
  .default({})
export function pushService(
  app: FastifyInstance,
  db: DB,
  send = webpush.sendNotification,
) {
  const stored = db
    .prepare("SELECT value FROM settings WHERE key='vapid'")
    .get()
  const keys: ReturnType<typeof webpush.generateVAPIDKeys> = stored
    ? JSON.parse(String(stored.value))
    : webpush.generateVAPIDKeys()
  if (!stored)
    db.prepare("INSERT INTO settings VALUES('vapid',?)").run(
      JSON.stringify(keys),
    )
  app.get('/api/push/check', async (r) => {
    const q = z
      .object({ task: z.string().uuid(), due: z.string().datetime() })
      .parse(r.query)
    const uid = z.string().uuid().parse(r.headers['x-mintodo-account']),
      current = session(db, r)
    if (current && current.id !== uid) return { active: false }
    const device =
      current?.device ??
      db
        .prepare(
          'SELECT d.id FROM devices d JOIN users u ON u.id=d.uid WHERE d.uid=? AND d.browser=? AND d.until>? AND u.disabled=0',
        )
        .get(uid, digest(r.cookies.mt_browser ?? ''), Date.now())?.id
    if (!device) return { active: false }
    return {
      active: !!db
        .prepare(
          'SELECT 1 FROM alarms a JOIN subscriptions s ON s.device=? WHERE a.uid=? AND a.task=? AND a.due=?',
        )
        .get(device, uid, q.task, q.due),
    }
  })
  app.get('/api/push/key', async (r) => {
    requireUser(db, r)
    return { key: keys.publicKey }
  })
  app.get('/api/push/status', async (r) => {
    const u = requireUser(db, r)
    const row = db
      .prepare('SELECT 1 FROM subscriptions WHERE device=? LIMIT 1')
      .get(u.device)
    return { subscribed: !!row }
  })
  app.post('/api/push', async (r) => {
    const u = requireUser(db, r),
      b = subscription.parse(r.body)
    db.prepare(
      'INSERT INTO subscriptions(endpoint,device,data,created) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET device=excluded.device, data=excluded.data WHERE EXISTS(SELECT 1 FROM devices d WHERE d.id=subscriptions.device AND d.uid=?)',
    ).run(
      b.endpoint,
      u.device,
      JSON.stringify(b),
      new Date().toISOString(),
      u.id,
    )
    return { ok: true }
  })
  app.delete('/api/push', async (r) => {
    db.prepare('DELETE FROM subscriptions WHERE device=?').run(
      requireUser(db, r).device,
    )
    return { ok: true }
  })
  const testTimers = new Set<ReturnType<typeof setTimeout>>()
  app.addHook('onClose', async () => {
    for (const timer of testTimers) clearTimeout(timer)
    testTimers.clear()
  })
  async function sendTestNotification(uid: string, device: string) {
    const subs = db
      .prepare('SELECT endpoint, data FROM subscriptions WHERE device=?')
      .all(device)
    if (subs.length === 0)
      throw new DomainError('当前设备尚未开启通知，请先点击“开启通知”', 400)
    const sentAt = new Date().toISOString()
    let delivered = 0,
      expired = 0,
      lastStatus: number | undefined
    for (const row of subs) {
      try {
        await send(
          JSON.parse(String(row.data)),
          JSON.stringify({
            type: 'test',
            user: uid,
            title: 'MinTODO 测试通知',
            body: '推送链路正常，此设备可以接收任务提醒。',
            sentAt,
          }),
          {
            TTL: 300,
            timeout: 8000,
            vapidDetails: {
              subject: process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
              ...keys,
            },
          },
        )
        delivered++
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode
        lastStatus = status
        if (status === 404 || status === 410) {
          db.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(
            row.endpoint,
          )
          expired++
          continue
        }
        app.log.warn({ module: 'push', status, device, reason: pushReason(e) }, 'test push notification failed')
      }
    }
    if (delivered > 0) return { ok: true, delivered, sentAt }
    if (expired > 0)
      throw new DomainError('此设备的推送订阅已失效，请重新开启通知', 410)
    throw new DomainError(
      '推送发送失败，请检查网络或服务器 VAPID 配置' +
        (lastStatus ? `（状态码 ${lastStatus}）` : ''),
      424,
    )
  }
  app.post(
    '/api/push/test',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (r) => {
      const u = requireUser(db, r),
        { delay } = testPushBody.parse(r.body ?? {})
      if (delay === 0) return sendTestNotification(u.id, u.device)
      const exists = db
        .prepare('SELECT 1 FROM subscriptions WHERE device=? LIMIT 1')
        .get(u.device)
      if (!exists)
        throw new DomainError('当前设备尚未开启通知，请先点击“开启通知”', 400)
      const timer = setTimeout(() => {
        testTimers.delete(timer)
        void sendTestNotification(u.id, u.device).catch((e) => {
          app.log.warn(
            { module: 'push', reason: pushReason(e), device: u.device },
            'delayed test push notification failed',
          )
        })
      }, delay * 1000)
      testTimers.add(timer)
      return { ok: true, scheduled: true, delay }
    },
  )
  const MAX_ATTEMPTS = 5
  let busy = false,
    lastCleanup = 0
  async function tick() {
    if (busy) return
    busy = true
    try {
      const nowMs = Date.now()
      if (nowMs - lastCleanup > 3600000) {
        lastCleanup = nowMs
        cleanupExpired(db, nowMs)
      }
      const next = db
        .prepare(
          `SELECT a.*,s.endpoint,s.data,o.data taskData,COALESCE(j.attempts,0) attempts FROM alarms a JOIN devices d ON d.uid=a.uid JOIN subscriptions s ON s.device=d.id
        JOIN users u ON u.id=a.uid AND u.disabled=0 JOIN objects o ON o.uid=a.uid AND o.id=a.task
        LEFT JOIN deliveries j ON j.uid=a.uid AND j.task=a.task AND j.due=a.due AND j.endpoint=s.endpoint
        WHERE a.due<=? AND a.due>=s.created AND (j.sent IS NULL OR (j.sent=0 AND j.attempts<? AND j.retry<=?)) ORDER BY a.due LIMIT 30`,
        )
        .all(new Date(nowMs).toISOString(), MAX_ATTEMPTS, nowMs)
      for (const row of next) {
        if (
          !db
            .prepare(
              'SELECT 1 FROM alarms a JOIN devices d ON a.uid=d.uid JOIN subscriptions s ON s.device=d.id WHERE a.uid=? AND a.task=? AND a.due=? AND s.endpoint=?',
            )
            .get(row.uid, row.task, row.due, row.endpoint)
        )
          continue
        let sent = 0
        try {
          await send(
            JSON.parse(String(row.data)),
            JSON.stringify({
              user: row.uid,
              task: row.task,
              title: JSON.parse(String(row.taskData)).title,
              due: row.due,
            }),
            {
              TTL: 3600,
              timeout: 8000,
              vapidDetails: {
                subject:
                  process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
                ...keys,
              },
            },
          )
          sent = 1
          app.log.debug({ module: 'push', uid: row.uid, task: row.task, due: row.due }, 'reminder delivered')
        } catch (e) {
          const status = (e as { statusCode?: number }).statusCode
          if (status === 404 || status === 410) {
            db.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(
              row.endpoint,
            )
            continue
          }
          app.log.warn(
            { module: 'push', status, task: row.task, attempt: Number(row.attempts) + 1, reason: pushReason(e) },
            'push notification delivery failed',
          )
        }
        const attempts = sent ? Number(row.attempts) : Number(row.attempts) + 1
        const backoff = Math.min(4 * 3600000, 60000 * 4 ** Math.max(0, attempts - 1))
        db.prepare(
          'INSERT OR REPLACE INTO deliveries(uid,task,due,endpoint,retry,sent,attempts) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM subscriptions WHERE endpoint=?) AND EXISTS(SELECT 1 FROM alarms WHERE uid=? AND task=? AND due=?)',
        ).run(
          row.uid,
          row.task,
          row.due,
          row.endpoint,
          Date.now() + backoff,
          sent,
          attempts,
          row.endpoint,
          row.uid,
          row.task,
          row.due,
        )
      }
    } finally {
      busy = false
    }
  }
  return tick
}

export async function notifyNewDeviceLogin(
  app: FastifyInstance,
  db: DB,
  send: typeof webpush.sendNotification,
  uid: string,
  excludeDeviceId: string,
  deviceSummary: string,
) {
  const stored = db.prepare("SELECT value FROM settings WHERE key='vapid'").get()
  if (!stored) return
  const keys = JSON.parse(String(stored.value)) as ReturnType<typeof webpush.generateVAPIDKeys>
  const subs = db
    .prepare(
      `SELECT s.endpoint, s.data
       FROM subscriptions s
       JOIN devices d ON d.id = s.device
       WHERE d.uid = ? AND d.id <> ? AND d.logged_out_at IS NULL`,
    )
    .all(uid, excludeDeviceId)
  if (!subs.length) return
  const payload = JSON.stringify({
    type: 'security',
    user: uid,
    title: '新设备登录提醒',
    body: `您的账号刚刚在新设备（${deviceSummary}）上登录，如非本人操作请及时检查已登录设备。`,
    sentAt: new Date().toISOString(),
  })
  const options = {
    TTL: 300,
    timeout: 8000,
    vapidDetails: {
      subject: process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
      ...keys,
    },
  }
  await Promise.allSettled(
    subs.map(async (row) => {
      try {
        await send(JSON.parse(String(row.data)), payload, options)
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode
        if (status === 404 || status === 410) {
          db.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(row.endpoint)
          return
        }
        app.log.warn({ module: 'push', status, uid, reason: pushReason(e) }, 'new device login push failed')
      }
    }),
  )
}
