import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createApp } from '../server/app.ts'
import { workspace, mutate, head, openStore } from '../server/store.ts'
import { prepare, SYNC_PROTOCOL } from '../shared/model.ts'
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
    const crossOriginWithoutFetchMeta = await register({
      host: 'localhost:5173',
      origin: 'https://external.example',
    })
    assert.equal(crossOriginWithoutFetchMeta.statusCode, 403)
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
        proto: 'https, http',
      },
    ]
    for (const { host, origin, secure, proto } of origins) {
      const reply = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: {
          host,
          origin,
          'sec-fetch-site': 'same-origin',
          ...(secure ? { 'x-forwarded-proto': proto ?? 'https' } : {}),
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
    host = 'localhost:8788',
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
        headers: { host, origin, cookie, 'x-mintodo-account': uid, 'x-mintodo-protocol': String(SYNC_PROTOCOL) },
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
      { user } = registered.json(),
      uid = user.id
    assert.equal(user.role, 'admin')
    assert.equal(registered.json().recovery, undefined)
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
    const inbox = Object.values(workspace(db, uid)).find(e => e.kind === 'list')!.id,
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
    const verify = await call('/api/account/security/verify/password', 'POST', {
      action: 'recovery-add', secret,
    }, cookies, uid)
    assert.equal(verify.statusCode, 200, verify.body)
    const { proof } = verify.json()
    const prepared = await call('/api/account/security/recovery/options', 'POST', { action: 'recovery-add', proof }, cookies, uid)
    assert.equal(prepared.statusCode, 200, prepared.body)
    const { recovery, setup } = prepared.json()
    assert.equal((await call('/api/account/security/recovery/confirm', 'POST',
      { action: 'recovery-add', setup, proof, saved: true }, cookies, uid)).statusCode, 200)
    const start = await call('/api/auth/recovery/start', 'POST', { username: 'Admin', recovery })
    assert.equal(start.statusCode, 200, start.body)
    const recoveryCookies = start.cookies.map(c => c.name + '=' + c.value).join('; ')
    const changed = await call('/api/auth/recovery/finish', 'POST', {
      ticket: start.json().ticket, newSecret: 'b'.repeat(64), totp: 'disable',
    }, recoveryCookies)
    assert.equal(changed.statusCode, 200, changed.body)
    assert.equal(changed.json().user, undefined)
    assert.equal(changed.json().recovery, undefined)
    assert.equal(
      (await call('/api/sync', 'GET', undefined, cookies, uid)).statusCode,
      401,
    )
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: '/api/sync',
          headers: { host, origin, cookie: cookies, 'x-mintodo-account': uid },
        })
      ).statusCode,
      426,
    )
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: '/api/sync',
          headers: {
            host,
            origin,
            cookie: cookies,
            'x-mintodo-account': uid,
            'x-mintodo-protocol': String(SYNC_PROTOCOL - 1),
          },
        })
      ).statusCode,
      426,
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
      headers: { host: 'localhost:8788', origin: 'http://localhost:8788' },
      payload: { username: 'Tester', secret: '1'.repeat(64) },
    })
    const uid = reply.json().user.id,
      listId = Object.values(workspace(db, uid)).find(e => e.kind === 'list')!.id,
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
test('expired unremembered devices are hidden and MCP validates zone & returns rich change outcomes', async () => {
  const { app, db } = await createApp(':memory:', false)
  try {
    const host = 'localhost:8788',
      origin = 'http://localhost:8788'
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host, origin },
      payload: { username: 'McpUser', secret: '2'.repeat(64), remember: true },
    })
    const uid = reg.json().user.id,
      cookies = reg.cookies.map((c) => c.name + '=' + c.value).join('; ')
    // Create an unremembered login on another browser, then expire its session.
    const ephemeral = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { host, origin },
      payload: { username: 'McpUser', secret: '2'.repeat(64), remember: false },
    })
    assert.equal(ephemeral.statusCode, 200)
    db.prepare('UPDATE sessions SET until=0 WHERE device IN (SELECT id FROM devices WHERE until=0)').run()
    const devices = (
      await app.inject({
        method: 'GET',
        url: '/api/account/devices',
        headers: { host, origin, cookie: cookies, 'x-mintodo-account': uid },
      })
    ).json()
    assert.equal(devices.length, 1)

    const tok = (
      await app.inject({
        method: 'POST',
        url: '/api/account/tokens',
        headers: { host, origin, cookie: cookies, 'x-mintodo-account': uid },
        payload: { name: 'agent', scope: 'write', until: null },
      })
    ).json().token
    const mcpCall = (method: string, params: unknown) =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          host,
          origin,
          authorization: 'Bearer ' + tok,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
        },
        payload: { jsonrpc: '2.0', id: 1, method, params },
      })
    const badZone = await mcpCall('tools/call', {
      name: 'search_tasks',
      arguments: { zone: 'Invalid/Zone' },
    })
    assert.equal(badZone.json().result.isError, true)

    const inbox = Object.values(workspace(db, uid)).find(e => e.kind === 'list')!.id
    const opId = randomUUID()
    const created = await mcpCall('tools/call', {
      name: 'change_item',
      arguments: {
        operationId: opId,
        action: 'create',
        values: {
          title: '每日回顾',
          listId: inbox,
          due: '2027-03-01',
          repeat: 'day',
        },
      },
    })
    const createdBody = JSON.parse(created.json().result.content[0].text)
    assert.ok(createdBody.id)
    assert.equal(createdBody.task.listTitle, '收件箱')
    const toggled = await mcpCall('tools/call', {
      name: 'change_item',
      arguments: {
        operationId: randomUUID(),
        action: 'toggle',
        id: createdBody.id,
        completed: true,
      },
    })
    const toggledBody = JSON.parse(toggled.json().result.content[0].text)
    assert.equal(toggledBody.task.done, true)
    assert.ok(toggledBody.nextOccurrenceId)
  } finally {
    await app.close()
  }
})

test('ALLOW_REGISTRATION env toggle and admin user management lifecycle', async () => {
  const prev = process.env.ALLOW_REGISTRATION
  const { app } = await createApp(':memory:', false)
  try {
    const host = 'localhost:8788'
    const origin = 'http://localhost:8788'
    const call = (
      url: string,
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
      payload?: any,
      cookie = '',
      uid = '',
    ) =>
      app.inject({
        method,
        url,
        headers: { host, origin, cookie, 'x-mintodo-account': uid, 'x-mintodo-protocol': String(SYNC_PROTOCOL) },
        ...(payload ? { payload } : {}),
      })
    const secret = 'b'.repeat(64)

    // Default ALLOW_REGISTRATION is false
    delete process.env.ALLOW_REGISTRATION
    const initState = (await call('/api/auth/state', 'GET')).json()
    assert.equal(initState.bootstrap, true)
    assert.equal(initState.allowRegistration, false)

    const adminRes = await call('/api/auth/register', 'POST', {
      username: 'Admin',
      displayName: 'Helios',
      secret,
      remember: true,
    })
    assert.equal(adminRes.statusCode, 200)
    const adminCookie = adminRes.cookies.map((c) => c.name + '=' + c.value).join('; ')
    const adminId = adminRes.json().user.id
    assert.equal(adminRes.json().user.displayName, 'Helios')

    // Closed registration rejects direct registration
    const blocked = await call('/api/auth/register', 'POST', { username: 'Alice', secret })
    assert.equal(blocked.statusCode, 403)

    // Open registration via env allows direct registration
    process.env.ALLOW_REGISTRATION = 'true'
    assert.equal((await call('/api/auth/state', 'GET')).json().allowRegistration, true)
    const aliceRes = await call('/api/auth/register', 'POST', {
      username: 'Alice',
      displayName: 'Alice Wang',
      secret,
      remember: true,
    })
    assert.equal(aliceRes.statusCode, 200, aliceRes.body)
    const aliceId = aliceRes.json().user.id
    const aliceCookie = aliceRes.cookies.map((c) => c.name + '=' + c.value).join('; ')

    // Close registration again and test admin invite create + cancel
    process.env.ALLOW_REGISTRATION = 'false'
    const inv = (
      await call('/api/admin/invite', 'POST', { username: 'Bob', displayName: 'Bob Li' }, adminCookie, adminId)
    ).json()
    assert.ok(inv.id && inv.code)
    let adminData = (await call('/api/admin/users', 'GET', undefined, adminCookie, adminId)).json()
    assert.equal(adminData.allowRegistration, false)
    assert.equal(adminData.users.length, 2)
    assert.equal(adminData.invites.length, 1)

    assert.equal(
      (await call('/api/admin/invites/' + inv.id, 'DELETE', undefined, adminCookie, adminId)).statusCode,
      200,
    )
    adminData = (await call('/api/admin/users', 'GET', undefined, adminCookie, adminId)).json()
    assert.equal(adminData.invites.length, 0)

    // Disable Alice revokes session and blocks login
    assert.equal(
      (await call('/api/admin/users/' + aliceId, 'PATCH', { disabled: true }, adminCookie, adminId)).statusCode,
      200,
    )
    assert.equal((await call('/api/sync', 'GET', undefined, aliceCookie, aliceId)).statusCode, 401)
    assert.equal((await call('/api/auth/login', 'POST', { username: 'Alice', secret })).statusCode, 401)

    // Re-enable Alice allows login again
    assert.equal(
      (await call('/api/admin/users/' + aliceId, 'PATCH', { disabled: false }, adminCookie, adminId)).statusCode,
      200,
    )
    assert.equal((await call('/api/auth/login', 'POST', { username: 'Alice', secret })).statusCode, 200)

    // Delete Alice requires matching confirmationUsername and a target-bound authorization.
    const verified = await call('/api/account/security/verify/password', 'POST', {
      action: 'admin-delete', target: aliceId, secret,
    }, adminCookie, adminId)
    assert.equal(verified.statusCode, 200, verified.body)
    const { proof } = verified.json()
    assert.equal(
      (
        await call(
          '/api/admin/users/' + aliceId,
          'DELETE',
          { confirmationUsername: 'Wrong', proof },
          adminCookie,
          adminId,
        )
      ).statusCode,
      400,
    )
    assert.equal(
      (
        await call(
          '/api/admin/users/' + aliceId,
          'DELETE',
          { confirmationUsername: 'Alice', proof },
          adminCookie,
          adminId,
        )
      ).statusCode,
      200,
    )
    adminData = (await call('/api/admin/users', 'GET', undefined, adminCookie, adminId)).json()
    assert.equal(adminData.users.length, 1)
  } finally {
    if (prev === undefined) delete process.env.ALLOW_REGISTRATION
    else process.env.ALLOW_REGISTRATION = prev
    await app.close()
  }
})

test('MCP supports write_safe scope, annotations, batch/skip/trash/template/agenda/sync, resources and prompts', async () => {
  const { app, db } = await createApp(':memory:', false)
  try {
    const host = 'localhost:8788'
    const origin = 'http://localhost:8788'
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host, origin },
      payload: { username: 'McpPlus', secret: '3'.repeat(64), remember: true },
    })
    const uid = reg.json().user.id
    const cookies = reg.cookies.map((c) => c.name + '=' + c.value).join('; ')
    const authHeaders = {
      host,
      origin,
      cookie: cookies,
      'x-mintodo-account': uid,
      'x-mintodo-protocol': String(SYNC_PROTOCOL),
    }
    const inbox = Object.values(workspace(db, uid)).find(e => e.kind === 'list')!.id

    // Save preference timeZone and a template
    const templateId = randomUUID()
    const prefRes = await app.inject({
      method: 'PATCH',
      url: '/api/account/preferences',
      headers: authHeaders,
      payload: {
        opId: randomUUID(),
        timeZone: 'Asia/Shanghai',
        template: {
          id: templateId,
          title: '发布清单',
          items: [
            { title: '发布版本', notes: '检查清单', tags: ['release'], parent: null, offset: 0, time: null },
            { title: '跑回归测试', notes: '', tags: [], parent: 0, offset: 1, time: '10:00' },
          ],
        },
      },
    })
    assert.equal(prefRes.statusCode, 200)

    // Create write_safe and full write tokens
    const safeToken = (
      await app.inject({
        method: 'POST',
        url: '/api/account/tokens',
        headers: authHeaders,
        payload: { name: 'safe-agent', scope: 'write_safe', until: null },
      })
    ).json().token
    const fullToken = (
      await app.inject({
        method: 'POST',
        url: '/api/account/tokens',
        headers: authHeaders,
        payload: { name: 'full-agent', scope: 'write', until: null },
      })
    ).json().token

    const mcp = (tok: string, method: string, params: unknown = {}) =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          host,
          origin,
          authorization: 'Bearer ' + tok,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
        },
        payload: { jsonrpc: '2.0', id: 1, method, params },
      })

    // Check tools/list annotations & scope restrictions
    const safeTools = (await mcp(safeToken, 'tools/list')).json().result.tools as Array<{
      name: string
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
    }>
    const safeToolNames = new Set(safeTools.map((t) => t.name))
    assert.ok(safeToolNames.has('agenda'))
    assert.ok(safeToolNames.has('changes_since'))
    assert.ok(safeToolNames.has('batch_items'))
    assert.ok(safeToolNames.has('create_from_template'))
    assert.ok(safeToolNames.has('save_template'))
    assert.equal(safeToolNames.has('delete_template'), false)
    assert.ok(safeToolNames.has('restore_trash'))
    assert.ok(safeToolNames.has('undo_operation'))
    assert.equal(safeTools.find((t) => t.name === 'lists')?.annotations?.readOnlyHint, true)
    assert.equal(safeTools.find((t) => t.name === 'change_item')?.annotations?.destructiveHint, false)
    assert.equal(safeTools.find((t) => t.name === 'undo_operation')?.annotations?.destructiveHint, false)

    // Verify lastUsedAt is updated for safe-agent and null for unused full-agent
    const tokensBefore = (
      await app.inject({ method: 'GET', url: '/api/account/tokens', headers: authHeaders })
    ).json() as Array<{ name: string; scope: string; lastUsedAt: number | null }>
    assert.ok(tokensBefore.find((t) => t.name === 'safe-agent')?.lastUsedAt)
    assert.equal(tokensBefore.find((t) => t.name === 'full-agent')?.lastUsedAt, null)

    // Batch create parent + child + recurring task
    const parentId = randomUUID()
    const childId = randomUUID()
    const recurId = randomUUID()
    const batchRes = (
      await mcp(safeToken, 'tools/call', {
        name: 'batch_items',
        arguments: {
          operationId: randomUUID(),
          commands: [
            { action: 'create', id: parentId, values: { title: '大项目', listId: inbox, notes: '详细备注' } },
            { action: 'create', id: childId, values: { title: '子步骤', parentId } },
            { action: 'create', id: recurId, values: { title: '周会', listId: inbox, due: '2027-04-01', repeat: 'week' } },
          ],
        },
      })
    ).json().result
    const batchBody = JSON.parse(batchRes.content[0].text)
    assert.equal(batchBody.count, 3)
    const cursorAfterBatch = batchBody.cursor as number

    // write_safe forbids remove
    const forbiddenRemove = (
      await mcp(safeToken, 'tools/call', {
        name: 'change_item',
        arguments: { action: 'remove', id: childId },
      })
    ).json().result
    assert.equal(forbiddenRemove.isError, true)

    // Skip recurring task advances due date in place
    const skipRes = (
      await mcp(safeToken, 'tools/call', {
        name: 'change_item',
        arguments: { action: 'skip', id: recurId },
      })
    ).json().result
    const skipBody = JSON.parse(skipRes.content[0].text)
    assert.equal(skipBody.task.due, '2027-04-08')

    // search_tasks defaults to preference timeZone & supports includeNotes=false
    const searchRes = (
      await mcp(safeToken, 'tools/call', {
        name: 'search_tasks',
        arguments: { text: '大项目', includeNotes: false },
      })
    ).json().result
    const searchBody = JSON.parse(searchRes.content[0].text)
    assert.equal(searchBody.zone, 'Asia/Shanghai')
    assert.equal(searchBody.tasks.length, 1)
    assert.equal('notes' in searchBody.tasks[0], false)

    // lists includes openTaskCount / totalTaskCount
    const listsBody = JSON.parse(
      (await mcp(safeToken, 'tools/call', { name: 'lists', arguments: {} })).json().result.content[0].text,
    )
    assert.ok(listsBody[0].openTaskCount >= 3)
    assert.ok(listsBody[0].totalTaskCount >= 3)

    // list_templates + create_from_template
    const tplListBody = JSON.parse(
      (await mcp(safeToken, 'tools/call', { name: 'list_templates', arguments: {} })).json().result.content[0].text,
    )
    assert.equal(tplListBody.templates.length, 1)
    const fromTplOpId = randomUUID()
    const fromTplBody = JSON.parse(
      (
        await mcp(safeToken, 'tools/call', {
          name: 'create_from_template',
          arguments: { operationId: fromTplOpId, templateId, listId: inbox, startDate: '2027-05-01' },
        })
      ).json().result.content[0].text,
    )
    assert.equal(fromTplBody.count, 2)
    // Idempotent retry with same operationId succeeds without 409
    const fromTplRetry = (
      await mcp(safeToken, 'tools/call', {
        name: 'create_from_template',
        arguments: { operationId: fromTplOpId, templateId, listId: inbox, startDate: '2027-05-01' },
      })
    ).json().result
    assert.notEqual(fromTplRetry.isError, true)
    assert.equal(JSON.parse(fromTplRetry.content[0].text).rootId, fromTplBody.rootId)

    // Idempotent retry for change_item create with omitted id
    const autoCreateOpId = randomUUID()
    const auto1 = JSON.parse(
      (
        await mcp(safeToken, 'tools/call', {
          name: 'change_item',
          arguments: {
            operationId: autoCreateOpId,
            action: 'create',
            beforeId: parentId,
            values: { title: '排序在前', listId: inbox },
          },
        })
      ).json().result.content[0].text,
    )
    const auto2 = JSON.parse(
      (
        await mcp(safeToken, 'tools/call', {
          name: 'change_item',
          arguments: {
            operationId: autoCreateOpId,
            action: 'create',
            beforeId: parentId,
            values: { title: '排序在前', listId: inbox },
          },
        })
      ).json().result.content[0].text,
    )
    assert.equal(auto1.id, auto2.id)
    assert.ok(auto1.task.order < (workspace(db, uid)[parentId] as { order: number }).order)

    // write_safe cannot undo a creation (destructive), but can undo an edit
    const safeUndoCreate = (
      await mcp(safeToken, 'tools/call', {
        name: 'undo_operation',
        arguments: { targetOpId: autoCreateOpId },
      })
    ).json().result
    assert.equal(safeUndoCreate.isError, true)
    const editOpId = randomUUID()
    await mcp(safeToken, 'tools/call', {
      name: 'change_item',
      arguments: { operationId: editOpId, action: 'edit', id: auto1.id, values: { title: '临时改名' } },
    })
    const safeUndoEdit = (
      await mcp(safeToken, 'tools/call', {
        name: 'undo_operation',
        arguments: { targetOpId: editOpId },
      })
    ).json().result
    assert.notEqual(safeUndoEdit.isError, true)
    assert.equal((workspace(db, uid)[auto1.id] as { title: string }).title, '排序在前')

    // save_template from task subtree & delete_template (fullToken)
    const savedTplBody = JSON.parse(
      (
        await mcp(safeToken, 'tools/call', {
          name: 'save_template',
          arguments: { taskId: parentId, title: '项目模板' },
        })
      ).json().result.content[0].text,
    )
    assert.equal(savedTplBody.template.items.length, 2)
    const deletedTpl = (
      await mcp(fullToken, 'tools/call', {
        name: 'delete_template',
        arguments: { templateId: savedTplBody.template.id },
      })
    ).json().result
    assert.notEqual(deletedTpl.isError, true)

    // completedAt returned & filterable via completedAfter
    await mcp(safeToken, 'tools/call', {
      name: 'change_item',
      arguments: { action: 'toggle', id: auto1.id, completed: true },
    })
    const completedSearch = JSON.parse(
      (
        await mcp(safeToken, 'tools/call', {
          name: 'search_tasks',
          arguments: { view: 'completed', completedAfter: '2020-01-01', sort: 'completedAt' },
        })
      ).json().result.content[0].text,
    )
    assert.ok(completedSearch.tasks.some((t: { id: string; completedAt: string | null }) => t.id === auto1.id && !!t.completedAt))

    // get_subtree returns structured { tasks }
    const subRes = (
      await mcp(safeToken, 'tools/call', { name: 'get_subtree', arguments: { id: parentId } })
    ).json().result
    assert.equal(subRes.structuredContent.tasks.length, 2)

    // changes_since returns incremental updates
    const diffBody = JSON.parse(
      (
        await mcp(safeToken, 'tools/call', {
          name: 'changes_since',
          arguments: { since: cursorAfterBatch },
        })
      ).json().result.content[0].text,
    )
    assert.ok(diffBody.updates[fromTplBody.rootId])

    // agenda returns structured overview
    const agendaBody = JSON.parse(
      (
        await mcp(safeToken, 'tools/call', {
          name: 'agenda',
          arguments: { days: 7 },
        })
      ).json().result.content[0].text,
    )
    assert.equal(agendaBody.zone, 'Asia/Shanghai')
    assert.ok(Array.isArray(agendaBody.lists))

    // Full write token removes an item, then safe token restores it from trash
    const removeOpId = randomUUID()
    const removed = (
      await mcp(fullToken, 'tools/call', {
        name: 'change_item',
        arguments: { operationId: removeOpId, action: 'remove', id: fromTplBody.rootId },
      })
    ).json().result
    assert.notEqual(removed.isError, true)

    const trashBody = JSON.parse(
      (await mcp(safeToken, 'tools/call', { name: 'list_trash', arguments: {} })).json().result.content[0].text,
    )
    assert.ok(trashBody.items.some((item: { op: string }) => item.op === removeOpId))

    const restoredBody = JSON.parse(
      (
        await mcp(safeToken, 'tools/call', {
          name: 'restore_trash',
          arguments: { targetOpId: removeOpId },
        })
      ).json().result.content[0].text,
    )
    assert.equal(restoredBody.restoredOpId, removeOpId)
    assert.ok(workspace(db, uid)[fromTplBody.rootId])

    // Full write token can undo_operation
    const createOpId = randomUUID()
    const created = JSON.parse(
      (
        await mcp(fullToken, 'tools/call', {
          name: 'change_item',
          arguments: {
            operationId: createOpId,
            action: 'create',
            values: { title: '临时事项', listId: inbox },
          },
        })
      ).json().result.content[0].text,
    )
    assert.ok(workspace(db, uid)[created.id])
    const undone = JSON.parse(
      (
        await mcp(fullToken, 'tools/call', {
          name: 'undo_operation',
          arguments: { targetOpId: createOpId },
        })
      ).json().result.content[0].text,
    )
    assert.equal(undone.undoneOpId, createOpId)
    assert.equal(workspace(db, uid)[created.id], undefined)

    // Resources & Prompts
    const resources = (await mcp(safeToken, 'resources/list')).json().result.resources
    assert.ok(resources.some((r: { uri: string }) => r.uri === 'mintodo://today'))
    const todayRes = (await mcp(safeToken, 'resources/read', { uri: 'mintodo://today' })).json().result
    assert.equal(JSON.parse(todayRes.contents[0].text).zone, 'Asia/Shanghai')

    const prompts = (await mcp(safeToken, 'prompts/list')).json().result.prompts
    assert.ok(prompts.some((p: { name: string }) => p.name === 'daily_plan'))
    const planPrompt = (
      await mcp(safeToken, 'prompts/get', { name: 'breakdown_tasks', arguments: { text: '准备演讲' } })
    ).json().result
    assert.ok(planPrompt.messages[0].content.text.includes('准备演讲'))
  } finally {
    await app.close()
  }
})
