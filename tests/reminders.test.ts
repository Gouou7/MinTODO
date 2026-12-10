import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type webpush from 'web-push'
import { createApp } from '../server/app.ts'
import { head, mutate, workspace } from '../server/store.ts'
import { prepare } from '../shared/model.ts'
import type { Input } from '../shared/model.ts'

test('persistent reminder delivery, retries, reschedule, re-subscribe, cancellation and revocation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mintodo-alarm-')),
    file = join(dir, 'db'),
    host = 'localhost:8788',
    origin = 'http://localhost:8788'
  const messages: { task: string; due: string }[] = []
  let fail = true
  const send: typeof webpush.sendNotification = async (_sub, payload) => {
    if (fail) {
      fail = false
      throw Object.assign(Error('服务暂时不可用'), { statusCode: 503 })
    }
    messages.push(JSON.parse(String(payload)))
    return { statusCode: 201, headers: {}, body: '' }
  }
  let service = await createApp(file, false, send)
  try {
    const r = await service.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host, origin },
      payload: { username: '测试', secret: 'f'.repeat(64), remember: true },
    })
    const uid = r.json().user.id,
      headers = {
        host,
        origin,
        cookie: r.cookies.map((c) => c.name + '=' + c.value).join('; '),
        'x-mintodo-account': uid,
      }
    const payload = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/test-fixture',
      keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
    }
    const subscribe = () =>
      service.app.inject({ method: 'POST', url: '/api/push', headers, payload })
    assert.equal((await subscribe()).statusCode, 200)
    const denied = await service.app.inject({
      method: 'POST',
      url: '/api/push',
      headers,
      payload: { ...payload, endpoint: 'http://localhost' },
    })
    assert.equal(denied.statusCode, 400)
    const run = (input: Input) =>
      mutate(
        service.db,
        uid,
        prepare(workspace(service.db, uid), input, head(service.db, uid))
          .mutation,
      )
    const task = randomUUID(),
      listId = Object.keys(workspace(service.db, uid))[0]
    const due = new Date().toISOString()
    run({
      action: 'create',
      id: task,
      values: { title: '提醒', listId, remindAt: due },
    })
    await service.tick()
    assert.equal(messages.length, 0)
    assert.ok(
      Number(service.db.prepare('SELECT retry FROM deliveries').get()?.retry) >
        Date.now(),
    )
    service.db.exec('UPDATE deliveries SET retry=0')
    await service.app.close()
    service = await createApp(file, false, send)
    await service.tick()
    assert.equal(messages.length, 1)
    assert.equal(messages[0].task, task)
    await subscribe()
    await service.tick()
    assert.equal(messages.length, 1)
    run({
      action: 'edit',
      id: task,
      values: { remindAt: new Date(Date.now() + 60000).toISOString() },
    })
    await service.tick()
    assert.equal(messages.length, 1)
    const check = await service.app.inject({
      method: 'GET',
      url: '/api/push/check?task=' + task + '&due=' + encodeURIComponent(due),
      headers,
    })
    assert.equal(check.json().active, false)
    run({ action: 'toggle', id: task, completed: true })
    assert.equal(
      service.db.prepare('SELECT COUNT(*) n FROM alarms').get()?.n,
      0,
    )
    assert.equal(
      (
        await service.app.inject({
          method: 'DELETE',
          url: '/api/push',
          headers,
        })
      ).statusCode,
      200,
    )
    assert.equal(
      service.db.prepare('SELECT COUNT(*) n FROM subscriptions').get()?.n,
      0,
    )
    // Re-subscribe from a new device (same user) and verify failed push stops after retry cap.
    const relogin = await service.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { host, origin },
      payload: { username: '测试', secret: 'f'.repeat(64), remember: true },
    })
    const reloginHeaders = {
      host,
      origin,
      cookie: relogin.cookies.map((c) => c.name + '=' + c.value).join('; '),
      'x-mintodo-account': uid,
    }
    assert.equal(
      (
        await service.app.inject({
          method: 'POST',
          url: '/api/push',
          headers,
          payload,
        })
      ).statusCode,
      200,
    )
    assert.equal(
      (
        await service.app.inject({
          method: 'POST',
          url: '/api/push',
          headers: reloginHeaders,
          payload,
        })
      ).statusCode,
      200,
    )
    const oldDevice = service.db
      .prepare('SELECT device FROM subscriptions WHERE endpoint=?')
      .get(payload.endpoint)?.device
    assert.ok(oldDevice)
    let failCount = 0
    await service.app.close()
    service = await createApp(file, false, async () => {
      failCount++
      throw Object.assign(Error('永久失败'), { statusCode: 400 })
    })
    const failingTask = randomUUID()
    mutate(
      service.db,
      uid,
      prepare(
        workspace(service.db, uid),
        {
          action: 'create',
          id: failingTask,
          values: {
            title: '反复失败提醒',
            listId,
            remindAt: new Date().toISOString(),
          },
        },
        head(service.db, uid),
      ).mutation,
    )
    for (let i = 0; i < 8; i++) {
      service.db.exec('UPDATE deliveries SET retry=0')
      await service.tick()
    }
    assert.equal(failCount, 5)
  } finally {
    await service.app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
