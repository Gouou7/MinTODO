import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { unzipSync, zipSync } from 'fflate'
import { createApp } from '../server/app.ts'
import { head, mutate, purgeTrash, workspace } from '../server/store.ts'
import { prepare, SYNC_PROTOCOL, type Input } from '../shared/model.ts'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl0v4sAAAAASUVORK5CYII=', 'base64')

test('attachments survive task restore and ZIP migration, with account isolation and read-only MCP access', async (t) => {
  const beforeRegistration = process.env.ALLOW_REGISTRATION
  process.env.ALLOW_REGISTRATION = 'true'
  const { app, db } = await createApp(':memory:', false)
  t.after(async () => {
    if (beforeRegistration === undefined) delete process.env.ALLOW_REGISTRATION
    else process.env.ALLOW_REGISTRATION = beforeRegistration
    await app.close()
  })
  const origin = 'http://localhost:8788', host = 'localhost:8788'
  async function register(username: string) {
    const res = await app.inject({
      method: 'POST', url: '/api/auth/register', headers: { origin, host },
      payload: { username, secret: 'a'.repeat(64) },
    })
    assert.equal(res.statusCode, 200, res.body)
    const uid = res.json().user.id as string
    const headers = {
      host, origin, cookie: res.cookies.map(c => c.name + '=' + c.value).join('; '),
      'x-mintodo-account': uid, 'x-mintodo-protocol': String(SYNC_PROTOCOL),
    }
    return { uid, headers }
  }
  const a = await register('ImageSource')
  const b = await register('ImageTarget')
  const apply = (uid: string, command: Input) => {
    const { mutation } = prepare(workspace(db, uid), command, head(db, uid))
    mutate(db, uid, mutation)
    return mutation.opId
  }
  const task = randomUUID(), id = randomUUID()
  const list = Object.values(workspace(db, a.uid)).find(entity => entity.kind === 'list')!
  apply(a.uid, { action: 'create', id: task, values: { title: '任务截图', listId: list.id } })
  const url = '/api/tasks/' + task + '/attachments'
  const upload = (payload: Buffer) => app.inject({
    method: 'PUT', url: url + '/' + id, headers: { ...a.headers, 'content-type': 'image/png' }, payload,
  })
  const first = await upload(png)
  assert.equal(first.statusCode, 200, first.body)
  assert.deepEqual((await upload(png)).json(), first.json())
  assert.equal((await upload(Buffer.from('wrong format'))).statusCode, 400)
  const foreign = await app.inject({ url: url + '/' + id, headers: b.headers })
  assert.equal(foreign.statusCode, 404)
  assert.equal((await app.inject({ url: url + '/' + id, headers: { ...b.headers, 'x-mintodo-account': a.uid } })).statusCode, 401)
  apply(a.uid, { action: 'edit', id: task, values: { notes: '从旧客户端更新文字' } })
  assert.deepEqual((await app.inject({ url, headers: a.headers })).json(), [first.json()])

  const token = (await app.inject({
    method: 'POST', url: '/api/account/tokens', headers: a.headers,
    payload: { name: 'readonly image', scope: 'read', until: null },
  })).json().token
  async function mcp(name: string, args: object) {
    const response = await app.inject({
      method: 'POST', url: '/mcp',
      headers: { origin, host, authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    })
    assert.equal(response.statusCode, 200)
    return response.json().result
  }
  const result = await mcp('search_tasks', { view: 'open', detail: 'compact', limit: 1 })
  assert.equal(result.structuredContent.tasks[0].imageCount, 1)
  assert.ok(!JSON.stringify(result).includes(png.toString('base64')))
  assert.deepEqual((await mcp('read_task_image', { taskId: task })).content, [
    { type: 'image', mimeType: 'image/png', data: png.toString('base64') },
  ])
  assert.equal((await mcp('read_task_image', { taskId: task, index: 2 })).isError, true)

  const deletion = apply(a.uid, { action: 'remove', id: task })
  assert.deepEqual((await app.inject({ url, headers: a.headers })).json(), [])
  const restore = await app.inject({ method: 'POST', url: '/api/account/trash/' + deletion + '/restore', headers: a.headers })
  assert.equal(restore.statusCode, 200, restore.body)
  assert.deepEqual((await app.inject({ url: url + '/' + id, headers: a.headers })).rawPayload, png)

  const exported = await app.inject({ url: '/api/account/export?format=zip', headers: a.headers })
  assert.equal(exported.statusCode, 200, exported.body)
  const importZip = (mode: 'merge' | 'replace', opId: string, payload = exported.rawPayload) => app.inject({
    method: 'POST', url: '/api/account/import-zip?' + new URLSearchParams({ mode, opId }),
    headers: { ...b.headers, 'content-type': 'application/zip' }, payload,
  })
  const mergeOp = randomUUID()
  const merged = await importZip('merge', mergeOp)
  assert.equal(merged.statusCode, 200, merged.body)
  assert.deepEqual((await importZip('merge', mergeOp)).json(), merged.json())
  const target = Object.values(workspace(db, b.uid)).find(e => e.kind === 'task' && e.title === '任务截图')!
  assert.notEqual(target.id, task)
  const targetUrl = '/api/tasks/' + target.id + '/attachments'
  const targetImages = (await app.inject({ url: targetUrl, headers: b.headers })).json()
  assert.equal(targetImages.length, 1)
  assert.deepEqual((await app.inject({ url: targetUrl + '/' + targetImages[0].id, headers: b.headers })).rawPayload, png)

  const corrupted = unzipSync(exported.rawPayload)
  corrupted['images/' + id][20] ^= 1
  const before = head(db, b.uid)
  assert.equal((await importZip('replace', randomUUID(), Buffer.from(zipSync(corrupted, { level: 0 })))).statusCode, 400)
  assert.equal(head(db, b.uid), before)
  const replaced = await importZip('replace', randomUUID())
  assert.equal(replaced.statusCode, 200, replaced.body)
  assert.deepEqual((await app.inject({ url: url + '/' + id, headers: b.headers })).rawPayload, png)
  assert.deepEqual((await app.inject({ url: targetUrl, headers: b.headers })).json(), [])

  const row = (await app.inject({ url, headers: b.headers })).json()[0]
  await app.inject({ method: 'DELETE', url: url + '/' + row.id, headers: b.headers })
  const stale = await app.inject({
    method: 'PUT', url: url + '/' + row.id, headers: { ...b.headers, 'content-type': 'image/png' }, payload: png,
  })
  assert.equal(stale.statusCode, 409)
  purgeTrash(db, a.uid, apply(a.uid, { action: 'remove', id: task }))
  assert.equal(db.prepare('SELECT id FROM attachments WHERE uid=? AND task=?').get(a.uid, task), undefined)
})
