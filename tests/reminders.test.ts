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
      listId = Object.values(workspace(service.db, uid)).find(e => e.kind === 'list')!.id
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

test('test notification endpoint: status, immediate, delayed, expired and failure handling', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mintodo-push-test-')),
    file = join(dir, 'db'),
    host = 'localhost:8789',
    origin = 'http://localhost:8789'
  const delivered: { type?: string; user?: string; title?: string; body?: string; sentAt?: string }[] = []
  let nextError: (Error & { statusCode?: number }) | null = null
  const send: typeof webpush.sendNotification = async (_sub, payload) => {
    if (nextError) {
      const err = nextError
      nextError = null
      throw err
    }
    delivered.push(JSON.parse(String(payload)))
    return { statusCode: 201, headers: {}, body: '' }
  }
  const service = await createApp(file, false, send)
  try {
    const r = await service.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host, origin },
      payload: { username: '推送测试', secret: 'a'.repeat(64), remember: true },
    })
    const uid = r.json().user.id,
      headers = {
        host,
        origin,
        cookie: r.cookies.map((c) => c.name + '=' + c.value).join('; '),
        'x-mintodo-account': uid,
      }
    const payload = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/test-push-endpoint',
      keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
    }
    // Unsubscribed status & rejected test push
    const statusBefore = await service.app.inject({
      method: 'GET',
      url: '/api/push/status',
      headers,
    })
    assert.equal(statusBefore.statusCode, 200)
    assert.equal(statusBefore.json().subscribed, false)
    const noSub = await service.app.inject({
      method: 'POST',
      url: '/api/push/test',
      headers,
      payload: {},
    })
    assert.equal(noSub.statusCode, 400)

    // Subscribe and verify status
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
    const statusAfter = await service.app.inject({
      method: 'GET',
      url: '/api/push/status',
      headers,
    })
    assert.equal(statusAfter.json().subscribed, true)

    // Immediate test push
    const immediate = await service.app.inject({
      method: 'POST',
      url: '/api/push/test',
      headers,
      payload: { delay: 0 },
    })
    assert.equal(immediate.statusCode, 200)
    assert.equal(immediate.json().ok, true)
    assert.equal(delivered.length, 1)
    assert.equal(delivered[0].type, 'test')
    assert.equal(delivered[0].user, uid)
    assert.ok(delivered[0].title)

    // Delayed test push (1s)
    const delayed = await service.app.inject({
      method: 'POST',
      url: '/api/push/test',
      headers,
      payload: { delay: 1 },
    })
    assert.equal(delayed.statusCode, 200)
    assert.equal(delayed.json().scheduled, true)
    assert.equal(delayed.json().delay, 1)
    await new Promise((resolve) => setTimeout(resolve, 1150))
    assert.equal(delivered.length, 2)
    assert.equal(delivered[1].type, 'test')

    // Upstream failure returns 424 with descriptive message
    nextError = Object.assign(Error('upstream unavailable'), { statusCode: 503 })
    const failed = await service.app.inject({
      method: 'POST',
      url: '/api/push/test',
      headers,
      payload: { delay: 0 },
    })
    assert.equal(failed.statusCode, 424)
    assert.match(failed.json().error, /503/)

    // Expired subscription (410) cleans up subscription
    nextError = Object.assign(Error('gone'), { statusCode: 410 })
    const expired = await service.app.inject({
      method: 'POST',
      url: '/api/push/test',
      headers,
      payload: { delay: 0 },
    })
    assert.equal(expired.statusCode, 410)
    const statusExpired = await service.app.inject({
      method: 'GET',
      url: '/api/push/status',
      headers,
    })
    assert.equal(statusExpired.json().subscribed, false)
  } finally {
    await service.app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
