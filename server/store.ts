import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import {
  checkGuards,
  diff,
  DomainError,
  execute,
  equal,
  progress,
} from '../shared/model.ts'
import type { Delta, Entity, Mutation, Workspace } from '../shared/model.ts'

export function openStore(file: string) {
  if (file !== ':memory:')
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file)
  if (file !== ':memory:') chmodSync(file, 0o600)
  db.exec(
    'PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000',
  )
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  if (version > 3) {
    db.close()
    throw new Error('数据库版本高于当前程序支持的版本')
  }
  if (version === 0)
    db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE users(id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, role TEXT NOT NULL, password TEXT NOT NULL, recovery TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, head INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE devices(id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, browser TEXT NOT NULL, label TEXT NOT NULL, until INTEGER NOT NULL, UNIQUE(uid,browser));
    CREATE TABLE sessions(hash TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES devices ON DELETE CASCADE, until INTEGER NOT NULL);
    CREATE TABLE invites(hash TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, until INTEGER NOT NULL);
    CREATE TABLE tokens(id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, name TEXT NOT NULL, scope TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, until INTEGER);
    CREATE TABLE objects(uid TEXT NOT NULL REFERENCES users, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(uid,id));
    CREATE TABLE revisions(uid TEXT NOT NULL REFERENCES users, seq INTEGER NOT NULL, op TEXT NOT NULL, request TEXT NOT NULL, changes TEXT NOT NULL, PRIMARY KEY(uid,seq), UNIQUE(uid,op));
    CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE subscriptions(endpoint TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES devices ON DELETE CASCADE, data TEXT NOT NULL);
    CREATE TABLE alarms(uid TEXT NOT NULL REFERENCES users, task TEXT NOT NULL, due TEXT NOT NULL, PRIMARY KEY(uid,task));
    CREATE INDEX due_alarms ON alarms(due);
    CREATE TABLE deliveries(uid TEXT NOT NULL, task TEXT NOT NULL, due TEXT NOT NULL, endpoint TEXT NOT NULL REFERENCES subscriptions ON DELETE CASCADE, retry INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid,task,due,endpoint));
    PRAGMA user_version=1;
    COMMIT;`)
  if (version < 2)
    db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE subscriptions ADD COLUMN created TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z';
    PRAGMA user_version=2;
    COMMIT;`)
  if (version < 3)
    db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE deliveries ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
    PRAGMA user_version=3;
    COMMIT;`)
  return db
}
export type DB = DatabaseSync
export function atomic<T>(db: DB, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = work()
    db.exec('COMMIT')
    return value
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
export function workspace(db: DB, uid: string): Workspace {
  return Object.fromEntries(
    db
      .prepare('SELECT id,data FROM objects WHERE uid=?')
      .all(uid)
      .map((r) => [r.id, JSON.parse(String(r.data))]),
  )
}
export function head(db: DB, uid: string) {
  return Number(db.prepare('SELECT head FROM users WHERE id=?').get(uid)!.head)
}
export function initialize(db: DB, uid: string) {
  const inbox: Entity = {
    kind: 'list',
    id: randomUUID(),
    title: '收件箱',
    inbox: true,
    order: 0,
  }
  db.prepare('INSERT INTO objects VALUES(?,?,?)').run(
    uid,
    inbox.id,
    JSON.stringify(inbox),
  )
}
export function changesSince(
  db: DB,
  uid: string,
  since: number | undefined,
  knownAnchor?: string,
) {
  const cursor = head(db, uid)
  const anchorAt = (seq: number) =>
    seq === 0
      ? uid
      : (db
          .prepare('SELECT op FROM revisions WHERE uid=? AND seq=?')
          .get(uid, seq)?.op as string | undefined)
  const anchor = anchorAt(cursor)
  if (
    since === undefined ||
    since > cursor ||
    (!knownAnchor && since === 0) ||
    (knownAnchor && anchorAt(since) !== knownAnchor)
  ) {
    return { cursor, anchor, workspace: workspace(db, uid) }
  }
  const updates = new Map<string, Entity | null>()
  for (const row of db
    .prepare('SELECT changes FROM revisions WHERE uid=? AND seq>? ORDER BY seq')
    .all(uid, since)) {
    for (const d of JSON.parse(String(row.changes)) as Delta[])
      updates.set(d.id, d.after ?? null)
  }
  return { cursor, anchor, updates: Object.fromEntries(updates) }
}
export function receipt(db: DB, uid: string, op: string) {
  return db
    .prepare('SELECT seq,request,changes FROM revisions WHERE uid=? AND op=?')
    .get(uid, op)
}
export function mutate(db: DB, uid: string, m: Mutation) {
  return atomic(db, () => {
    const signature = createHash('sha256')
      .update(JSON.stringify(m.command))
      .digest('hex')
    const saved = receipt(db, uid, m.opId)
    if (saved) {
      if (saved.request !== signature)
        throw new DomainError('操作标识已被使用', 409)
      return { cursor: Number(saved.seq) }
    }
    const rev = head(db, uid)
    if (m.base > rev) throw new DomainError('同步版本无效', 409)
    const w = workspace(db, uid)
    const subject = w[m.command.id]
    const actual =
      m.command.action === 'toggle' && subject?.kind === 'task'
        ? progress(w, subject)
        : null
    const alreadyApplied =
      actual &&
      (m.command.completed === true
        ? actual.complete
        : m.command.completed === false && actual.done === 0)
    if (!alreadyApplied) checkGuards(w, m.guards)
    const target =
      m.command.action === 'undo' && m.command.target
        ? receipt(db, uid, m.command.target)
        : undefined
    const next = alreadyApplied
      ? w
      : execute(
          w,
          m.command,
          target ? JSON.parse(String(target.changes)) : undefined,
        )
    const changes = diff(w, next)
    if (m.base < rev && ['toggle', 'remove'].includes(m.command.action)) {
      const guarded = new Set(m.guards.map((g) => g.id))
      const affected =
        m.command.action === 'remove'
          ? changes
          : changes.filter(
              (d) =>
                d.before?.kind === 'task' &&
                d.after?.kind === 'task' &&
                d.before.done !== d.after.done,
            )
      if (affected.some((d) => !guarded.has(d.id)))
        throw new DomainError('此组事项已更改，请重新确认操作。', 409)
    }
    for (const d of changes) {
      if (d.after)
        db.prepare('INSERT OR REPLACE INTO objects VALUES(?,?,?)').run(
          uid,
          d.id,
          JSON.stringify(d.after),
        )
      else db.prepare('DELETE FROM objects WHERE uid=? AND id=?').run(uid, d.id)
    }
    for (const row of Object.values({ ...w, ...next })) {
      if (row.kind !== 'task') continue
      const t = next[row.id],
        before = w[row.id]
      const due =
        t?.kind === 'task' && t.remindAt && !progress(next, t).complete
          ? t.remindAt
          : null
      const old =
        before?.kind === 'task' &&
        before.remindAt &&
        !progress(w, before).complete
          ? before.remindAt
          : null
      if (equal(old, due)) continue
      db.prepare('DELETE FROM alarms WHERE uid=? AND task=?').run(uid, row.id)
      db.prepare('DELETE FROM deliveries WHERE uid=? AND task=?').run(
        uid,
        row.id,
      )
      if (due)
        db.prepare('INSERT INTO alarms VALUES(?,?,?)').run(uid, row.id, due)
    }
    db.prepare('UPDATE users SET head=head+1 WHERE id=?').run(uid)
    db.prepare('INSERT INTO revisions VALUES(?,?,?,?,?)').run(
      uid,
      rev + 1,
      m.opId,
      signature,
      JSON.stringify(changes),
    )
    return { cursor: rev + 1 }
  })
}
