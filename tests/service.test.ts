import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createApp } from '../server/app.ts'
import { workspace, mutate, head, openStore } from '../server/store.ts'
import { prepare } from '../shared/model.ts'
import type { Input } from '../shared/model.ts'

test('registration needs no configured origin and uses Secure cookies behind HTTPS proxies', async () => {
  const { app } = await createApp(':memory:', false)
  try {
    const payload = { username: 'Owner', secret: 'a'.repeat(64) }
    const register = (headers: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers,
        payload,
      })
    const denied = await register({
      host: 'localhost:5173',
      origin: 'https://external.example',
      'sec-fetch-site': 'cross-site',
    })
    assert.equal(denied.statusCode, 403)
    const local = await register({
      host: '127.0.0.1:5173',
      origin: 'http://127.0.0.1:5173',
      'sec-fetch-site': 'same-origin',
    })
    assert.equal(local.statusCode, 200, local.body)
    assert.equal(
      local.cookies.some((cookie) => cookie.secure),
      false,
    )

    const origins = [
      {
        host: '192.168.1.50:8788',
        origin: 'http://192.168.1.50:8788',
        secure: false,
      },
      {
        host: 'todo.example.com',
        origin: 'https://todo.example.com',
        secure: true,
      },
    ]
    for (const { host, origin, secure } of origins) {
      const reply = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: {
          host,
          origin,
          'sec-fetch-site': 'same-origin',
          ...(secure ? { 'x-forwarded-proto': 'https' } : {}),
        },
        payload,
      })
      assert.equal(reply.statusCode, 200, reply.body)
      assert.equal(reply.cookies.length, 2)
      assert.ok(reply.cookies.every((cookie) => !!cookie.secure === secure))
    }
    const client = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload,
    })
    assert.equal(client.statusCode, 200, client.body)

    const mcp = (origin?: string) =>
      app.inject({
        method: 'GET',
        url: '/mcp',
        headers: {
          host: 'todo.example.com',
          'x-forwarded-proto': 'https',
          ...(origin ? { origin } : {}),
        },
      })
    assert.equal((await mcp('https://external.example')).statusCode, 403)
    assert.equal((await mcp('https://todo.example.com')).statusCode, 401)
    assert.equal((await mcp()).statusCode, 401)
  } finally {
    await app.close()
  }
})

test('accounts, devices, conflict detection, durable alarms, backup and restoration', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mintodo-test-')),
    file = join(dir, 'db.sqlite'),
    origin = 'http://localhost:8788'
  const { app, db } = await createApp(file, false)
  try {
    const call = (
      url: string,
      method: 'GET' | 'POST' | 'DELETE',
      payload?: any,
      cookie = '',
      uid = '',
    ) =>
      app.inject({
        method,
        url,
        headers: { origin, cookie, 'x-mintodo-account': uid },
        ...(payload ? { payload } : {}),
      })
    const secret = 'a'.repeat(64),
      registered = await call('/api/auth/register', 'POST', {
        username: 'Admin',
        secret,
        remember: true,
      })
    assert.equal(registered.statusCode, 200, registered.body)
    const cookies = registered.cookies
        .map((c) => c.name + '=' + c.value)
        .join('; '),
      { user, recovery } = registered.json(),
      uid = user.id
    assert.equal(user.role, 'admin')
    assert.ok(recovery)
    assert.equal(
      (await call('/api/auth/register', 'POST', { username: 'Else', secret }))
        .statusCode,
      403,
    )
    const invite = (
      await call(
        '/api/admin/invite',
        'POST',
        { username: 'Else' },
        cookies,
        uid,
      )
    ).json().code
    const other = await call('/api/auth/register', 'POST', {
      username: 'Else',
      secret,
      invite,
    })
    assert.equal(other.statusCode, 200)
    const otherCookies = other.cookies
        .map((c) => c.name + '=' + c.value)
        .join('; '),
      otherId = other.json().user.id
    assert.equal(
      (await call('/api/sync', 'GET', undefined, otherCookies, uid)).statusCode,
      401,
    )
    assert.equal(
      (
        await call(
          '/api/admin/invite',
          'POST',
          { username: 'Third' },
          otherCookies,
          otherId,
        )
      ).statusCode,
      403,
    )
    const inbox = Object.keys(workspace(db, uid))[0],
      id = randomUUID()
    const prep = (c: Input) =>
      prepare(workspace(db, uid), c, head(db, uid)).mutation
    const due = '2030-01-01T12:00:00.000Z'
    const create = prep({
      action: 'create',
      id,
      values: { title: '初稿', listId: inbox, remindAt: due },
    })
    assert.deepEqual(mutate(db, uid, create), mutate(db, uid, create))
    assert.equal(
      db.prepare('SELECT due FROM alarms WHERE uid=?').get(uid)?.due,
      due,
    )
    const a = prep({ action: 'edit', id, values: { notes: '设备 A' } }),
      b = prep({ action: 'edit', id, values: { title: '设备 B' } }),
      conflict = prep({ action: 'edit', id, values: { title: '本机草稿' } })
    mutate(db, uid, a)
    mutate(db, uid, b)
    assert.throws(() => mutate(db, uid, conflict), /其他设备/)
    assert.equal(workspace(db, uid)[id].title, '设备 B')
    assert.equal(workspace(db, otherId)[id], undefined)
    const delta = (
      await call('/api/sync?since=1', 'GET', undefined, cookies, uid)
    ).json()
    assert.equal(delta.updates[id].notes, '设备 A')
    assert.equal(delta.cursor, 3)
    mutate(db, uid, prep({ action: 'toggle', id, completed: true }))
    assert.equal(db.prepare('SELECT COUNT(*) n FROM alarms').get()!.n, 0)
    mutate(db, uid, prep({ action: 'toggle', id, completed: false }))
    assert.equal(db.prepare('SELECT COUNT(*) n FROM alarms').get()!.n, 1)
    mutate(
      db,
      uid,
      prep({
        action: 'edit',
        id,
        values: { remindAt: '2031-01-01T12:00:00.000Z' },
      }),
    )
    const snapshot = join(dir, 'backup.sqlite')
    const backupArgs = ['server/backup.ts', snapshot],
      backupOptions = {
        env: { ...process.env, DB_PATH: file },
        stdio: 'pipe' as const,
      }
    execFileSync(process.execPath, backupArgs, backupOptions)
    assert.throws(() =>
      execFileSync(process.execPath, backupArgs, backupOptions),
    )
    const restored = openStore(snapshot)
    try {
      assert.deepEqual(workspace(restored, uid), workspace(db, uid))
      assert.equal(
        restored.prepare('SELECT due FROM alarms').get()?.due,
        '2031-01-01T12:00:00.000Z',
      )
    } finally {
      restored.close()
    }
    const token = (
      await call(
        '/api/account/tokens',
        'POST',
        { name: '测试', scope: 'write', until: null },
        cookies,
        uid,
      )
    ).json().token
    const changed = await call('/api/auth/recover', 'POST', {
      username: 'Admin',
      secret: 'b'.repeat(64),
      recovery,
    })
    assert.equal(changed.statusCode, 200)
    assert.notEqual(changed.json().recovery, recovery)
    assert.equal(
      (await call('/api/sync', 'GET', undefined, cookies, uid)).statusCode,
      401,
    )
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/mcp',
          headers: { authorization: 'Bearer ' + token },
          payload: {},
        })
      ).statusCode,
      401,
    )
    assert.equal(
      (await call('/api/auth/resume', 'POST', { id: uid }, cookies)).statusCode,
      401,
    )
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
test('two devices completing a recurring tree converge on one next occurrence', async () => {
  const { app, db } = await createApp(':memory:', false)
  try {
    const reply = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin: 'http://localhost:8788' },
      payload: { username: 'Tester', secret: '1'.repeat(64) },
    })
    const uid = reply.json().user.id,
      listId = Object.keys(workspace(db, uid))[0],
      parent = randomUUID(),
      left = randomUUID(),
      right = randomUUID()
    const op = (c: Input) =>
      prepare(workspace(db, uid), c, head(db, uid)).mutation
    mutate(
      db,
      uid,
      op({
        action: 'create',
        id: parent,
        values: { title: '重复', listId, due: '2027-01-01', repeat: 'day' },
      }),
    )
    for (const id of [left, right])
      mutate(
        db,
        uid,
        op({
          action: 'create',
          id,
          values: { title: '步骤', parentId: parent },
        }),
      )
    const a = op({ action: 'toggle', id: left, completed: true }),
      b = op({ action: 'toggle', id: right, completed: true }),
      overlap = op({ action: 'toggle', id: parent, completed: true })
    for (const m of [a, b, overlap, overlap]) mutate(db, uid, m)
    assert.equal(
      Object.values(workspace(db, uid)).filter(
        (t) => t.kind === 'task' && t.previousId === parent,
      ).length,
      1,
    )
  } finally {
    await app.close()
  }
})
