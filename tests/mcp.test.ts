import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { createApp } from '../server/app.ts'
import { computeRelativeOrder, deterministicId } from '../server/mcp/helpers.ts'
import { head, mutate, purgeTrash, receipt, workspace } from '../server/store.ts'
import { commandSchema, prepare, SYNC_PROTOCOL } from '../shared/model.ts'

async function setup() {
  const { app, db } = await createApp(':memory:', false)
  const origin = 'http://localhost:8788'
  const host = 'localhost:8788'
  const account = await app.inject({
    method: 'POST', url: '/api/auth/register', headers: { origin, host },
    payload: { username: 'MCPTest', secret: '3'.repeat(64), remember: true },
  })
  const uid = account.json().user.id
  const authHeaders = {
    origin, host,
    cookie: account.cookies.map((c) => c.name + '=' + c.value).join('; '),
    'x-mintodo-account': uid,
    'x-mintodo-protocol': String(SYNC_PROTOCOL),
  }
  const token = async (scope: 'read' | 'write_safe' | 'write') => {
    const res = await app.inject({
      method: 'POST', url: '/api/account/tokens', headers: authHeaders,
      payload: { name: scope, scope, until: null },
    })
    assert.equal(res.statusCode, 200)
    return res.json().token as string
  }
  const safe = await token('write_safe')
  const rpc = async (method: string, params: unknown, bearer = safe) => {
    const res = await app.inject({
      method: 'POST', url: '/mcp',
      headers: { origin, host, authorization: 'Bearer ' + bearer, accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 1, method, params },
    })
    assert.equal(res.statusCode, 200)
    return res.json().result
  }
  const call = (name: string, args: unknown = {}, bearer?: string) =>
    rpc('tools/call', { name, arguments: args }, bearer)
  const run = async (name: string, args?: unknown, bearer?: string) => {
    const res = await call(name, args, bearer)
    assert.equal(res.isError, undefined, res.content[0].text)
    const data = JSON.parse(res.content[0].text)
    if (!Array.isArray(data)) assert.deepEqual(data, res.structuredContent)
    return data
  }
  const inbox = Object.values(workspace(db, uid)).find((entity) => entity.kind === 'list')!.id
  return { app, db, uid, inbox, token, rpc, call, run }
}

test('MCP creates completed tasks, defers recurring subtrees and accepts offset reminders', async () => {
  const { app, db, uid, inbox, call, run, token } = await setup()
  try {
    const done = await run('change_item', {
      action: 'create', completed: true,
      values: { title: '完成', listId: inbox, zone: 'Asia/Shanghai', remindAt: '2030-05-21T13:30:00+08:00' },
    })
    assert.equal(done.task.done, true)
    assert.ok(done.task.completedAt)
    assert.equal(done.task.remindAt, '2030-05-21T05:30:00.000Z')
    assert.equal(done.task.remindAtLocal, '2030-05-21T13:30:00.000+08:00[Asia/Shanghai]')
    assert.equal(db.prepare('SELECT due FROM alarms WHERE uid=? AND task=?').get(uid, done.id), undefined)
    await run('change_item', { action: 'toggle', id: done.id, completed: false })
    const switchReminder = await run('change_item', { action: 'edit', id: done.id, values: { remindAt: '2030-05-21T05:30:00Z' } })
    assert.equal(switchReminder.task.remindAt, done.task.remindAt)
    const noZone = await call('batch_items', { commands: [
      { action: 'edit', id: done.id, values: { remindAt: '2030-05-21T13:30:00' } },
    ] })
    assert.equal(noZone.isError, true)
    assert.match(noZone.content[0].text, /commands.*0.*values.remindAt/)
    assert.match(noZone.content[0].text, /\+08:00/)

    const recurring = await run('batch_items', {
      resultDetail: 'full', commands: [
        { action: 'create', ref: 'root', completed: true, values: { title: '循环', listId: inbox, due: '2030-05-18', repeat: 'weekday' } },
        { action: 'create', ref: 'a', completed: true, values: { title: '第一项', parentRef: 'root' } },
        { action: 'create', completed: true, values: { title: '第二项', parentRef: 'root' } },
      ],
    })
    const root = recurring.results[0]
    assert.equal(root.done, true)
    assert.ok(root.item.completedAt)
    assert.equal(recurring.warnings[0].code, 'WEEKDAY_START_ON_WEEKEND')
    assert.equal(recurring.nextOccurrences[root.id], root.nextOccurrenceId)
    const next = await run('get_subtree', { id: root.nextOccurrenceId })
    assert.equal(next.tasks[0].due, '2030-05-20')
    assert.deepEqual(next.tasks.map((t: { done: boolean }) => t.done), [false, false, false])
    await run('undo_operation', { targetOpId: recurring.operationId }, await token('write'))
    assert.equal(workspace(db, uid)[root.id], undefined)
    assert.equal(workspace(db, uid)[root.nextOccurrenceId], undefined)
  } finally { await app.close() }
})

test('MCP batch references, relative positioning, exact replay and atomic validation', async () => {
  const { app, db, uid, inbox, call, run, rpc, token } = await setup()
  try {
    const operationId = randomUUID()
    const args = {
      operationId, baseCursor: head(db, uid), resultDetail: 'summary',
      commands: [
        { action: 'create', ref: 'list', kind: 'list', values: { title: '科研' } },
        { action: 'create', ref: 'section', kind: 'section', values: { title: '本周', listRef: 'list' } },
        { action: 'create', ref: 'p', values: { title: '父级', listRef: 'list', sectionRef: 'section', tags: ['保留', '旧'] } },
        { action: 'create', ref: 'child', completed: true, values: { title: '子级', parentRef: 'p' } },
        { action: 'create', beforeRef: 'child', values: { title: '子级之前', parentRef: 'p' } },
        { action: 'edit', idRef: 'p', values: { addTags: ['新'], removeTags: ['旧'] } },
        { action: 'edit', idRef: 'p', values: { title: '最终标题', addTags: ['新', '额外'] } },
      ],
    }
    const first = await run('batch_items', args)
    assert.equal(first.count, 7)
    assert.equal(first.refs.child, deterministicId(operationId, 'batch:3'))
    assert.equal(first.results[2].title, '最终标题')
    assert.equal(first.results[2].done, false)
    const state = workspace(db, uid)
    const parent = state[first.refs.p]
    assert.ok(parent.kind === 'task')
    assert.deepEqual(parent.tags, ['保留', '新', '额外'])
    assert.ok(state[first.ids[4]].order < state[first.refs.child].order)

    await run('change_item', { action: 'edit', id: parent.id, values: { title: '后来修改' } })
    const cursor = head(db, uid)
    assert.deepEqual(await run('batch_items', { ...args, commands: args.commands.map(({ action, ...rest }) => ({ ...rest, action })) }), first)
    const conflict = await call('batch_items', { ...args, commands: args.commands.slice(0, 3) })
    assert.equal(conflict.structuredContent.code, 'CONFLICT')
    assert.equal(head(db, uid), cursor)

    for (const [invalid, code, field] of [
      [{ action: 'toggle', id: parent.id }, 'MISSING_COMPLETED', 'completed'],
      [{ action: 'create', values: { title: '不应保存', parentRef: 'missing' } }, 'UNKNOWN_REF', 'values.parentRef'],
      [{ action: 'create', values: { title: '不应保存', parentRef: 'first', parentId: null } }, 'CONFLICTING_FIELDS', 'values.parentRef'],
      [{ action: 'edit', id: parent.id, values: { addTags: [' x '], removeTags: ['x'] } }, 'CONFLICTING_FIELDS', 'values.addTags/removeTags'],
    ] as const) {
      const error = await call('batch_items', { commands: [
        { action: 'create', ref: 'first', values: { title: '原子性', listId: inbox } },
        invalid,
      ] })
      assert.equal(error.isError, true)
      assert.equal(error.structuredContent.code, code)
      assert.equal(error.structuredContent.field, field)
      assert.equal(error.structuredContent.commandIndex, 1)
      assert.equal(head(db, uid), cursor)
    }
    const stale = await call('change_item', { action: 'edit', id: parent.id, baseCursor: first.cursor })
    assert.equal(stale.structuredContent.field, 'baseCursor')

    // A pre-upgrade revision only holds the resolved command signature.
    const legacyId = randomUUID()
    const id = deterministicId(legacyId, 'batch:0')
    const legacyState = workspace(db, uid)
    const legacyRequest = { action: 'create' as const, beforeId: first.refs.child, values: { title: '旧版写入', parentId: parent.id, zone: 'UTC' } }
    const order = computeRelativeOrder(legacyState, 'task', id, legacyRequest.values, legacyRequest.beforeId, undefined, true)
    const legacyCommand = commandSchema.parse({ action: 'batch', id, commands: [
      { action: 'create', id, values: { ...legacyRequest.values, order } },
    ] })
    const saved = mutate(db, uid, { ...prepare(legacyState, legacyCommand, cursor).mutation, opId: legacyId })
    const legacyReplay = await run('batch_items', { operationId: legacyId, commands: [legacyRequest] })
    assert.equal(legacyReplay.cursor, saved.cursor)

    const readOnly = await token('read')
    const writer = await token('write')
    assert.ok(!(await rpc('tools/list', {}, readOnly)).tools.some((tool: { name: string }) => tool.name === 'batch_items'))
    assert.equal((await call('batch_items', { commands: [{ action: 'remove', id }] })).isError, true)
    const deletion = { operationId: randomUUID(), commands: [{ action: 'remove', id }], resultDetail: 'summary' }
    const removed = await run('batch_items', deletion, writer)
    assert.equal(removed.results[0].deleted, true)
    assert.equal(removed.results[0].title, '旧版写入')
    purgeTrash(db, uid, removed.operationId)
    assert.doesNotMatch(String(receipt(db, uid, removed.operationId)?.request), /旧版写入/)
    assert.equal((await call('batch_items', deletion, writer)).isError, true)
  } finally { await app.close() }
})

test('MCP reads compact open pages, grouped lists and consistently filtered agenda', async () => {
  const { app, inbox, run } = await setup()
  try {
    const batch = await run('batch_items', { commands: [
      { action: 'create', kind: 'section', ref: 'section', values: { title: '待规划', listId: inbox } },
      { action: 'create', ref: 'parent', values: { title: '部分完成', listId: inbox, sectionRef: 'section' } },
      { action: 'create', completed: true, ref: 'done', values: { title: '已完成', parentRef: 'parent' } },
      { action: 'create', ref: 'open', values: { title: '无日期', notes: '详细备注', parentRef: 'parent' } },
      { action: 'create', ref: 'dated', values: { title: '逾期', listId: inbox, sectionRef: 'section', due: '2000-01-01', tags: ['测试'] } },
    ] })
    const { parent, open, dated, section } = batch.refs
    const query = { view: 'open', detail: 'compact', limit: 2, sectionId: section }
    const first = await run('search_tasks', query)
    assert.equal(first.total, 3)
    assert.equal(first.offset, 0)
    assert.equal(first.limit, 2)
    assert.equal(first.hasMore, true)
    assert.equal(first.tasks[0].id, parent)
    assert.equal(first.tasks[0].percent, 50)
    assert.equal(first.tasks[1].id, open)
    assert.equal(first.tasks[1].due, null)
    assert.equal('notes' in first.tasks[1], false)
    assert.equal('parentId' in first.tasks[1], false)
    const last = await run('search_tasks', { ...query, offset: first.nextOffset })
    assert.deepEqual(last.tasks.map((t: { id: string }) => t.id), [dated])
    assert.equal(last.hasMore, false)
    assert.equal(last.nextOffset, null)
    const full = await run('get_subtree', { id: open })
    assert.equal(full.tasks[0].notes, '详细备注')
    const compact = await run('get_subtree', { id: parent, detail: 'compact' })
    assert.deepEqual(compact.tasks.find((task: { id: string }) => task.id === open).path, ['部分完成'])
    const flat = await run('lists')
    const grouped = await run('lists', { format: 'grouped' })
    assert.ok(Array.isArray(flat))
    assert.equal(grouped.lists[0].totalTaskCount, 4)
    assert.equal(grouped.lists[0].sections.find((item: { id: string }) => item.id === section).totalTaskCount, 4)
    const agenda = await run('agenda', { listId: inbox, sectionId: section, tag: '测试', detail: 'compact' })
    assert.equal(agenda.overdue[0].id, dated)
    assert.equal(agenda.lists[0].totalTaskCount, 1)
    const filtered = await run('agenda', { sectionId: section, excludeTags: ['测试'] })
    assert.equal(filtered.overdue.length, 0)
    assert.equal(filtered.lists[0].totalTaskCount, 3)
    assert.equal(filtered.lists[0].openTaskCount, 2)
    for (const args of [{ excludeListIds: [inbox] }, { excludeSectionIds: [section] }, { excludeTags: ['测试'], tag: '测试' }]) {
      const read = await run('search_tasks', args)
      assert.equal(read.total, 0)
    }

    const args = { commands: Array.from({ length: 500 }, () => ({ action: 'edit', id: open, values: { priority: 'low' } })) }
    assert.equal((await run('batch_items', args)).count, 500)
    assert.equal((await run('get_subtree', { id: open })).tasks[0].priority, 'low')
  } finally { await app.close() }
})

test('MCP connection diagnostic checks the live HTTP transport without printing credentials or tasks', async () => {
  const { app, inbox, run, token } = await setup()
  try {
    const title = '只有事项正文含此标记'
    await run('change_item', { action: 'create', values: { title, listId: inbox } })
    const readOnly = await token('read')
    const address = await app.listen({ host: '127.0.0.1', port: 0 })
    const check = (value: string) => new Promise<{ code: number | string | null; output: string }>((resolve) => {
      execFile(process.execPath, ['scripts/mcp-check.mjs'], {
        env: { ...process.env, MINTODO_MCP_URL: address + '/mcp', MINTODO_TOKEN: value },
        timeout: 20000,
      }, (err, stdout, stderr) => resolve({ code: err?.code ?? 0, output: stdout + stderr }))
    })
    const success = await check(readOnly)
    assert.equal(success.code, 0, success.output)
    assert.match(success.output, /MCP 初始化成功/)
    assert.match(success.output, /权限为只读/)
    assert.match(success.output, /只读调用成功/)
    assert.ok(!success.output.includes(title) && !success.output.includes(readOnly))
    const invalidToken = readOnly + 'invalid'
    const failure = await check(invalidToken)
    assert.equal(failure.code, 1)
    assert.match(failure.output, /令牌认证失败/)
    assert.ok(!failure.output.includes(invalidToken))
  } finally { await app.close() }
})
