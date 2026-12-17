import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createApp } from '../server/app.ts'
import {
  changePreferences,
  changesSince,
  completionTimes,
  head,
  mutate,
  preferences,
  workspace,
} from '../server/store.ts'
import { prepare, SYNC_PROTOCOL, type Input, type List, type Section, type Task } from '../shared/model.ts'
import { parseAndNormalizeBackup } from '../shared/backup.ts'

test('JSON export and replace/merge import preserve data, sync snapshots, and push alarms', async () => {
  const prevReg = process.env.ALLOW_REGISTRATION
  process.env.ALLOW_REGISTRATION = 'true'
  const { app, db } = await createApp(':memory:', false)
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
        headers: {
          host,
          origin,
          cookie,
          'x-mintodo-account': uid,
          'x-mintodo-protocol': String(SYNC_PROTOCOL),
        },
        ...(payload ? { payload } : {}),
      })

    const secret = 'a'.repeat(64)
    const regA = await call('/api/auth/register', 'POST', { username: 'SourceUser', secret })
    assert.equal(regA.statusCode, 200)
    const uidA = regA.json().user.id as string
    const cookieA = regA.cookies.map((c) => `${c.name}=${c.value}`).join('; ')

    const inboxA = Object.values(workspace(db, uidA)).find((e): e is List => e.kind === 'list' && e.inbox)!
    const listId = randomUUID()
    const inboxTaskId = randomUUID()
    const listTaskId = randomUUID()
    const doneTaskId = randomUUID()
    const pastReminder = new Date(Date.now() - 3600_000).toISOString()
    const futureReminder = new Date(Date.now() + 86400_000).toISOString()

    const applyA = (input: Input, occurredAt?: string) => {
      const { mutation } = prepare(workspace(db, uidA), input, head(db, uidA))
      mutate(db, uidA, { ...mutation, occurredAt })
    }
    applyA({ action: 'create', id: listId, kind: 'list', values: { title: '科研项目', icon: 'flask-conical' } })
    applyA({
      action: 'create',
      id: inboxTaskId,
      values: { title: '收件箱逾期提醒', listId: inboxA.id, due: '2026-01-01', time: '09:00', remindAt: pastReminder },
    })
    applyA({
      action: 'create',
      id: listTaskId,
      values: { title: '未来提醒任务', listId, due: '2099-01-01', time: '10:00', remindAt: futureReminder },
    })
    applyA({ action: 'create', id: doneTaskId, values: { title: '已完成任务', listId } })
    const completedAt = '2026-12-01T08:00:00.000Z'
    applyA({ action: 'toggle', id: doneTaskId, completed: true }, completedAt)

    const smartListId = randomUUID()
    const templateId = randomUUID()
    changePreferences(db, uidA, {
      opId: randomUUID(),
      showCompleted: '30d',
      startView: 'today',
      pinned: [listTaskId, true],
      smartList: {
        id: smartListId,
        title: '项目重点',
        tag: '',
        listId,
        date: 'any',
        status: 'open',
      },
      template: {
        id: templateId,
        title: '周报模板',
        items: [{ title: '整理进度', notes: '', tags: ['周报'], parent: null, offset: 0, time: null }],
      },
    })

    // 1. Export JSON from account A
    const exportRes = await call('/api/account/export?format=json', 'GET', undefined, cookieA, uidA)
    assert.equal(exportRes.statusCode, 200)
    const exported = exportRes.json()
    assert.equal(exported.version, 1)
    assert.equal(exported.completionTimes[doneTaskId], completedAt)

    // 2. Register target account B with an existing task and a push subscription
    const regB = await call('/api/auth/register', 'POST', { username: 'TargetUser', secret })
    assert.equal(regB.statusCode, 200)
    const uidB = regB.json().user.id as string
    const cookieB = regB.cookies.map((c) => `${c.name}=${c.value}`).join('; ')
    const deviceB = db.prepare('SELECT id FROM devices WHERE uid=?').get(uidB) as { id: string }
    db.prepare('INSERT INTO subscriptions(endpoint,device,data,created) VALUES(?,?,?,?)').run(
      'https://fcm.googleapis.com/fcm/send/test-sub',
      deviceB.id,
      '{}',
      '2020-01-01T00:00:00.000Z',
    )
    const inboxB = Object.values(workspace(db, uidB)).find((e): e is List => e.kind === 'list' && e.inbox)!
    const existingTaskB = randomUUID()
    const { mutation: mB } = prepare(
      workspace(db, uidB),
      { action: 'create', id: existingTaskB, values: { title: '原有事项', listId: inboxB.id } },
      head(db, uidB),
    )
    mutate(db, uidB, mB)
    const beforeMergeCursor = head(db, uidB)

    // 3. Merge import into B (plus idempotent replay with same opId)
    const mergeOpId = randomUUID()
    const mergeRes1 = await call(
      '/api/account/import',
      'POST',
      { opId: mergeOpId, mode: 'merge', data: exported },
      cookieB,
      uidB,
    )
    assert.equal(mergeRes1.statusCode, 200, mergeRes1.body)
    assert.equal(mergeRes1.json().stats.lists, 1)
    assert.equal(mergeRes1.json().stats.tasks, 3)

    const mergeRes2 = await call(
      '/api/account/import',
      'POST',
      { opId: mergeOpId, mode: 'merge', data: exported },
      cookieB,
      uidB,
    )
    assert.equal(mergeRes2.statusCode, 200)
    assert.equal(mergeRes2.json().cursor, mergeRes1.json().cursor)

    const mergedW = workspace(db, uidB)
    const mergedInboxes = Object.values(mergedW).filter((e): e is List => e.kind === 'list' && e.inbox)
    assert.equal(mergedInboxes.length, 1)
    assert.equal(mergedInboxes[0].id, inboxB.id)
    const inboxBSections = Object.values(mergedW).filter(
      (e): e is Section => e.kind === 'section' && e.listId === inboxB.id,
    )
    assert.equal(inboxBSections.length, 1)
    const mergedTasks = Object.values(mergedW).filter((e): e is Task => e.kind === 'task')
    assert.equal(mergedTasks.length, 4)
    assert.ok(mergedW[existingTaskB])

    const mergedPrefs = preferences(db, uidB)
    assert.equal(mergedPrefs.showCompleted, '7d') // global setting preserved on merge
    assert.equal(mergedPrefs.smartLists?.length, 1)
    assert.equal(mergedPrefs.templates?.length, 1)
    assert.ok(mergedW[mergedPrefs.smartLists![0].listId!]?.kind === 'list')

    // Stale client before merge must receive a full snapshot
    const syncAfterMerge = changesSince(db, uidB, beforeMergeCursor)
    assert.ok('workspace' in syncAfterMerge && syncAfterMerge.workspace)

    // 4. Replace restore on B
    const replaceOpId = randomUUID()
    const replaceRes = await call(
      '/api/account/import',
      'POST',
      { opId: replaceOpId, mode: 'replace', data: exported },
      cookieB,
      uidB,
    )
    assert.equal(replaceRes.statusCode, 200, replaceRes.body)

    const replacedW = workspace(db, uidB)
    assert.equal(replacedW[existingTaskB], undefined)
    assert.equal(replacedW[listId]?.title, '科研项目')
    assert.equal(completionTimes(db, uidB)[doneTaskId], completedAt)
    assert.equal(preferences(db, uidB).showCompleted, '30d')
    assert.equal(preferences(db, uidB).startView, 'today')

    // Past reminder should be pre-marked delivered; future reminder remains pending
    const pastDelivery = db
      .prepare('SELECT sent FROM deliveries WHERE uid=? AND task=?')
      .get(uidB, inboxTaskId) as { sent: number } | undefined
    const futureDelivery = db
      .prepare('SELECT sent FROM deliveries WHERE uid=? AND task=?')
      .get(uidB, listTaskId)
    assert.equal(pastDelivery?.sent, 1)
    assert.equal(futureDelivery, undefined)
  } finally {
    if (prevReg === undefined) delete process.env.ALLOW_REGISTRATION
    else process.env.ALLOW_REGISTRATION = prevReg
    await app.close()
  }
})

test('backup parser normalizes legacy sectionId: null backups and rejects malformed payloads', () => {
  const inboxId = randomUUID()
  const taskId = randomUUID()
  const legacy = {
    version: 1,
    workspace: {
      [inboxId]: { id: inboxId, kind: 'list', title: '收件箱', inbox: true, order: 0 },
      [taskId]: {
        id: taskId,
        kind: 'task',
        title: '旧版未分区事项',
        order: 1,
        listId: inboxId,
        sectionId: null,
        parentId: null,
        notes: '',
        due: null,
        time: null,
        zone: 'UTC',
        remindAt: null,
        location: '',
        tags: [],
        priority: 'none',
        repeat: null,
        done: false,
        anchor: null,
        previousId: null,
      },
    },
  }
  const normalized = parseAndNormalizeBackup(legacy)
  const task = normalized.workspace[taskId] as Task
  assert.ok(task.sectionId)
  assert.equal(normalized.workspace[task.sectionId!]?.kind, 'section')

  // Reject multiple inbox lists
  const inbox2 = randomUUID()
  assert.throws(() =>
    parseAndNormalizeBackup({
      version: 1,
      workspace: {
        [inboxId]: { id: inboxId, kind: 'list', title: '收件箱1', inbox: true, order: 0 },
        [inbox2]: { id: inbox2, kind: 'list', title: '收件箱2', inbox: true, order: 1 },
      },
    }),
  )

  // Reject key/id mismatch
  assert.throws(() =>
    parseAndNormalizeBackup({
      version: 1,
      workspace: {
        [randomUUID()]: { id: inboxId, kind: 'list', title: '收件箱', inbox: true, order: 0 },
      },
    }),
  )
})
