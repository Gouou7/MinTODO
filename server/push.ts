import webpush from 'web-push'
import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import type { DB } from './store.ts'
import { requireUser, session, digest } from './auth.ts'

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
  app.post('/api/push', async (r) => {
    const u = requireUser(db, r),
      b = subscription.parse(r.body)
    db.prepare(
      'INSERT INTO subscriptions(endpoint,device,data,created) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET data=excluded.data WHERE subscriptions.device=excluded.device',
    ).run(b.endpoint, u.device, JSON.stringify(b), new Date().toISOString())
    return { ok: true }
  })
  app.delete('/api/push', async (r) => {
    db.prepare('DELETE FROM subscriptions WHERE device=?').run(
      requireUser(db, r).device,
    )
    return { ok: true }
  })
  let busy = false
  async function tick() {
    if (busy) return
    busy = true
    try {
      const next = db
        .prepare(
          `SELECT a.*,s.endpoint,s.data,o.data taskData FROM alarms a JOIN devices d ON d.uid=a.uid JOIN subscriptions s ON s.device=d.id
        JOIN users u ON u.id=a.uid AND u.disabled=0 JOIN objects o ON o.uid=a.uid AND o.id=a.task
        LEFT JOIN deliveries j ON j.uid=a.uid AND j.task=a.task AND j.due=a.due AND j.endpoint=s.endpoint
        WHERE a.due<=? AND a.due>=s.created AND (j.sent IS NULL OR (j.sent=0 AND j.retry<=?)) ORDER BY a.due LIMIT 30`,
        )
        .all(new Date().toISOString(), Date.now())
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
        } catch (e) {
          if ([404, 410].includes((e as { statusCode: number }).statusCode)) {
            db.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(
              row.endpoint,
            )
            continue
          }
        }
        db.prepare(
          'INSERT OR REPLACE INTO deliveries SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM subscriptions WHERE endpoint=?) AND EXISTS(SELECT 1 FROM alarms WHERE uid=? AND task=? AND due=?)',
        ).run(
          row.uid,
          row.task,
          row.due,
          row.endpoint,
          Date.now() + 60000,
          sent,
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
