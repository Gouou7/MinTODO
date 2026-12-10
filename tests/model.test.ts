import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  calendarDue,
  execute,
  nextOrder,
  prepare,
  progress,
  subtree,
} from '../shared/model.ts'
import type { Input, Task, Workspace } from '../shared/model.ts'
function setup() {
  let w: Workspace = {}
  function run(c: Input) {
    const result = prepare(w, c, 0)
    w = result.result
    return result
  }
  const list = randomUUID()
  run({ action: 'create', kind: 'list', id: list, values: { title: '工作' } })
  function task(title: string, parentId: string | null = null, values = {}) {
    const id = randomUUID()
    run({
      action: 'create',
      id,
      values: { title, listId: list, parentId, ...values },
    })
    return id
  }
  return {
    run,
    task,
    list,
    get w() {
      return w
    },
    get: (id: string) => w[id] as Task,
  }
}
test('leaf counts, partial completion, undo, moves and cycle rejection', () => {
  const s = setup(),
    root = s.task('报告'),
    a = s.task('资料', root),
    branch = s.task('正文', root),
    b = s.task('第一节', branch)
  s.task('第二节', branch)
  s.task('第三节', branch)
  for (const id of [a, b]) s.run({ action: 'toggle', id, completed: true })
  assert.deepEqual(progress(s.w, s.get(root)), {
    done: 2,
    total: 4,
    percent: 50,
    complete: false,
  })
  const group = s.run({ action: 'toggle', id: root, completed: true })
  assert.equal(progress(s.w, s.get(root)).done, 4)
  const undone = execute(
    s.w,
    { action: 'undo', kind: 'task', values: {}, id: root },
    group.changes,
  )
  assert.equal(progress(undone, undone[root] as Task).done, 2)
  assert.throws(
    () => s.run({ action: 'edit', id: root, values: { parentId: b } }),
    /子事项/,
  )
  const other = randomUUID()
  s.run({
    action: 'create',
    kind: 'list',
    id: other,
    values: { title: '私人' },
  })
  s.run({
    action: 'edit',
    id: branch,
    values: { listId: other, parentId: null },
  })
  assert.ok(subtree(s.w, s.get(branch)).every((t) => t.listId === other))
  assert.equal(progress(s.w, s.get(root)).total, 1)
})
test('monthly series preserves month-end anchor, timezone and subtree; retrying a completion creates one successor', () => {
  const s = setup(),
    r = s.task('月底整理', null, {
      due: '2028-01-31',
      zone: 'America/New_York',
      repeat: 'month',
      remindAt: '2028-01-31T15:00:00.000Z',
    }),
    c = s.task('检查', r)
  assert.throws(
    () =>
      s.run({
        action: 'edit',
        id: c,
        values: { due: '2028-01-31', repeat: 'day' },
      }),
    /重复周期/,
  )
  const first = s.run({ action: 'toggle', id: c, completed: true })
  const next = Object.values(s.w).find(
    (e): e is Task => e.kind === 'task' && e.previousId === r,
  )!
  assert.equal(next.due, '2028-02-29')
  assert.equal(progress(s.w, next).done, 0)
  assert.equal(
    Object.keys(
      execute(
        s.w,
        { action: 'undo', kind: 'task', id: c, values: {} },
        first.changes,
      ),
    ).length,
    3,
  )
  s.run({ action: 'toggle', id: c, completed: false })
  s.run({ action: 'toggle', id: c, completed: true })
  assert.equal(
    Object.values(s.w).filter((t) => t.kind === 'task' && t.previousId === r)
      .length,
    1,
  )
  s.run({ action: 'toggle', id: next.id, completed: true })
  const march = Object.values(s.w).find(
    (e): e is Task => e.kind === 'task' && e.previousId === next.id,
  )!
  assert.equal(march.due, '2028-03-31')
  assert.equal(march.remindAt, '2028-03-31T14:00:00.000Z')
})
test('all-day dates stay fixed; timed tasks use the viewing timezone', () => {
  const s = setup(),
    id = s.task('约见', null, { due: '2027-01-02', zone: 'Asia/Shanghai' })
  assert.equal(calendarDue(s.get(id), 'America/Los_Angeles'), '2027-01-02')
  s.run({ action: 'edit', id, values: { time: '01:15' } })
  assert.equal(calendarDue(s.get(id), 'America/Los_Angeles'), '2027-01-01')
})
test('a recurring child preserves completed groups and excludes old occurrences from an ongoing group', () => {
  const s = setup(),
    group = s.task('安排'),
    rec = s.task('每日检查', group, { due: '2027-02-01', repeat: 'day' })
  s.task('归档', group)
  s.run({ action: 'toggle', id: rec, completed: true })
  const child = Object.values(s.w).find(
    (e): e is Task => e.kind === 'task' && e.previousId === rec,
  )!
  assert.equal(child.parentId, group)
  assert.equal(s.get(rec).parentId, null)
  assert.deepEqual(progress(s.w, s.get(group)), {
    done: 0,
    total: 2,
    percent: 0,
    complete: false,
  })
  s.run({ action: 'toggle', id: group, completed: true })
  assert.ok(progress(s.w, s.get(group)).complete)
  assert.equal(
    Object.values(s.w).find(
      (e): e is Task => e.kind === 'task' && e.previousId === child.id,
    )!.parentId,
    null,
  )
})
test('nextOrder remains distinct even when float midpoint precision is exhausted', () => {
  const s = setup(),
    a = s.task('A', null, { order: 1 }),
    b = s.task('B', null, { order: 1 + Number.EPSILON }),
    c = s.task('C', null, { order: 2 })
  const siblings = [s.get(a), s.get(b), s.get(c)]
  const moved = nextOrder(siblings, 2, -1)
  assert.ok(moved !== null)
  assert.ok(moved < siblings[1].order)
})
