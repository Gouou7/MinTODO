// Production PWA and official MCP client, using a disposable server and database.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { Secret, TOTP } from 'otpauth'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createApp } from '../server/app.ts'
import { SYNC_PROTOCOL } from '../shared/model.ts'

function verticalScrollRange(viewport) {
  return viewport.evaluate(element => element.scrollHeight - element.clientHeight)
}

// Keyboard changes the visual viewport while the mobile layout viewport stays full-size.
async function setVisualViewport(page, height, offsetTop = 0, event = 'resize') {
  await page.evaluate(({ height, offsetTop, event }) => {
    const viewport = window.visualViewport
    if (height === null) {
      delete viewport.height
      delete viewport.offsetTop
    } else {
      Object.defineProperties(viewport, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: offsetTop },
      })
    }
    viewport.dispatchEvent(new Event(event))
  }, { height, offsetTop, event })
}

async function expectMatchingLoginButtons(page) {
  const password = page.getByRole('button', { name: '登录', exact: true })
  const passkey = page.getByRole('button', { name: '通行密钥登录', exact: true })
  await expect(password).toBeVisible()
  await expect(passkey).toBeVisible()
  const passwordBox = await password.boundingBox()
  const passkeyBox = await passkey.boundingBox()
  assert.equal(passwordBox.height, passkeyBox.height)
  assert.ok(passwordBox.height < 44)
}

async function expectEqualDialogButtonHeights(dialog) {
  const heights = await dialog.getByRole('button').evaluateAll(buttons =>
    buttons.map(button => button.offsetHeight),
  )
  assert.ok(heights.length > 1 && heights.every(height => height > 0))
  assert.equal(new Set(heights).size, 1)
}

const temp = mkdtempSync(join(tmpdir(), 'mintodo-browser-')),
  port = Number(process.env.TEST_PORT || 18879),
  origin = 'http://localhost:' + port
process.env.TOTP_ENCRYPTION_KEY = '9'.repeat(64)
process.env.ALLOW_REGISTRATION = 'false'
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
    reducedMotion: 'reduce',
  })
  const p = await context.newPage(),
    errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(origin)
  await p.getByLabel('用户名').fill('Tester')
  await p.getByLabel('密码', { exact: true }).fill('Test-Only-Password')
  await p.getByRole('button', { name: '创建管理员账号' }).click()
  await p.getByRole('button', { name: '跳过', exact: true }).click()
  await p.getByRole('button', { name: '跳过', exact: true }).click()
  await expect(
    p.getByRole('heading', { name: '收件箱', exact: true }),
  ).toBeVisible()
  assert.equal(await verticalScrollRange(p.locator('.canvas-surface')), 0)
  assert.equal(await verticalScrollRange(p.locator('.nav-scroll')), 0)
  await p.waitForFunction(() => navigator.serviceWorker.controller !== null)
  const state = await p.evaluate(() =>
    fetch('/api/auth/state').then((r) => r.json()),
  )
  async function call(path, method = 'GET', body) {
    return p.evaluate(
      async ({ path, method, body, uid, protocol }) => {
        const r = await fetch('/api' + path, {
          method,
          headers: {
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
            'x-mintodo-account': uid,
            'x-mintodo-protocol': String(protocol),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
        return { status: r.status, data: await r.json() }
      },
      { path, method, body, uid: state.user.id, protocol: SYNC_PROTOCOL },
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
    (await invoke(ro, 'get_subtree', { id: root })).tasks[0].progress.percent,
    50,
  )
  await expect(p.getByText('1/2', { exact: true })).toBeVisible({
    timeout: 15000,
  })
  await p.getByRole('button', { name: '准备旅行，1/2，完成' }).click()
  await p.getByRole('button', { name: '撤销上次勾选' }).click()
  await expect(p.getByText('1/2', { exact: true })).toBeVisible()
  const synced = p.getByRole('button', { name: '已同步', exact: true })
  await expect(synced).toBeVisible()
  assert.equal(
    (await invoke(ro, 'get_subtree', { id: root })).tasks[0].progress.done,
    1,
  )
  // A second online client edits the same field while the installed PWA is offline.
  await context.setOffline(true)
  await p.reload()
  await expect(p.getByRole('heading', { name: '收件箱', exact: true })).toBeVisible()
  await p.getByRole('button', { name: '准备旅行', exact: true }).click()
  await p.getByLabel('标题', { exact: true }).fill('本机旅行计划')
  await p.getByRole('button', { name: '关闭详情', exact: true }).click()
  await p.getByRole('button', { name: '添加事项', exact: true }).click()
  await p.getByRole('textbox', { name: '行内新建事项' }).fill('离线新增')
  await p.getByRole('textbox', { name: '行内新建事项' }).press('Enter')
  await expect(
    p.getByRole('button', { name: '离线新增', exact: true }),
  ).toBeVisible()
  // Attach a long screenshot to the offline task and reopen before uploading.
  const screenshot = await p.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1024
    canvas.height = 4400
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.font = '16px sans-serif'
    for (let y = 24; y < 4400; y += 24) {
      ctx.fillStyle = '#16293d'
      ctx.fillText(`MinTODO attachment test · record ${String(y).padStart(4, '0')}`, 24, y)
    }
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await p.getByRole('button', { name: '离线新增', exact: true }).click()
  await p.locator('.task-attachments input[type=file]').setInputFiles({
    name: 'long-screenshot.png', mimeType: 'image/png', buffer: Buffer.from(screenshot, 'base64'),
  })
  await expect(p.getByText('待上传', { exact: true })).toBeVisible()
  await p.reload()
  await expect(p.getByRole('heading', { name: '收件箱', exact: true })).toBeVisible()
  if (!await p.getByRole('button', { name: '打开图片 1' }).isVisible())
    await p.getByRole('button', { name: '离线新增', exact: true }).click()
  await expect(p.getByRole('button', { name: '打开图片 1' })).toBeVisible()
  await expect(p.getByText('待上传', { exact: true })).toBeVisible()
  await p.getByRole('button', { name: '关闭详情', exact: true }).click()
  await change('edit', root, { title: '远程旅行计划' })
  await context.setOffline(false)
  await expect(p.getByRole('alert').getByText('同步冲突', { exact: true })).toBeVisible({
    timeout: 15000,
  })
  await p.getByRole('button', { name: '保留本机修改' }).click()
  await expect(synced).toBeVisible({
    timeout: 15000,
  })
  assert.equal(
    (await invoke(ro, 'get_subtree', { id: root })).tasks[0].title,
    '本机旅行计划',
  )
  assert.equal(
    (await invoke(ro, 'search_tasks', { text: '离线新增' })).total,
    1,
  )
  const offlineTask = (await invoke(ro, 'search_tasks', { text: '离线新增' })).tasks[0]
  assert.equal(offlineTask.imageCount, 1)
  await p.getByRole('button', { name: '离线新增', exact: true }).click()
  await p.getByRole('button', { name: '打开图片 1' }).click()
  const preview = p.getByRole('dialog', { name: '图片附件' })
  await expect(preview).toBeVisible()
  await expect.poll(() => preview.locator('img').evaluate(image => image.naturalWidth)).toBe(1024)
  assert.equal(await preview.locator('img').evaluate(image => image.naturalHeight), 4400)
  await preview.getByRole('button', { name: '实际大小' }).click()
  assert.ok(await verticalScrollRange(preview.locator('.task-image-viewport')) > 1000)
  await preview.getByRole('button', { name: '关闭', exact: true }).click()
  await p.getByRole('button', { name: '关闭详情', exact: true }).click()
  await p.getByRole('button', { name: '打开设置' }).click()
  const exportWait = p.waitForEvent('download')
  await p.getByRole('button', { name: '导出 ZIP', exact: true }).click()
  const zipBackup = await exportWait
  assert.match(zipBackup.suggestedFilename(), /^mintodo-.*\.zip$/)
  const zipPath = join(temp, 'mintodo-browser-test.zip')
  await zipBackup.saveAs(zipPath)
  await zipBackup.delete()
  await p.locator('input[accept=".zip,.json,application/zip,application/json"]').setInputFiles(zipPath)
  const importPreview = p.getByRole('dialog', { name: '导入备份', exact: true })
  await expect(importPreview).toBeVisible()
  await expect(importPreview).toContainText('mintodo-browser-test.zip')
  await importPreview.getByRole('button', { name: '取消', exact: true }).click()
  await p.getByRole('button', { name: '关闭', exact: true }).click()
  // Persistence across a second browser session, including the current half-complete group.
  const mobile = await browser.newContext({
    viewport: { width: 375, height: 812 },
    locale: 'zh-CN',
    isMobile: true,
    hasTouch: true,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  const phone = await mobile.newPage()
  phone.on('pageerror', (e) => errors.push(e.message))
  const mobileOrigin = 'http://localhost:' + port
  await phone.goto(mobileOrigin)
  await phone.getByLabel('用户名').fill('Tester')
  const phonePassword = phone.getByLabel('密码', { exact: true })
  await phonePassword.fill('Test-Only-Password')
  await setVisualViewport(phone, 300)
  await expect(phone.locator('.auth-shell')).toHaveCSS('height', '300px')
  await expect(phonePassword).toBeInViewport({ ratio: 1 })
  await setVisualViewport(phone, null)
  await expect(phone.locator('.auth-shell')).toHaveCSS('height', '812px')
  await phone.getByRole('button', { name: '登录', exact: true }).click()
  const phoneHome = phone.getByRole('navigation', { name: '工作区导航' })
  const phoneInbox = phoneHome.getByRole('button', { name: '收件箱', exact: true })
  const phoneDraft = phone.getByRole('textbox', { name: '行内新建事项' })
  const phoneBack = phone.getByRole('button', { name: '返回主屏' })
  const detailBack = phone.getByRole('button', { name: '返回上一级' })
  await expect(phoneHome).toBeVisible()
  assert.equal(await verticalScrollRange(phone.locator('.nav-scroll')), 1)
  await expect(phone.getByRole('heading', { name: '收件箱' })).toBeHidden()
  await phoneHome.getByRole('button', { name: '打开设置' }).tap()
  const settingsBack = phone.getByRole('button', { name: '返回', exact: true })
  await expect(settingsBack.locator('.lucide-arrow-left')).toBeVisible()
  const settingsContent = phone.locator('.settings-content')
  const longSettingsRange = await verticalScrollRange(settingsContent)
  assert.ok(longSettingsRange > 1)
  const disableSettingsBounce = await phone.addStyleTag({ content: '.scroll-viewport.settings-content::after { content: none; }' })
  assert.equal(await verticalScrollRange(settingsContent), longSettingsRange)
  await disableSettingsBounce.evaluate(style => style.remove())
  const signOut = phone.getByRole('button', { name: '退出此设备', exact: true })
  await expect(signOut).toBeInViewport({ ratio: 1 })
  const signOutPosition = await signOut.boundingBox()
  const settingsTitle = await phone.locator('.settings-title').boundingBox()
  assert.ok(signOutPosition.x >= settingsTitle.x + settingsTitle.width &&
    signOutPosition.y >= settingsTitle.y &&
    signOutPosition.y + signOutPosition.height <= settingsTitle.y + settingsTitle.height)
  const settingsNav = phone.getByRole('navigation', { name: '设置导航' })
  assert.ok(await settingsNav.evaluate(el => {
    el.scrollLeft = el.scrollWidth
    return el.scrollLeft > 0
  }))
  await settingsNav.getByRole('button', { name: '关于', exact: true }).tap()
  await expect(phone.getByRole('heading', { name: '关于', exact: true })).toBeVisible()
  assert.equal(await verticalScrollRange(settingsContent), 1)
  assert.equal(await verticalScrollRange(settingsNav), 0)
  assert.deepEqual(await signOut.boundingBox(), signOutPosition)
  await settingsNav.getByRole('button', { name: '管理员设置', exact: true }).tap()
  const phoneAddUser = phone.getByRole('button', { name: '新增用户', exact: true })
  await phoneAddUser.tap()
  const phoneInvite = phone.getByRole('dialog', { name: '新增用户', exact: true })
  await expect(phoneInvite.getByLabel('用户名', { exact: true })).toBeVisible()
  await expectEqualDialogButtonHeights(phoneInvite)
  await phoneInvite.getByLabel('用户名', { exact: true }).focus()
  await setVisualViewport(phone, 330, 40)
  await expect(phone.locator('.settings-column')).toHaveCSS('height', '330px')
  await expect.poll(async () => {
    const box = await phoneInvite.boundingBox()
    return Math.round(box.y + box.height)
  }).toBe(370)
  await expect(phoneInvite.getByLabel('用户名', { exact: true })).toBeInViewport({ ratio: 1 })
  await setVisualViewport(phone, null)
  await phoneInvite.getByRole('button', { name: '取消', exact: true }).tap()
  await expect(phoneInvite).toBeHidden()
  await expect(phoneAddUser).toBeFocused()
  await signOut.tap()
  const confirmSignOut = phone.getByRole('alertdialog', { name: '退出此设备？' })
  await confirmSignOut.getByRole('button', { name: '取消', exact: true }).tap()
  await expect(confirmSignOut).toBeHidden()
  await settingsBack.tap()
  await expect(phoneHome).toBeVisible()
  await phoneHome.getByRole('button', { name: '快速添加事项' }).tap()
  await expect(phoneDraft).toBeFocused()
  await setVisualViewport(phone, 280)
  await expect(phone.locator('.main')).toHaveCSS('height', '280px')
  await expect(phoneDraft).toBeInViewport({ ratio: 1 })
  await setVisualViewport(phone, null)
  await expect(phone.locator('.main')).toHaveCSS('height', '812px')
  await expect(phone.getByRole('heading', { name: '收件箱' })).toBeVisible()
  await expect(phoneBack.locator('.lucide-arrow-left')).toBeVisible()
  await phoneDraft.press('Escape')
  await phoneBack.tap()
  await expect(phoneHome.getByRole('button', { name: '快速添加事项' })).toBeFocused()
  await phoneInbox.tap()
  await expect(phone.getByText('1/2', { exact: true })).toBeVisible()
  const phoneCanvas = phone.locator('.canvas-surface')
  assert.equal(await verticalScrollRange(phoneCanvas), 1)
  await phone.setViewportSize({ width: 375, height: 320 })
  await expect.poll(() => verticalScrollRange(phoneCanvas)).toBeGreaterThan(1)
  const longRange = await verticalScrollRange(phoneCanvas)
  const trailingPixel = await phone.addStyleTag({ content: '.scroll-viewport.canvas-surface::after { content: none; }' })
  assert.equal(await verticalScrollRange(phoneCanvas), longRange)
  await trailingPixel.evaluate(style => style.remove())
  await phone.setViewportSize({ width: 375, height: 812 })
  await phone.evaluate(() => history.back())
  await expect(phoneInbox).toBeFocused()
  await phone.evaluate(() => history.forward())
  await expect(phone.getByRole('heading', { name: '收件箱' })).toBeVisible()
  await phone.reload()
  await expect(phoneHome).toBeVisible()
  if (process.env.PREVIEW_DIR) {
    await expect(phoneHome.getByRole('button', { name: '快速添加事项' })).toBeEnabled()
    await phone.screenshot({ path: join(process.env.PREVIEW_DIR, 'mobile-home.png') })
  }
  await phoneHome.getByRole('button', { name: '新建列表' }).click()
  await phone.getByLabel('列表名称').fill('周末')
  await phone.getByRole('button', { name: '保存列表' }).click()
  await expect(
    phone.getByRole('heading', { name: '周末', exact: true }),
  ).toBeVisible()
  assert.equal(await verticalScrollRange(phoneCanvas), 1)
  assert.ok(
    await phone.evaluate(() => document.body.scrollWidth <= window.innerWidth),
  )
  if (process.env.PREVIEW_DIR) {
    await p.screenshot({ path: join(process.env.PREVIEW_DIR, 'desktop.png') })
    await phone.screenshot({
      path: join(process.env.PREVIEW_DIR, 'mobile.png'),
    })
  }
  await phone.getByRole('button', { name: '新建分区' }).click()
  await phone.getByLabel('分区名称').fill('出发前')
  await phone.getByRole('button', { name: '保存分区' }).click()
  await phone.locator('.task-section').filter({ has: phone.getByRole('button', { name: '出发前', exact: true }) })
    .locator('.section-blank-add').tap()
  await phoneDraft.fill('查看车次')
  await phoneDraft.press('Enter')
  await phoneDraft.press('Escape')
  await phone.getByRole('button', { name: '查看车次', exact: true }).tap()
  await phone.getByLabel('截止日期').fill('2030-04-09')
  await phone.getByLabel('时间', { exact: true }).fill('08:45')
  await phone.getByLabel('提醒时间').fill('2030-04-09T08:15')
  await phone.getByText('更多属性', { exact: true }).click()
  await phone.getByLabel('地点', { exact: true }).fill('成都')
  const phoneTags = phone.getByLabel('标签', { exact: true })
  await phoneTags.fill('#出行 #周末')
  await setVisualViewport(phone, 300)
  await expect(phone.locator('.details')).toHaveCSS('height', '300px')
  await expect(phoneTags).toBeInViewport({ ratio: 1 })
  await setVisualViewport(phone, 300, 36, 'scroll')
  await expect(phone.locator('.workspace')).toHaveCSS('top', '36px')
  await expect(phoneTags).toBeFocused()
  await expect(phoneTags).toBeInViewport({ ratio: 1 })
  await setVisualViewport(phone, null)
  await expect(phone.locator('.workspace')).toHaveCSS('top', '0px')
  await phoneTags.blur()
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
  await phone.getByLabel('标题', { exact: true }).fill('')
  await phone.evaluate(() => history.back())
  await expect(phone.getByText('标题不能为空', { exact: true })).toBeVisible()
  await phone.getByRole('button', { name: '取消', exact: true }).click()
  await expect(phone.getByLabel('标题', { exact: true })).toHaveValue('')
  await detailBack.tap()
  await phone.getByRole('button', { name: '放弃修改' }).click()
  await expect(phone.getByRole('heading', { name: '周末' })).toBeVisible()
  await phoneBack.tap()
  await expect(phoneHome).toBeVisible()
  await phoneInbox.tap()
  await phone.getByRole('button', { name: '本机旅行计划', exact: true }).tap()
  const detail = phone.getByRole('complementary', { name: '事项详情' })
  await detail.getByRole('button', { name: '收拾行李', exact: true }).tap()
  await expect(detail.getByLabel('标题', { exact: true })).toHaveValue('收拾行李')
  await phone.setViewportSize({ width: 800, height: 812 })
  await expect(detail.getByLabel('标题', { exact: true })).toHaveValue('收拾行李')
  await phone.setViewportSize({ width: 375, height: 812 })
  await detailBack.tap()
  await expect(detail.getByLabel('标题', { exact: true })).toHaveValue('本机旅行计划')
  await detailBack.tap()
  await expect(phone.getByRole('heading', { name: '收件箱' })).toBeVisible()

  const cdp = await mobile.newCDPSession(phone)
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
  })
  const longPressTask = await phone.getByRole('button', { name: '本机旅行计划', exact: true }).boundingBox()
  const contextMenu = phone.getByRole('menu', { name: '本机旅行计划' })
  await touch('touchStart', longPressTask.x + 20, longPressTask.y + longPressTask.height / 2)
  await expect(contextMenu).toBeVisible()
  await touch('touchEnd')
  await expect(contextMenu).toBeVisible()
  const inboxSection = phone.getByRole('button', { name: '事项', exact: true })
  await phone.evaluate(() => {
    document.addEventListener('click', () => {
      document.body.dataset.menuAtClick = String(!!document.querySelector('[aria-label="本机旅行计划"][role="menu"]'))
    }, { capture: true, once: true })
  })
  await inboxSection.tap()
  await expect(contextMenu).toBeHidden()
  await expect(inboxSection).toHaveAttribute('aria-expanded', 'false')
  await expect(phone.locator('body')).toHaveAttribute('data-menu-at-click', 'false')
  await phoneBack.tap()
  await expect(phoneHome).toBeVisible()
  await phoneInbox.tap()
  await expect(inboxSection).toHaveAttribute('aria-expanded', 'false')
  await phone.reload()
  await phoneInbox.tap()
  await expect(inboxSection).toHaveAttribute('aria-expanded', 'false')
  await inboxSection.tap()
  await expect(inboxSection).toHaveAttribute('aria-expanded', 'true')
  await touch('touchStart', 4, 400)
  await touch('touchMove', 100, 401)
  await touch('touchEnd')
  await expect(phoneHome).toBeVisible()
  await cdp.detach()
  // Motion-enabled smoke test: expand subtree, complete with toast, undo, detail breadcrumbs & autosave.
  const motionContext = await browser.newContext({
    viewport: { width: 1280, height: 850 },
    locale: 'zh-CN',
    reducedMotion: 'no-preference',
  })
  const mp = await motionContext.newPage()
  mp.on('pageerror', (e) => errors.push(e.message))
  await mp.goto(origin)
  await mp.getByLabel('用户名').fill('Tester')
  await mp.getByLabel('密码', { exact: true }).fill('Test-Only-Password')
  await mp.getByRole('button', { name: '登录', exact: true }).click()
  await expect(mp.getByText('1/2', { exact: true })).toBeVisible()
  const sidebar = mp.getByRole('navigation', { name: '工作区导航' })
  const paletteSearch = mp.getByRole('combobox', { name: '搜索命令' })
  await sidebar.getByRole('button', { name: /搜索或命令/ }).click()
  await expect(paletteSearch).toBeFocused()
  await mp.keyboard.type('test')
  await expect(paletteSearch).toHaveValue('test')
  await mp.keyboard.press('Escape')
  await expect(paletteSearch).toBeHidden()
  await mp.keyboard.press('Control+k')
  await expect(paletteSearch).toBeFocused()
  await mp.keyboard.press('Escape')
  await expect(paletteSearch).toBeHidden()
  await expect(mp.getByRole('button', { name: '订车票', exact: true })).toBeVisible()
  await mp.getByRole('button', { name: '折叠 本机旅行计划' }).click()
  await expect(mp.getByRole('button', { name: '订车票', exact: true })).toBeHidden()
  await expect.poll(async () => (await call('/account/preferences')).data.collapsedTaskIds).toContain(root)
  await mp.reload()
  await expect(mp.getByRole('button', { name: '展开 本机旅行计划' })).toBeVisible()
  await mp.getByRole('button', { name: '展开 本机旅行计划' }).click()
  await expect(mp.getByRole('button', { name: '收拾行李', exact: true })).toBeVisible()
  await mp.getByRole('button', { name: '收拾行李', exact: true }).click()
  await expect(mp.getByRole('navigation', { name: '事项层级' })).toContainText('本机旅行计划')
  await mp.getByLabel('备注').fill('带充电器')
  await mp.getByLabel('备注').blur()
  await expect(mp.getByText('已保存', { exact: true })).toBeVisible()
  await mp.getByRole('button', { name: '关闭详情' }).click()
  await expect(mp.getByRole('complementary', { name: '事项详情' })).toBeHidden()
  await mp.setViewportSize({ width: 1000, height: 850 })
  await mp.getByRole('button', { name: '本机旅行计划', exact: true }).click()
  await expect(mp.getByLabel('标题', { exact: true })).toBeVisible()
  await mp.getByRole('main').getByRole('button', { name: '订车票', exact: true }).click({ position: { x: 15, y: 15 } })
  await expect(mp.getByLabel('标题', { exact: true })).toHaveValue('订车票')
  await mp.locator('.canvas-blank-zone').click({ position: { x: 16, y: 22 } })
  await expect(mp.getByRole('complementary', { name: '事项详情' })).toBeHidden()
  await expect(mp.getByRole('textbox', { name: '行内新建事项' })).toBeHidden()
  await mp.setViewportSize({ width: 1280, height: 850 })
  await mp.getByRole('button', { name: '本机旅行计划，1/2，完成' }).click()
  await expect(mp.getByText('已完成「本机旅行计划」及 2 个子项', { exact: true })).toBeVisible()
  await expect(mp.getByRole('button', { name: '本机旅行计划，2/2，重开' })).toBeVisible()
  await mp.getByRole('button', { name: '撤销上次勾选' }).click()
  await expect(mp.getByText('1/2', { exact: true })).toBeVisible()
  await mp.getByRole('button', { name: '本机旅行计划，1/2，完成' }).click()
  await sidebar.getByRole('button', { name: /全部$/ }).click()
  await sidebar.getByRole('button', { name: '收件箱', exact: true }).click()
  const completedSetting = mp.getByRole('combobox', { name: '显示已完成事项' })
  await mp.getByRole('button', { name: '打开设置' }).click()
  await completedSetting.click()
  await mp.getByRole('option', { name: '关闭', exact: true }).click()
  await mp.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(mp.getByRole('button', { name: '本机旅行计划', exact: true })).toBeHidden()
  await mp.getByRole('button', { name: '打开设置' }).click()
  await completedSetting.click()
  await mp.getByRole('option', { name: '全部', exact: true }).click()
  await mp.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(mp.getByRole('button', { name: '本机旅行计划，2/2，重开' })).toBeVisible()
  // Apple-style blank-area inline add: click blank zone, Enter to add continuously, Esc to discard empty draft.
  await mp.locator('[data-blank-add="root"]').click()
  const inlineInput = mp.getByRole('textbox', { name: '行内新建事项' })
  await expect(inlineInput).toBeFocused()
  const draftRing = await mp.locator('.draft-ring svg').boundingBox()
  await inlineInput.fill('明天 空白区待办A')
  await mp.getByRole('button', { name: '明天 ×' }).click()
  await expect(inlineInput).toBeFocused()
  await inlineInput.press('Enter')
  const taskA = mp.locator('[data-task-row]').filter({ hasText: '明天 空白区待办A' })
  await expect(taskA).toBeVisible()
  const taskRing = await taskA.locator('.progress-ring svg').boundingBox()
  assert.ok(Math.abs(draftRing.x + draftRing.width / 2 - taskRing.x - taskRing.width / 2) <= 1,
    JSON.stringify({ draftRing, taskRing }))
  await inlineInput.fill('空白区待办B')
  await inlineInput.press('Enter')
  await expect(mp.getByRole('button', { name: '空白区待办B', exact: true })).toBeVisible()
  await inlineInput.press('Escape')
  await expect(inlineInput).toBeHidden()
  await mp.keyboard.press('/')
  const search = mp.getByRole('searchbox', { name: '搜索事项' })
  await expect(search).toBeFocused()
  await search.fill('空白区待办B')
  await expect(taskA).toBeHidden()
  await search.press('Escape')
  await expect(taskA).toBeVisible()
  const taskB = mp.locator('[data-task-row]').filter({ hasText: '空白区待办B' })
  const fromMouse = await taskB.locator('.task-name').boundingBox()
  const toMouse = await taskA.boundingBox()
  assert.equal((await taskB.boundingBox()).height, (await mp.locator('[data-task-row="' + b + '"]').boundingBox()).height)
  await mp.mouse.move(fromMouse.x + 8, fromMouse.y + fromMouse.height / 2)
  await mp.mouse.down()
  await mp.mouse.move(toMouse.x + 80, toMouse.y + toMouse.height / 2, { steps: 5 })
  await expect(taskA).toHaveAttribute('data-drop-inside', '')
  await mp.mouse.up()
  await expect(taskB).toHaveAttribute('data-parent-id', await taskA.getAttribute('data-task-row'))
  await expect(mp.getByRole('complementary', { name: '事项详情' })).toBeHidden()
  // Move left at the bottom of the subtree to insert at its parent's depth.
  const nested = await taskB.boundingBox()
  const nestedTitle = await taskB.locator('.task-name').boundingBox()
  await mp.mouse.move(nestedTitle.x + 8, nestedTitle.y + nestedTitle.height / 2)
  await mp.mouse.down()
  await mp.mouse.move(nestedTitle.x - 17, nested.y + nested.height - 3, { steps: 5 })
  await expect(mp.locator('.drag-drop-line')).toBeVisible()
  await mp.mouse.up()
  await expect(taskB).toHaveAttribute('data-parent-id', '')
  // Tab to indent existing task under previous sibling, and inline subtask input in Details.
  await mp.getByRole('button', { name: '空白区待办B', exact: true }).focus()
  await mp.keyboard.press('Tab')
  await taskA.locator('.task-label').click()
  await expect(mp.getByRole('button', { name: '空白区待办B', exact: true }).last()).toBeVisible()
  await mp.getByRole('textbox', { name: '添加子事项输入框' }).fill('详情内联子项')
  await mp.getByRole('textbox', { name: '添加子事项输入框' }).press('Enter')
  await expect(mp.getByText('详情内联子项', { exact: true }).first()).toBeVisible()
  // DatePicker popover quick action ("今天").
  await mp.getByRole('button', { name: '打开日历' }).first().click()
  await mp.getByRole('button', { name: '今天', exact: true }).click()
  await expect(mp.getByRole('textbox', { name: '截止日期' })).not.toHaveValue('')
  await mp.getByRole('button', { name: '关闭详情' }).click()
  await mp.getByRole('button', { name: '新建分区' }).click()
  await mp.getByLabel('分区名称').fill('第二分区')
  await mp.getByRole('button', { name: '保存分区' }).click()
  const firstSection = mp.locator('.task-section').filter({ has: mp.getByRole('button', { name: '事项', exact: true }) })
  const secondSection = mp.locator('.task-section').filter({ has: mp.getByRole('button', { name: '第二分区', exact: true }) })
  const firstBlank = firstSection.locator('.section-blank-add')
  const secondBlank = secondSection.locator('.section-blank-add')
  await firstBlank.click()
  await inlineInput.fill('点击当前分区保存')
  await firstBlank.click()
  await expect(firstSection.getByRole('button', { name: '点击当前分区保存', exact: true })).toBeVisible()
  await expect(inlineInput).toBeHidden()
  await firstBlank.click()
  await inlineInput.fill('点击其他分区保存')
  await secondBlank.click()
  await expect(firstSection.getByRole('button', { name: '点击其他分区保存', exact: true })).toBeVisible()
  await expect(inlineInput).toBeHidden()
  await secondBlank.click()
  await inlineInput.fill('切换列表保存草稿')
  await sidebar.getByRole('button', { name: '周末', exact: true }).click()
  await expect(mp.getByRole('heading', { name: '周末', exact: true })).toBeVisible()
  await sidebar.getByRole('button', { name: '收件箱', exact: true }).click()
  await expect(secondSection.getByRole('button', { name: '切换列表保存草稿', exact: true })).toBeVisible()
  await mp.setViewportSize({ width: 720, height: 850 })
  await mp.getByRole('button', { name: '打开设置' }).click()
  const compactSignOut = mp.getByRole('button', { name: '退出此设备', exact: true })
  await expect(compactSignOut).toBeInViewport({ ratio: 1 })
  const compactSignOutBox = await compactSignOut.boundingBox()
  const closeSettingsBox = await mp.getByRole('button', { name: '关闭', exact: true }).boundingBox()
  assert.ok(compactSignOutBox.x + compactSignOutBox.width < closeSettingsBox.x)
  await mp.getByRole('navigation', { name: '设置导航' }).getByRole('button', { name: '关于', exact: true }).click()
  await expect(mp.getByRole('heading', { name: '关于', exact: true })).toBeVisible()
  assert.equal(await verticalScrollRange(mp.locator('.settings-content')), 0)
  await motionContext.close()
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

  {
    const webAuthn = await context.newCDPSession(p)
    await webAuthn.send('WebAuthn.enable')
    await webAuthn.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
      },
    })
    await p.evaluate(() => {
      const create = navigator.credentials.create.bind(navigator.credentials)
      window.securityCreationCalls = 0
      navigator.credentials.create = (...args) => {
        window.securityCreationCalls++
        if (window.securityCreationCalls === 1) throw new DOMException('test duplicate', 'InvalidStateError')
        if (window.securityCreationCalls === 2) throw new DOMException('test cancellation', 'NotAllowedError')
        return create(...args)
      }
    })

    await p.getByRole('button', { name: '打开设置' }).click()
    const settingsNav = p.getByRole('navigation', { name: '设置导航' })
    const dialog = title => p.getByRole('dialog', { name: title, exact: true })
    await expect(p.getByRole('heading', { name: '提醒推送', exact: true })).toBeVisible()
    await expect(p.getByRole('heading', { name: '本地离线存储', exact: true })).toBeVisible()
    await expect(settingsNav.getByRole('button', { name: '设备与通知', exact: true })).toHaveCount(0)

    const adminTab = settingsNav.getByRole('button', { name: '管理员设置', exact: true })
    const accountTab = settingsNav.getByRole('button', { name: '账户与安全', exact: true })
    await adminTab.click()
    const registrationBadge = p.locator('.settings-env-pill')
    await expect(registrationBadge).toHaveText('公开注册：已关闭')
    const userManagement = p.getByRole('region', { name: '用户管理', exact: true })
    const addUser = userManagement.getByRole('button', { name: '新增用户', exact: true })
    await expect(userManagement.getByText('当前账号', { exact: true })).toBeVisible()
    await expect(p.getByLabel('用户名', { exact: true })).toHaveCount(0)
    await addUser.click()
    const inviteDialog = dialog('新增用户')
    const inviteUsername = inviteDialog.getByLabel('用户名', { exact: true })
    const generateInvite = inviteDialog.getByRole('button', { name: '生成激活码', exact: true })
    const cancelInvite = inviteDialog.getByRole('button', { name: '取消', exact: true })
    await expect(inviteUsername).toBeFocused()
    await expectEqualDialogButtonHeights(inviteDialog)
    await expect(generateInvite).toHaveCSS('height', '32px')
    await expect(cancelInvite).toHaveClass(/\bghost\b/)
    await expect(cancelInvite.locator('svg.lucide-x[data-icon="inline-start"]')).toBeVisible()
    await inviteUsername.fill('Tester')
    await generateInvite.click()
    await expect(inviteDialog.getByRole('alert')).toHaveText('用户名已使用')
    await inviteUsername.fill('invited-user')
    await inviteDialog.getByLabel('显示名称（可选）').fill('待激活测试用户')
    await generateInvite.click()
    await expect(inviteDialog.locator('code')).toHaveText(/[A-Za-z0-9_-]+/)
    await expect(inviteDialog.getByRole('button', { name: '复制', exact: true })).toBeFocused()
    await expectEqualDialogButtonHeights(inviteDialog)
    await inviteDialog.getByRole('button', { name: '完成', exact: true }).click()
    await expect(inviteDialog).toBeHidden()
    await expect(addUser).toBeFocused()
    await expect(p.getByText('待激活测试用户', { exact: true })).toBeVisible()

    await accountTab.click()
    process.env.ALLOW_REGISTRATION = 'true'
    await adminTab.click()
    await expect(registrationBadge).toHaveText('公开注册：已开启')
    process.env.ALLOW_REGISTRATION = 'false'

    await accountTab.click()
    await expect(p.getByRole('button', { name: '编辑资料', exact: true })).toBeVisible()
    await expect(p.getByRole('heading', { name: '已登录设备', exact: true })).toBeVisible()
    await expect(p.getByText('当前设备', { exact: true })).toBeVisible()
    const security = p.getByRole('region', { name: '登录与安全', exact: true })
    const passwordVerification = async (modal, password, code) => {
      await modal.getByLabel('当前密码', { exact: true }).fill(password)
      if (code) await modal.getByLabel('验证码或备用码').fill(code)
      await modal.getByRole('button', { name: '验证', exact: true }).click()
    }
    const addPasskey = security.getByRole('button', { name: '添加', exact: true }).first()
    await addPasskey.click()
    const passkeyDialog = dialog('添加通行密钥')
    await p.route('**/api/account/security/passkeys/options', async route => {
      await new Promise(resolve => setTimeout(resolve, 250))
      await route.continue()
    })
    await passwordVerification(passkeyDialog, 'Test-Only-Password')
    const createPasskey = passkeyDialog.getByRole('button', { name: '创建通行密钥', exact: true })
    await expect(createPasskey).toBeEnabled()
    assert.equal(await p.evaluate(() => window.securityCreationCalls), 0)
    await createPasskey.click()
    await expect(passkeyDialog.getByRole('alert')).toHaveText('该设备的通行密钥已经绑定')
    await createPasskey.click()
    await expect(passkeyDialog.getByRole('alert')).toHaveText('通行密钥验证失败、超时或已取消')
    await passkeyDialog.getByLabel('通行密钥名称').fill('桌面虚拟通行密钥')
    await createPasskey.click()
    await expect(security.getByText('桌面虚拟通行密钥', { exact: true })).toBeVisible()
    const passkeyRow = security.locator('.settings-list-row')
    const createdAt = await passkeyRow.locator('time').getAttribute('datetime')
    assert.ok(Number.isFinite(Date.parse(createdAt)))
    await expect(passkeyRow.getByText('上次使用 尚未使用')).toBeVisible()
    await expect(passkeyRow.locator('button > svg[data-icon="inline-start"]')).toHaveCount(2)

    await security.getByRole('button', { name: '重命名', exact: true }).click()
    const rename = dialog('重命名通行密钥')
    await rename.getByLabel('通行密钥名称').fill('桌面通行密钥')
    await rename.getByRole('button', { name: '保存', exact: true }).click()
    await expect(security.getByText('桌面通行密钥', { exact: true })).toBeVisible()

    await security.getByRole('button', { name: '开启', exact: true }).click()
    const enable = dialog('开启两步验证')
    await passwordVerification(enable, 'Test-Only-Password')
    const qr = enable.getByRole('img', { name: '两步验证二维码' })
    const codeInput = enable.getByLabel('6 位验证码')
    const setupKey = enable.getByLabel('验证器密钥')
    await expect(qr).toBeVisible()
    const qrBox = await qr.boundingBox()
    const codeBox = await codeInput.boundingBox()
    assert.ok(Math.abs(qrBox.x + qrBox.width / 2 - codeBox.x - codeBox.width / 2) <= 1)
    await expect(setupKey).toHaveCount(0)
    await expectEqualDialogButtonHeights(enable)
    await enable.getByRole('button', { name: '显示密钥', exact: true }).click()
    const seed = await setupKey.inputValue()
    await enable.getByRole('button', { name: '隐藏密钥', exact: true }).click()
    await expect(setupKey).toHaveCount(0)
    const totp = new TOTP({ secret: Secret.fromBase32(seed) })
    await codeInput.fill(totp.generate())
    await enable.getByRole('button', { name: '保存', exact: true }).click()
    const saveCodes = dialog('保存备用码')
    const codes = (await saveCodes.getByLabel('备用码', { exact: true }).inputValue()).split('\n')
    assert.equal(codes.length, 10)
    await saveCodes.getByRole('button', { name: '我已保存', exact: true }).click()

    await security.getByRole('button', { name: '修改', exact: true }).click()
    const change = dialog('修改密码')
    await change.getByRole('button', { name: '通行密钥验证', exact: true }).click()
    await expectEqualDialogButtonHeights(change)
    await change.getByRole('button', { name: '验证通行密钥', exact: true }).click()
    await expect(change.getByLabel('保留当前验证器')).toBeChecked()
    await change.getByLabel('新密码', { exact: true }).fill('Passkey-Reset-Password')
    await change.getByRole('button', { name: '保存', exact: true }).click()
    await expect(change).toBeHidden()
    await expect(passkeyRow.locator('time')).toHaveCount(2)
    const usedForVerificationAt = await passkeyRow.locator('time').last().getAttribute('datetime')
    assert.ok(Date.parse(usedForVerificationAt) >= Date.parse(createdAt))

    await security.getByRole('button', { name: '添加', exact: true }).last().click()
    const addRecovery = dialog('添加恢复密钥')
    await passwordVerification(addRecovery, 'Passkey-Reset-Password', codes[0])
    const recoveryKey = await addRecovery.getByLabel('恢复密钥', { exact: true }).inputValue()
    await expectEqualDialogButtonHeights(addRecovery)
    const savedCheckbox = addRecovery.getByRole('checkbox', { name: '我已妥善保存恢复密钥', exact: true })
    const checkboxBox = await savedCheckbox.boundingBox()
    const labelBox = await addRecovery.getByText('我已妥善保存恢复密钥', { exact: true }).boundingBox()
    assert.ok(checkboxBox.width <= 20 && Math.abs(labelBox.x - checkboxBox.x - checkboxBox.width) <= 12)
    const downloadPromise = p.waitForEvent('download')
    await addRecovery.getByRole('button', { name: '下载', exact: true }).click()
    const download = await downloadPromise
    assert.equal(download.suggestedFilename(), 'MinTODO-recovery-key.txt')
    await download.delete()
    await expect(addRecovery.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
    await savedCheckbox.check()
    await addRecovery.getByRole('button', { name: '保存', exact: true }).click()
    await expect(security.getByText(/创建于/)).toBeVisible()

    assert.equal((await call('/auth/logout', 'POST', {})).status, 200)
    await p.goto(origin)
    await expectMatchingLoginButtons(p)
    await p.getByRole('button', { name: '通行密钥登录', exact: true }).click()
    await p.getByRole('button', { name: '验证通行密钥', exact: true }).click()
    await expect(p.getByRole('button', { name: '打开设置' })).toBeVisible()
    const { last_used_at: usedForLoginAt } = api.db.prepare('SELECT last_used_at FROM account_passkeys').get()
    assert.ok(usedForLoginAt > Date.parse(usedForVerificationAt))

    const recoveryContext = await browser.newContext({
      viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true, locale: 'zh-CN',
    })
    const recoveryPage = await recoveryContext.newPage()
    await recoveryPage.goto(origin)
    await expectMatchingLoginButtons(recoveryPage)
    await recoveryPage.getByRole('button', { name: '恢复账号', exact: true }).click()
    await recoveryPage.getByLabel('用户名').fill('Tester')
    await recoveryPage.getByLabel('恢复密钥', { exact: true }).fill(recoveryKey)
    await recoveryPage.getByRole('button', { name: '验证恢复密钥', exact: true }).click()
    await recoveryPage.getByLabel('新密码', { exact: true }).fill('Recovered-Password')
    await recoveryPage.getByLabel('暂时关闭两步验证').check()
    await recoveryPage.getByRole('button', { name: '恢复账号', exact: true }).click()
    await expect(recoveryPage.getByRole('heading', { name: '账号已恢复' })).toBeVisible()
    await expect(p.getByRole('heading', { name: 'MinTODO', exact: true })).toBeVisible()

    await recoveryPage.getByRole('button', { name: '重新生成恢复密钥', exact: true }).click()
    await recoveryPage.getByLabel('密码', { exact: true }).fill('Recovered-Password')
    await recoveryPage.getByRole('button', { name: '登录', exact: true }).click()
    await expect(recoveryPage.getByRole('dialog', { name: '重新生成恢复密钥' })).toBeVisible()
    await recoveryContext.close()
    assert.equal(Number(api.db.prepare('SELECT COUNT(*) AS count FROM account_passkeys').get().count), 0)
  }
  assert.deepEqual(errors, [])
  console.log(
    'PASS: account bootstrap, real read/write MCP, group undo, offline reload, image attachment and ZIP backup, conflict resolution, mobile lists and sections, scheduled reminders, notification deep links, token revocation, passkeys, TOTP, and account recovery',
  )
} finally {
  for (const client of clients.reverse()) await client.close().catch(() => {})
  await browser?.close()
  await api.app.close()
  rmSync(temp, { recursive: true, force: true })
}
