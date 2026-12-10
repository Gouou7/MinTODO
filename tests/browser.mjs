// Production PWA and official MCP client, using a disposable server and database.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createApp } from '../server/app.ts'
const temp = mkdtempSync(join(tmpdir(), 'mintodo-browser-')),
  port = Number(process.env.TEST_PORT || 18879),
  origin = 'http://127.0.0.1:' + port
const api = await createApp(join(temp, 'db.sqlite'), false),
  clients = []
let browser
try {
  await api.app.listen({ host: '127.0.0.1', port })
  const executablePath = process.env.CHROMIUM_PATH
  browser = await chromium.launch(
    executablePath
      ? { executablePath }
      : {
          channel: existsSync(chromium.executablePath())
            ? 'chromium'
            : 'chrome',
        },
  )
  const context = await browser.newContext({
    viewport: { width: 1280, height: 850 },
    locale: 'zh-CN',
  })
  const p = await context.newPage(),
    errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(origin)
  await p.getByLabel('用户名').fill('Tester')
  await p.getByLabel('密码', { exact: true }).fill('Test-Only-Password')
  await p.getByRole('button', { name: '创建管理员账号' }).click()
  await p.getByRole('button', { name: '我已保存' }).click()
  await expect(
    p.getByRole('heading', { name: '收件箱', exact: true }),
  ).toBeVisible()
  await p.evaluate(() => navigator.serviceWorker.ready)
  const state = await p.evaluate(() =>
    fetch('/api/auth/state').then((r) => r.json()),
  )
  async function call(path, method = 'GET', body) {
    return p.evaluate(
      async ({ path, method, body, uid }) => {
        const r = await fetch('/api' + path, {
          method,
          headers: {
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
            'x-mintodo-account': uid,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
        return { status: r.status, data: await r.json() }
      },
      { path, method, body, uid: state.user.id },
    )
  }
  async function connect(scope) {
    const r = await call('/account/tokens', 'POST', {
      name: scope,
      scope,
      until: null,
    })
    assert.equal(r.status, 200)
    const c = new Client({ name: 'MinTODO acceptance', version: '1.0.0' })
    await c.connect(
      new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + r.data.token } },
      }),
    )
    clients.push(c)
    return c
  }
  const ro = await connect('read'),
    rw = await connect('write')
  const invoke = async (c, name, args = {}) => {
    const result = await c.callTool({ name, arguments: args })
    assert.ok(!result.isError, JSON.stringify(result.content))
    return JSON.parse(result.content[0].text)
  }
  assert.ok(!(await ro.listTools()).tools.some((t) => t.name === 'change_item'))
  const denied = await ro
    .callTool({ name: 'change_item', arguments: {} })
    .catch(() => ({ isError: true }))
  assert.ok(denied.isError)
  const lists = await invoke(ro, 'lists'),
    listId = lists[0].id
  async function change(action, id, values = {}, extra = {}) {
    return invoke(rw, 'change_item', {
      operationId: crypto.randomUUID(),
      id,
      action,
      values,
      ...extra,
    })
  }
  const root = crypto.randomUUID(),
    a = crypto.randomUUID(),
    b = crypto.randomUUID()
  await change('create', root, { title: '准备旅行', listId })
  await change('create', a, { title: '订车票', parentId: root })
  await change('create', b, { title: '收拾行李', parentId: root })
  await change('toggle', a, {}, { completed: true })
  assert.equal(
    (await invoke(ro, 'get_subtree', { id: root }))[0].progress.percent,
    50,
  )
  await expect(p.getByText('50%', { exact: true })).toBeVisible({
    timeout: 15000,
  })
  await p.getByRole('button', { name: '准备旅行，1/2，完成' }).click()
  await p.getByRole('button', { name: '撤销上次勾选' }).click()
  await expect(p.getByText('50%', { exact: true })).toBeVisible()
  await expect(p.getByText('已同步', { exact: true })).toBeVisible()
  assert.equal(
    (await invoke(ro, 'get_subtree', { id: root }))[0].progress.done,
    1,
  )
  // A second online client edits the same field while the installed PWA is offline.
  await context.setOffline(true)
  await p.reload()
  await expect(
    p.getByRole('heading', { name: '收件箱', exact: true }),
  ).toBeVisible()
  await p.getByRole('button', { name: '准备旅行', exact: true }).click()
  await p.getByLabel('标题', { exact: true }).fill('本机旅行计划')
  await p.getByRole('button', { name: '保存事项' }).click()
  await p.getByRole('textbox', { name: '快速添加事项' }).fill('离线新增')
  await p.getByRole('textbox', { name: '快速添加事项' }).press('Enter')
  await expect(
    p.getByRole('button', { name: '离线新增', exact: true }),
  ).toBeVisible()
  await change('edit', root, { title: '远程旅行计划' })
  await context.setOffline(false)
  await expect(p.getByText('同步冲突', { exact: true })).toBeVisible({
    timeout: 15000,
  })
  await p.getByRole('button', { name: '保留本机修改' }).click()
  await expect(p.getByText('已同步', { exact: true })).toBeVisible({
    timeout: 15000,
  })
  assert.equal(
    (await invoke(ro, 'get_subtree', { id: root }))[0].title,
    '本机旅行计划',
  )
  assert.equal(
    (await invoke(ro, 'search_tasks', { text: '离线新增' })).total,
    1,
  )
  // Persistence across a second browser session, including the current half-complete group.
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: 'dark',
  })
  const phone = await mobile.newPage()
  const mobileOrigin = 'http://localhost:' + port
  await phone.goto(mobileOrigin)
  await phone.getByLabel('用户名').fill('Tester')
  await phone.getByLabel('密码', { exact: true }).fill('Test-Only-Password')
  await phone.getByRole('button', { name: '登录工作区' }).click()
  await expect(phone.getByText('50%', { exact: true })).toBeVisible()
  await phone.getByRole('button', { name: '打开导航' }).click()
  await phone.getByRole('button', { name: '新建列表' }).click()
  await phone.getByLabel('列表名称').fill('周末')
  await phone.getByRole('button', { name: '保存列表' }).click()
  await expect(
    phone.getByRole('heading', { name: '周末', exact: true }),
  ).toBeVisible()
  assert.ok(
    await phone.evaluate(() => document.body.scrollWidth <= window.innerWidth),
  )
  if (process.env.PREVIEW_DIR) {
    await p.screenshot({ path: join(process.env.PREVIEW_DIR, 'desktop.png') })
    await phone.screenshot({
      path: join(process.env.PREVIEW_DIR, 'mobile.png'),
    })
  }
  await phone.getByRole('button', { name: '添加分区' }).click()
  await phone.getByLabel('分区名称').fill('出发前')
  await phone.getByRole('button', { name: '保存分区' }).click()
  await phone.getByRole('button', { name: '在出发前中添加事项' }).click()
  await phone.getByLabel('标题', { exact: true }).fill('查看车次')
  await phone.getByLabel('截止日期').fill('2030-04-09')
  await phone.getByLabel('时间', { exact: true }).fill('08:45')
  await phone.getByLabel('提醒时间').fill('2030-04-09T08:15')
  await phone.getByLabel('地点', { exact: true }).fill('成都')
  await phone.getByLabel('标签', { exact: true }).fill('出行，周末')
  await phone.getByRole('button', { name: '保存事项' }).click()
  await expect
    .poll(async () => (await invoke(ro, 'search_tasks', { tag: '出行' })).total)
    .toBe(1)
  const trip = (await invoke(ro, 'search_tasks', { tag: '出行' })).tasks[0]
  assert.equal(trip.location, '成都')
  assert.equal(trip.due, '2030-04-09')
  assert.ok(trip.remindAt)
  await phone.goto(mobileOrigin + '/?account=' + state.user.id + '&task=' + trip.id)
  await expect(phone.getByLabel('标题', { exact: true })).toHaveValue(
    '查看车次',
  )
  const tokens = (await call('/account/tokens')).data
  assert.equal(
    (
      await call(
        '/account/tokens/' + tokens.find((t) => t.scope === 'read').id,
        'DELETE',
      )
    ).status,
    200,
  )
  await assert.rejects(ro.listTools())
  assert.deepEqual(errors, [])
  console.log(
    'PASS: account bootstrap, real read/write MCP, group undo, offline reload and conflict resolution, mobile lists and sections, scheduled reminders, notification deep links, token revocation',
  )
} finally {
  for (const client of clients.reverse()) await client.close().catch(() => {})
  await browser?.close()
  await api.app.close()
  rmSync(temp, { recursive: true, force: true })
}
