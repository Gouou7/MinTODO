import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { changePreferences, changesSince, head, initialize, mutate, openStore, preferences, purgeTrash, trash, workspace } from '../server/store.ts'
import { defaultSectionId, prepare, progress, type Input, type Section, type Task, type Workspace } from '../shared/model.ts'
import { extractTrailingTags, formatTags, parseTagField, parseTaskInput, reschedule } from '../src/lib/taskInput.ts'
import { dropBatchCommand, dropCommand } from '../src/lib/workspaceDrop.ts'

test('drop commands preserve task trees and validate the requested placement', () => {
  const inbox = randomUUID(), list = randomUUID(), section = randomUUID()
  const otherList = randomUUID(), otherSection = randomUUID()
  const a = randomUUID(), child = randomUUID(), leaf = randomUUID(), b = randomUUID()
  const items: Input[] = [
    { action: 'create', id: inbox, kind: 'list', values: { title: '收件箱' } },
    { action: 'create', id: list, kind: 'list', values: { title: '出行' } },
    { action: 'create', id: otherList, kind: 'list', values: { title: '购物' } },
    { action: 'create', id: section, kind: 'section', values: { title: '途中', listId: list } },
    { action: 'create', id: otherSection, kind: 'section', values: { title: '返程', listId: list } },
    { action: 'create', id: a, values: { title: 'A', listId: inbox } },
    { action: 'create', id: child, values: { title: 'A1', parentId: a } },
    { action: 'create', id: leaf, values: { title: 'A1a', parentId: child } },
    { action: 'create', id: b, values: { title: 'B', listId: list, sectionId: section } },
  ]
  let w = items.reduce<Workspace>((current, input) => prepare(current, input, 0).result, {})
  w[inbox] = { ...w[inbox], kind: 'list', inbox: true }
  const drop = (source: string, target: string, side?: 'before' | 'after') => dropCommand(
    w, new Set(), w[source], side ? { kind: 'relative', id: target, side } : { kind: 'inside', id: target },
  )
  assert.equal(drop(a, leaf), null)
  w = prepare(w, drop(child, a, 'after')!, 0).result
  assert.equal((w[child] as Task).parentId, null)
  const inside = drop(child, b)!
  w = prepare(w, inside, 0).result
  assert.equal((w[child] as Task).parentId, b)
  assert.equal((w[leaf] as Task).parentId, child)
  assert.equal((w[leaf] as Task).listId, list)
  assert.equal((w[leaf] as Task).sectionId, section)
  assert.equal(drop(child, b), null)
  const repeat = { repeat: 'day', due: '2030-04-09' }
  w = prepare(w, { action: 'edit', id: a, values: repeat }, 0).result
  w = prepare(w, { action: 'edit', id: leaf, values: repeat }, 0).result
  assert.equal(drop(child, a), null)
  assert.equal(drop(section, list, 'after'), null)
  assert.equal(drop(inbox, list, 'after'), null)
  w = prepare(w, drop(otherList, list, 'before')!, 0).result
  assert.ok(w[otherList].order < w[list].order)
  w = prepare(w, drop(otherSection, section, 'before')!, 0).result
  assert.ok(w[otherSection].order < w[section].order)
  // Move section (and its tasks) into another list
  const moveSectionCmd = dropCommand(w, new Set(), w[section], { kind: 'inside', id: otherList })
  assert.ok(moveSectionCmd)
  w = prepare(w, moveSectionCmd, 0).result
  assert.equal(w[section].kind === 'section' && w[section].listId, otherList)
  assert.equal((w[b] as Task).listId, otherList)
  assert.equal((w[b] as Task).sectionId, section)
  assert.equal((w[leaf] as Task).listId, otherList)
  // Multi-select batch drag moves all selected tasks in order
  const t1 = randomUUID(), t2 = randomUUID()
  w = prepare(w, { action: 'create', id: t1, values: { title: 'T1', listId: inbox } }, 0).result
  w = prepare(w, { action: 'create', id: t2, values: { title: 'T2', listId: inbox } }, 0).result
  const batchMove = dropBatchCommand(w, new Set(), [w[t1], w[t2]], { kind: 'inside', id: otherSection })
  assert.ok(batchMove)
  w = prepare(w, batchMove, 0).result
  assert.equal((w[t1] as Task).listId, list)
  assert.equal((w[t1] as Task).sectionId, otherSection)
  assert.equal((w[t2] as Task).listId, list)
  assert.equal((w[t2] as Task).sectionId, otherSection)
  assert.ok(w[t1].order < w[t2].order)
  // Deleting a section also removes all tasks inside that section
  w = prepare(w, { action: 'remove', id: otherSection, kind: 'section' }, 0).result
  assert.equal(w[otherSection], undefined)
  assert.equal(w[t1], undefined)
  assert.equal(w[t2], undefined)
})

test('completion timestamps, batch undo, preference patches and trash stay scoped to the account', () => {
  const db = openStore(':memory:')
  try {
    const uid = randomUUID(), other = randomUUID()
    for (const id of [uid, other]) {
      db.prepare("INSERT INTO users(id,username,role,password) VALUES(?,?,'user','')").run(id, id)
      initialize(db, id)
    }
    const listId = Object.values(workspace(db, uid)).find(e => e.kind === 'list')!.id
    const root = randomUUID(), a = randomUUID(), b = randomUUID()
    const run = (input: Input, occurredAt?: string) => {
      const { mutation } = prepare(workspace(db, uid), input, head(db, uid))
      mutate(db, uid, { ...mutation, occurredAt })
      return mutation.opId
    }
    run({ action: 'batch', id: root, commands: [
      { action: 'create', id: root, values: { title: '整组', listId } },
      { action: 'create', id: a, values: { title: '甲', parentId: root } },
      { action: 'create', id: b, values: { title: '乙', parentId: root } },
    ] })
    const collapse = { opId: randomUUID(), collapsed: [[root, true] as [string, boolean]] }
    changePreferences(db, uid, collapse)
    changePreferences(db, uid, { opId: randomUUID(), showCompleted: true })
    changePreferences(db, uid, { opId: randomUUID(), collapsed: [[root, false]] })
    changePreferences(db, uid, collapse)
    assert.deepEqual(preferences(db, uid), { collapsedTaskIds: [], showCompleted: true, startView: 'inbox' })
    assert.equal(preferences(db, other).showCompleted, '7d')
    const at = '2025-01-01T00:00:00.000Z'
    run({ action: 'toggle', id: a, completed: true }, at)
    assert.equal(changesSince(db, uid, undefined).completionTimes[a], at)
    assert.equal(changesSince(db, uid, undefined).completionTimes[root], undefined)
    const complete = run({ action: 'toggle', id: root, completed: true }, at)
    assert.equal(changesSince(db, uid, undefined).completionTimes[root], at)
    const undo = { action: 'undo', id: root, target: complete } as const
    mutate(db, uid, { opId: randomUUID(), base: head(db, uid), command: { ...undo, kind: 'task', values: {} }, guards: [] })
    const current = workspace(db, uid)
    assert.equal(progress(current, current[root] as Task).done, 1)
    const remove = run({ action: 'remove', id: root })
    assert.equal(trash(db, uid)[0].count, 3)
    assert.equal(trash(db, other).length, 0)
    mutate(db, uid, { opId: randomUUID(), base: head(db, uid), command: { action: 'undo', target: remove, id: root, kind: 'task', values: {} }, guards: [] })
    assert.equal(trash(db, uid).length, 0)
    assert.equal(changesSince(db, uid, undefined).completionTimes[a], at)

    // Purging trash scrubs deleted payload and forces full snapshot for stale clients
    const beforeDelCursor = head(db, uid)
    const delOp = run({ action: 'remove', id: root })
    purgeTrash(db, uid, delOp)
    assert.equal(trash(db, uid).length, 0)
    const scrubbed = db.prepare('SELECT changes FROM revisions WHERE uid=? AND op=?').get(uid, delOp)
    assert.equal(scrubbed?.changes, '[]')
    const syncAfterPurge = changesSince(db, uid, beforeDelCursor)
    assert.ok('workspace' in syncAfterPurge && syncAfterPurge.workspace)
  } finally { db.close() }
})

test('Chinese quick entry leaves the task title, parses trailing #tags, and keeps reminder offsets on reschedule', () => {
  const parsed = parseTaskInput('明天下午3点 开组会 提前30分钟提醒 #科研 #周报', '2026-12-13', 'Asia/Shanghai')
  assert.equal(parsed.title, '开组会')
  assert.deepEqual(parsed.tags, ['科研', '周报'])
  assert.deepEqual(parsed.fields, { due: '2026-12-14', time: '15:00', remindAt: '2026-12-14T06:30:00Z' })
  const moved = reschedule({ ...parsed.fields, zone: 'Asia/Shanghai' } as Task, '2026-12-15')
  assert.equal(moved.remindAt, '2026-12-15T06:30:00Z')

  // Non-trailing #tags stay in title; only space-separated trailing #tags are parsed
  const middle = parseTaskInput('修复 #123 的问题', '2026-12-13', 'Asia/Shanghai')
  assert.equal(middle.title, '修复 #123 的问题')
  assert.deepEqual(middle.tags, [])

  const mixed = parseTaskInput('研究 #C# 语法 #技术 #笔记', '2026-12-13', 'Asia/Shanghai')
  assert.equal(mixed.title, '研究 #C# 语法')
  assert.deepEqual(mixed.tags, ['技术', '笔记'])

  const unspaced = parseTaskInput('写周报 #工作#复盘', '2026-12-13', 'Asia/Shanghai')
  assert.equal(unspaced.title, '写周报 #工作#复盘')
  assert.deepEqual(unspaced.tags, [])

  // Tag field formatting & parsing
  assert.equal(formatTags(['测试', '工作']), '#测试 #工作')
  assert.deepEqual(parseTagField('#测试 #工作 #'), ['测试', '工作'])
  assert.deepEqual(parseTagField('科研 周报，紧急、复盘'), ['科研', '周报', '紧急', '复盘'])
  assert.deepEqual(extractTrailingTags('买牛奶 #生活 #紧急'), { title: '买牛奶', tags: ['生活', '紧急'] })
})

test('migrating v9 unsectioned list creates entity section and forces full snapshot for synced clients', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mintodo-v9-migrate-'))
  const file = join(dir, 'mintodo.sqlite')
  try {
    const uid = randomUUID()
    const listId = randomUUID()
    const oldTaskId = randomUUID()
    const rev1Op = randomUUID()
    const seed = openStore(file)
    try {
      seed.exec(`
        DROP TABLE auth_flows;
        DROP TABLE account_backup_codes;
        DROP TABLE account_passkeys;
        DROP TABLE account_totp;
        DROP TABLE account_recovery;
        ALTER TABLE users DROP COLUMN security_version;
        ALTER TABLE users ADD COLUMN recovery TEXT NOT NULL DEFAULT '';
      `)
      seed.prepare('INSERT INTO users(id,username,role,password,recovery,head,pruned_through) VALUES(?,?,?,?,?,?,?)')
        .run(uid, 'legacy', 'admin', 'p', 'r', 1, 0)
      seed.prepare('INSERT INTO objects VALUES(?,?,?)')
        .run(uid, listId, JSON.stringify({ id: listId, kind: 'list', title: '旧列表', inbox: true, order: 0 }))
      seed.prepare('INSERT INTO objects VALUES(?,?,?)')
        .run(uid, oldTaskId, JSON.stringify({
          id: oldTaskId, kind: 'task', title: '旧任务', listId, sectionId: null, parentId: null,
          order: 1, notes: '', due: null, time: null, zone: 'UTC', remindAt: null,
          location: '', tags: [], priority: 'none', repeat: null, done: false, anchor: null, previousId: null,
        }))
      seed.prepare('INSERT INTO revisions(uid,seq,op,request,changes,completion_before) VALUES(?,?,?,?,?,?)')
        .run(uid, 1, rev1Op, '{}', '[]', '{}')
      seed.exec('PRAGMA user_version=9')
    } finally { seed.close() }

    const db = openStore(file)
    try {
      // Client previously synced at seq=1 must receive a full snapshot after migration
      const syncRes = changesSince(db, uid, 1, rev1Op)
      assert.ok('workspace' in syncRes && syncRes.workspace, 'expected full snapshot after migration')
      const migratedW = syncRes.workspace!
      const expectedSecId = defaultSectionId(listId)
      const sec = migratedW[expectedSecId] as Section | undefined
      assert.equal(sec?.kind, 'section')
      assert.equal(sec?.title, '事项')
      assert.equal((migratedW[oldTaskId] as Task).sectionId, expectedSecId)

      // Creating a new task using the synced workspace succeeds with no 409 conflict
      const newTaskId = randomUUID()
      const { mutation } = prepare(migratedW, {
        action: 'create',
        id: newTaskId,
        values: { title: '新任务', listId, sectionId: expectedSecId },
      }, syncRes.cursor)
      const result = mutate(db, uid, mutation)
      assert.equal(result.cursor, syncRes.cursor + 1)
      assert.equal((workspace(db, uid)[newTaskId] as Task).sectionId, expectedSecId)
    } finally { db.close() }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
