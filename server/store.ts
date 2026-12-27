import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import {
  ancestors,
  applyDelta,
  checkGuards,
  defaultSectionId,
  diff,
  DomainError,
  execute,
  equal,
  progress,
  subtree,
} from '../shared/model.ts'
import type { Delta, Entity, List, Mutation, Section, Task, Workspace } from '../shared/model.ts'
import { completionDelta, type CompletionTimes } from '../shared/completions.ts'
import { applyPreference, defaultPreferences, type PreferenceChange, type Preferences, type TrashRetention } from '../shared/preferences.ts'
import {
  mergeBackupIntoWorkspace,
  parseAndNormalizeBackup,
  summarizeBackup,
  type ImportMode,
  type ImportStats,
} from '../shared/backup.ts'

import { checkAttachmentQuota, insertAttachment, type AttachmentFile } from './attachments.ts'

const schemaVersion = 14

export function openStore(
  file: string,
  log?: { info(o: object, msg: string): void; error(o: object, msg: string): void },
) {
  if (file !== ':memory:')
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file)
  if (file !== ':memory:') chmodSync(file, 0o600)
  db.exec(
    'PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000',
  )
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  if (version > schemaVersion) {
    db.close()
    log?.error({ module: 'store', file, version, supported: schemaVersion }, 'database schema is newer than this build')
    throw new Error('数据库版本高于当前程序支持的版本')
  }
  if (version < schemaVersion)
    log?.info({ module: 'store', file, from: version, to: schemaVersion }, version === 0 ? 'initializing database' : 'migrating database')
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
  if (version < 4)
    db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE preferences(uid TEXT PRIMARY KEY REFERENCES users, data TEXT NOT NULL);
    CREATE TABLE preference_operations(uid TEXT NOT NULL REFERENCES users, op TEXT NOT NULL, PRIMARY KEY(uid, op));
    CREATE TABLE task_completion(uid TEXT NOT NULL REFERENCES users, id TEXT NOT NULL, at TEXT, seq INTEGER NOT NULL, PRIMARY KEY(uid, id));
    CREATE INDEX task_completion_seq ON task_completion(uid, seq);
    CREATE TABLE trash(uid TEXT NOT NULL REFERENCES users, op TEXT NOT NULL, deleted_at TEXT NOT NULL, PRIMARY KEY(uid, op));
    ALTER TABLE revisions ADD COLUMN completion_before TEXT NOT NULL DEFAULT '{}';
    PRAGMA user_version=4;
    COMMIT;`)
  if (version < 5)
    db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
    ALTER TABLE invites ADD COLUMN id TEXT NOT NULL DEFAULT '';
    ALTER TABLE invites ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
    UPDATE invites SET id = hash WHERE id = '';
    PRAGMA user_version=5;
    COMMIT;`)
  if (version < 6)
    db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE users ADD COLUMN avatar TEXT;
    PRAGMA user_version=6;
    COMMIT;`)
  if (version < 7)
    db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE tokens ADD COLUMN last_used_at INTEGER;
    PRAGMA user_version=7;
    COMMIT;`)
  if (version < 8)
    db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE users ADD COLUMN pruned_through INTEGER NOT NULL DEFAULT 0;
    PRAGMA user_version=8;
    COMMIT;`)
  if (version < 9)
    db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE devices ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE devices ADD COLUMN first_device INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE devices ADD COLUMN logged_out_at INTEGER;
    PRAGMA user_version=9;
    COMMIT;`)
  if (version < 10) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const users = db.prepare('SELECT id FROM users').all() as Array<{ id: string }>
      const selectObjects = db.prepare('SELECT id, data FROM objects WHERE uid=?')
      const insertObject = db.prepare('INSERT INTO objects VALUES(?,?,?)')
      const updateObject = db.prepare('UPDATE objects SET data=? WHERE uid=? AND id=?')
      for (const { id: uid } of users) {
        const rows = selectObjects.all(uid) as Array<{ id: string; data: string }>
        const entities = rows.map(r => JSON.parse(r.data) as Entity)
        const byId = new Map(entities.map(e => [e.id, e]))
        const lists = entities.filter((e): e is List => e.kind === 'list')
        for (const list of lists) {
          const listSections = entities
            .filter((e): e is Section => e.kind === 'section' && e.listId === list.id)
            .sort((a, b) => a.order - b.order)
          const unsectioned = entities.filter(
            (e): e is Task => e.kind === 'task' && e.listId === list.id && e.sectionId === null,
          )
          if (unsectioned.length === 0 && listSections.length > 0) continue
          const primaryId = defaultSectionId(list.id)
          const secId = byId.has(primaryId) ? randomUUID() : primaryId
          const order = listSections.length ? listSections[0].order - 1 : list.order
          const sec: Section = { id: secId, kind: 'section', listId: list.id, title: '事项', order }
          byId.set(sec.id, sec)
          insertObject.run(uid, sec.id, JSON.stringify(sec))
          for (const task of unsectioned) {
            const next = { ...task, sectionId: sec.id }
            updateObject.run(JSON.stringify(next), uid, task.id)
          }
        }
      }
      db.exec('UPDATE users SET pruned_through = COALESCE((SELECT MAX(seq) FROM revisions WHERE uid = users.id), 0); PRAGMA user_version=10; COMMIT;')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  if (version < 11) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const users = db.prepare('SELECT id, head FROM users').all() as Array<{ id: string; head: number }>
      const insertRev = db.prepare('INSERT INTO revisions(uid, seq, op, request, changes, completion_before) VALUES(?,?,?,?,?,?)')
      const updateUser = db.prepare('UPDATE users SET head=?, pruned_through=? WHERE id=?')
      for (const u of users) {
        const nextSeq = Number(u.head) + 1
        insertRev.run(u.id, nextSeq, randomUUID(), '{}', '[]', '{}')
        updateUser.run(nextSeq, nextSeq, u.id)
      }
      db.exec('PRAGMA user_version=11; COMMIT;')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  if (version < 12) {
    atomic(db, () => db.exec(`
      ALTER TABLE users DROP COLUMN recovery;
      ALTER TABLE users ADD COLUMN security_version INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE account_totp (
        uid TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE,
        secret TEXT NOT NULL,
        last_step INTEGER NOT NULL
      );
      CREATE TABLE account_backup_codes (
        uid TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
        hash TEXT NOT NULL,
        PRIMARY KEY(uid,hash)
      );
      CREATE TABLE account_passkeys (
        id TEXT PRIMARY KEY,
        uid TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
        rp_id TEXT NOT NULL,
        name TEXT NOT NULL,
        public_key BLOB NOT NULL,
        counter INTEGER NOT NULL,
        transports TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX account_passkeys_uid ON account_passkeys(uid);
      CREATE TABLE account_recovery (
        uid TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE,
        salt TEXT NOT NULL,
        hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE auth_flows (
        hash TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        uid TEXT REFERENCES users ON DELETE CASCADE,
        version INTEGER,
        binding TEXT NOT NULL,
        expires INTEGER NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE INDEX auth_flows_expires ON auth_flows(expires);
      CREATE INDEX auth_flows_uid ON auth_flows(uid);
      PRAGMA user_version=12;
    `))
  }
  if (version < 13) {
    atomic(db, () => db.exec(`
      ALTER TABLE account_passkeys ADD COLUMN last_used_at INTEGER;
      PRAGMA user_version=13;
    `))
  }
  if (version < 14) {
    atomic(db, () => db.exec(`
      CREATE TABLE IF NOT EXISTS attachments (
        uid TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
        task TEXT NOT NULL,
        id TEXT NOT NULL,
        mime TEXT NOT NULL,
        data BLOB NOT NULL,
        created TEXT NOT NULL,
        deleted_op TEXT,
        PRIMARY KEY(uid,id)
      );
      CREATE INDEX IF NOT EXISTS attachments_task ON attachments(uid,task,created,id);
      CREATE INDEX IF NOT EXISTS attachments_trash ON attachments(uid,deleted_op) WHERE deleted_op IS NOT NULL;
      PRAGMA user_version=14;
    `))
  }
  log?.info({ module: 'store', file, schema: schemaVersion }, 'database ready')
  return db
}
export type DB = DatabaseSync
const workspaceCache = new WeakMap<DB, Map<string, { head: number; data: Workspace }>>()
const changeListeners = new WeakMap<DB, Map<string, Set<(cursor: number) => void>>>()

export function subscribeWorkspace(
  db: DB,
  uid: string,
  listener: (cursor: number) => void,
) {
  let byUser = changeListeners.get(db)
  if (!byUser) {
    byUser = new Map()
    changeListeners.set(db, byUser)
  }
  let set = byUser.get(uid)
  if (!set) {
    set = new Set()
    byUser.set(uid, set)
  }
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0) byUser.delete(uid)
  }
}

function notifyWorkspace(db: DB, uid: string, cursor: number) {
  const set = changeListeners.get(db)?.get(uid)
  if (!set) return
  for (const fn of set) {
    try {
      fn(cursor)
    } catch {
      // ignore listener errors
    }
  }
}

export function invalidateWorkspaceCache(db: DB, uid: string) {
  workspaceCache.get(db)?.delete(uid)
}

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
  let byUser = workspaceCache.get(db)
  const currentHead = head(db, uid)
  const cached = byUser?.get(uid)
  if (cached && cached.head === currentHead) {
    return { ...cached.data }
  }
  const data: Workspace = Object.fromEntries(
    db
      .prepare('SELECT id,data FROM objects WHERE uid=?')
      .all(uid)
      .map((r) => [r.id, JSON.parse(String(r.data))]),
  )
  if (!byUser) {
    byUser = new Map()
    workspaceCache.set(db, byUser)
  }
  byUser.set(uid, { head: currentHead, data })
  return { ...data }
}
export function head(db: DB, uid: string) {
  return Number(db.prepare('SELECT head FROM users WHERE id=?').get(uid)!.head)
}
export function preferences(db: DB, uid: string): Preferences {
  const row = db.prepare('SELECT data FROM preferences WHERE uid=?').get(uid)
  return row ? JSON.parse(String(row.data)) : defaultPreferences
}

export function changePreferences(db: DB, uid: string, change: PreferenceChange) {
  return atomic(db, () => {
    const current = preferences(db, uid)
    const inserted = db.prepare('INSERT OR IGNORE INTO preference_operations VALUES(?,?)')
      .run(uid, change.opId)
    if (!inserted.changes) return current
    const check = db.prepare("SELECT 1 FROM objects WHERE uid=? AND id=? AND json_extract(data, '$.kind')='task'")
    const next = applyPreference(current, {
      ...change,
      collapsed: change.collapsed?.filter(([id, closed]) => !closed || check.get(uid, id)),
      pinned: change.pinned?.[1] && !check.get(uid, change.pinned[0]) ? undefined : change.pinned,
    })
    db.prepare('INSERT OR REPLACE INTO preferences VALUES(?,?)').run(uid, JSON.stringify(next))
    db.prepare(
      'DELETE FROM preference_operations WHERE uid=? AND rowid NOT IN (SELECT rowid FROM preference_operations WHERE uid=? ORDER BY rowid DESC LIMIT 200)',
    ).run(uid, uid)
    if (change.trashRetention !== undefined) {
      cleanupTrash(db, uid, next.trashRetention ?? '30d')
    }
    return next
  })
}

export function completionTimes(db: DB, uid: string, since?: number): CompletionTimes {
  const rows = since === undefined
    ? db.prepare('SELECT id,at FROM task_completion WHERE uid=? AND at IS NOT NULL').all(uid)
    : db.prepare('SELECT id,at FROM task_completion WHERE uid=? AND seq>?').all(uid, since)
  return Object.fromEntries(rows.map(r => [r.id, r.at]))
}
export function initialize(db: DB, uid: string) {
  const inbox: Entity = {
    kind: 'list',
    id: randomUUID(),
    title: '收件箱',
    inbox: true,
    order: 0,
  }
  const defaultSection: Entity = {
    kind: 'section',
    id: defaultSectionId(inbox.id),
    listId: inbox.id,
    title: '事项',
    order: 1,
  }
  db.prepare('INSERT INTO objects VALUES(?,?,?)').run(
    uid,
    inbox.id,
    JSON.stringify(inbox),
  )
  db.prepare('INSERT INTO objects VALUES(?,?,?)').run(
    uid,
    defaultSection.id,
    JSON.stringify(defaultSection),
  )
  invalidateWorkspaceCache(db, uid)
}
export function changesSince(
  db: DB,
  uid: string,
  since: number | undefined,
  knownAnchor?: string,
) {
  const userRow = db
    .prepare('SELECT head, pruned_through FROM users WHERE id=?')
    .get(uid)!
  const cursor = Number(userRow.head)
  const prunedThrough = Number(userRow.pruned_through)
  const anchorAt = (seq: number) =>
    seq === 0
      ? uid
      : (db
          .prepare('SELECT op FROM revisions WHERE uid=? AND seq=?')
          .get(uid, seq)?.op as string | undefined)
  const anchor = anchorAt(cursor)
  const fullSnapshot = () => ({
    cursor,
    anchor,
    workspace: workspace(db, uid),
    completionTimes: completionTimes(db, uid),
  })
  if (
    since === undefined ||
    since > cursor ||
    since < prunedThrough ||
    (!knownAnchor && since === 0) ||
    (knownAnchor && anchorAt(since) !== knownAnchor)
  ) {
    return fullSnapshot()
  }
  const rows = db
    .prepare('SELECT changes FROM revisions WHERE uid=? AND seq>? ORDER BY seq')
    .all(uid, since)
  if (rows.length !== cursor - since) {
    return fullSnapshot()
  }
  const updates = new Map<string, Entity | null>()
  for (const row of rows) {
    for (const d of JSON.parse(String(row.changes)) as Delta[])
      updates.set(d.id, d.after ?? null)
  }
  return { cursor, anchor, updates: Object.fromEntries(updates), completionTimes: completionTimes(db, uid, since) }
}
export function receipt(db: DB, uid: string, op: string) {
  return db
    .prepare('SELECT seq,request,changes,completion_before FROM revisions WHERE uid=? AND op=?')
    .get(uid, op)
}

export function workspaceBeforeRevision(db: DB, uid: string, seq: number, current: Workspace) {
  const user = db.prepare('SELECT head, pruned_through FROM users WHERE id=?').get(uid)!
  if (seq <= Number(user.pruned_through)) return undefined
  const history = db.prepare('SELECT changes FROM revisions WHERE uid=? AND seq>=? ORDER BY seq DESC').all(uid, seq)
  if (history.length !== Number(user.head) - seq + 1) return undefined
  return history.reduce((state, row) => applyDelta(state, JSON.parse(String(row.changes)), true), current)
}
type RevisionResult = {
  signature: string
  build: (state: Workspace, times: CompletionTimes, changes: Delta[]) => Record<string, unknown>
}

export function revisionResult(request: string, signature: string): Record<string, unknown> | undefined {
  // Older revisions store only the resolved command hash.
  if (!request.startsWith('mcp:')) return undefined
  const prefix = `mcp:${signature}:`
  if (!request.startsWith(prefix)) throw new DomainError('操作标识已被使用', 409, 'operationId')
  if (request.length === prefix.length) throw new DomainError('此操作的详细回执已被清除', 410, 'operationId')
  return JSON.parse(request.slice(prefix.length))
}

export function mutate(db: DB, uid: string, m: Mutation, result?: RevisionResult) {
  return atomic(db, () => {
    const signature = createHash('sha256')
      .update(JSON.stringify(m.command))
      .digest('hex')
    const saved = receipt(db, uid, m.opId)
    if (saved) {
      const response = result && revisionResult(String(saved.request), result.signature)
      if (response) return { cursor: Number(saved.seq), response }
      if (saved.request !== signature)
        throw new DomainError('操作标识已被使用', 409, 'operationId')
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
    const targetChanges: Delta[] | undefined = target ? JSON.parse(String(target.changes)) : undefined
    const restoresDeleted = targetChanges?.some(d => d.before && !d.after)
    if (restoresDeleted && !trashEntry(db, uid, m.command.target!))
      throw new DomainError('此删除记录已过期或已被永久删除', 409)
    const next = alreadyApplied
      ? w
      : execute(
          w,
          m.command,
          targetChanges,
        )
    const changes = diff(w, next)
    const now = new Date().toISOString()
    const at = m.occurredAt && m.occurredAt <= now ? m.occurredAt : now
    const times = completionTimes(db, uid)
    const completion = completionDelta(w, next, times, at,
      target ? JSON.parse(String(target.completion_before)) : undefined)
    if (m.base < rev && ['toggle', 'remove', 'skip', 'batch'].includes(m.command.action)) {
      const guarded = new Set(m.guards.map((g) => g.id))
      const affected =
        m.command.action !== 'toggle'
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
    const affectedTaskIds = new Set<string>()
    for (const d of changes) {
      if (d.before?.kind === 'task') {
        affectedTaskIds.add(d.id)
        for (const a of ancestors(w, d.before)) affectedTaskIds.add(a.id)
      }
      if (d.after?.kind === 'task') {
        affectedTaskIds.add(d.id)
        for (const a of ancestors(next, d.after)) affectedTaskIds.add(a.id)
      }
    }
    for (const id of affectedTaskIds) {
      const t = next[id],
        before = w[id]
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
      db.prepare('DELETE FROM alarms WHERE uid=? AND task=?').run(uid, id)
      db.prepare('DELETE FROM deliveries WHERE uid=? AND task=?').run(uid, id)
      if (due)
        db.prepare('INSERT INTO alarms VALUES(?,?,?)').run(uid, id, due)
    }
    db.prepare('UPDATE users SET head=head+1 WHERE id=?').run(uid)
    const completionUpdate = db.prepare('INSERT OR REPLACE INTO task_completion VALUES(?,?,?,?)')
    for (const [id, time] of Object.entries(completion.after))
      completionUpdate.run(uid, id, time, rev + 1)
    const removed = new Set(changes.filter(d => d.before?.kind === 'task' && !d.after).map(d => d.id))
    if (removed.size) {
      const prefs = preferences(db, uid)
      if (prefs.collapsedTaskIds.some(id => removed.has(id)) || prefs.pinnedTaskIds?.some(id => removed.has(id))) {
        prefs.collapsedTaskIds = prefs.collapsedTaskIds.filter(id => !removed.has(id))
        prefs.pinnedTaskIds = prefs.pinnedTaskIds?.filter(id => !removed.has(id))
        db.prepare('INSERT OR REPLACE INTO preferences VALUES(?,?)').run(uid, JSON.stringify(prefs))
      }
    }
    const response = result?.build(next, { ...times, ...completion.after }, changes)
    db.prepare('INSERT INTO revisions VALUES(?,?,?,?,?,?)').run(
      uid,
      rev + 1,
      m.opId,
      response ? `mcp:${result!.signature}:${JSON.stringify(response)}` : signature,
      JSON.stringify(changes),
      JSON.stringify(completion.before),
    )
    const retention = preferences(db, uid).trashRetention ?? '30d'
    if (restoresDeleted) {
      const restore = db.prepare('UPDATE attachments SET deleted_op=NULL WHERE uid=? AND task=? AND deleted_op=?')
      for (const d of changes) if (!d.before && d.after?.kind === 'task')
        restore.run(uid, d.id, m.command.target!)
      db.prepare('DELETE FROM trash WHERE uid=? AND op=?').run(uid, m.command.target!)
    }
    const goesToTrash = retention !== 'off' && m.command.action !== 'undo' && changes.some(d => d.before && !d.after)
    if (goesToTrash)
      db.prepare('INSERT INTO trash VALUES(?,?,?)').run(uid, m.opId, now)
    if (removed.size) {
      const remove = db.prepare(goesToTrash
        ? 'UPDATE attachments SET deleted_op=? WHERE uid=? AND task=? AND deleted_op IS NULL'
        : 'DELETE FROM attachments WHERE uid=? AND task=? AND deleted_op IS NULL')
      for (const id of removed) remove.run(...(goesToTrash ? [m.opId, uid, id] : [uid, id]))
    }
    cleanupTrash(db, uid, retention)
    const nextCursor = rev + 1
    if (nextCursor > 500 && nextCursor % 50 === 0) {
      const pruneThrough = nextCursor - 500
      db.prepare(
        'DELETE FROM revisions WHERE uid=? AND seq<=? AND op NOT IN (SELECT op FROM trash WHERE uid=?)',
      ).run(uid, pruneThrough, uid)
      db.prepare(
        'UPDATE users SET pruned_through = MAX(pruned_through, ?) WHERE id=?',
      ).run(pruneThrough, uid)
    }
    let byUser = workspaceCache.get(db)
    if (!byUser) {
      byUser = new Map()
      workspaceCache.set(db, byUser)
    }
    byUser.set(uid, { head: nextCursor, data: next })
    return { cursor: nextCursor, ...(response ? { response } : {}) }
  })
}

export function mutateAndNotify(db: DB, uid: string, m: Mutation, response?: RevisionResult) {
  const result = mutate(db, uid, m, response)
  notifyWorkspace(db, uid, result.cursor)
  return result
}

export function importBackup(
  db: DB,
  uid: string,
  input: { opId: string; mode: ImportMode; data: unknown; attachments?: readonly AttachmentFile[] },
): { ok: true; cursor: number; stats: ImportStats } {
  const backup = parseAndNormalizeBackup(input.data)
  const hash = createHash('sha256').update(JSON.stringify({ mode: input.mode, backup }))
  for (const { data, ...metadata } of input.attachments ?? []) {
    hash.update(JSON.stringify(metadata)).update(data)
  }
  const signature = hash.digest('hex')
  const summary = summarizeBackup(backup)

  const result = atomic(db, () => {
    const saved = receipt(db, uid, input.opId)
    if (saved) {
      const prefix = `backup:${signature}:`
      if (String(saved.request).startsWith(prefix)) {
        const stats = JSON.parse(String(saved.request).slice(prefix.length)) as ImportStats
        return { ok: true as const, cursor: Number(saved.seq), stats }
      }
      // Older JSON import receipts stored only the signature.
      if (saved.request !== signature)
        throw new DomainError('操作标识已被使用', 409)
      return {
        ok: true as const,
        cursor: Number(saved.seq),
        stats: {
          lists: input.mode === 'merge' ? summary.customLists : summary.lists,
          sections: summary.sections,
          tasks: summary.tasks,
          completedTasks: summary.completedTasks,
          smartLists: summary.smartLists,
          templates: summary.templates,
        },
      }
    }

    const rev = head(db, uid)
    const nextCursor = rev + 1
    const now = new Date().toISOString()

    const insertObject = db.prepare('INSERT OR REPLACE INTO objects VALUES(?,?,?)')
    const insertCompletion = db.prepare('INSERT OR REPLACE INTO task_completion VALUES(?,?,?,?)')
    const insertAlarm = db.prepare('INSERT OR REPLACE INTO alarms VALUES(?,?,?)')
    const markPastDelivered = db.prepare(
      `INSERT OR IGNORE INTO deliveries(uid, task, due, endpoint, retry, sent, attempts)
       SELECT ?, ?, ?, s.endpoint, 0, 1, 0
       FROM subscriptions s JOIN devices d ON d.id = s.device
       WHERE d.uid = ?`,
    )

    let nextWorkspace: Workspace
    let nextPrefs: Preferences
    let stats: ImportStats
    let taskMap: Map<string, string> | undefined

    if (input.mode === 'replace') {
      nextWorkspace = backup.workspace
      nextPrefs = backup.preferences

      db.prepare('DELETE FROM attachments WHERE uid=?').run(uid)
      db.prepare('DELETE FROM objects WHERE uid=?').run(uid)
      for (const [id, entity] of Object.entries(nextWorkspace)) {
        insertObject.run(uid, id, JSON.stringify(entity))
      }

      db.prepare('DELETE FROM task_completion WHERE uid=?').run(uid)
      for (const [id, at] of Object.entries(backup.completionTimes)) {
        insertCompletion.run(uid, id, at, nextCursor)
      }

      db.prepare('DELETE FROM alarms WHERE uid=?').run(uid)
      db.prepare('DELETE FROM deliveries WHERE uid=?').run(uid)
      for (const entity of Object.values(nextWorkspace)) {
        if (entity.kind !== 'task' || !entity.remindAt) continue
        if (progress(nextWorkspace, entity).complete) continue
        insertAlarm.run(uid, entity.id, entity.remindAt)
        if (entity.remindAt <= now) {
          markPastDelivered.run(uid, entity.id, entity.remindAt, uid)
        }
      }

      db.prepare('DELETE FROM trash WHERE uid=?').run(uid)
      db.prepare('DELETE FROM revisions WHERE uid=?').run(uid)
      db.prepare('DELETE FROM preference_operations WHERE uid=?').run(uid)
      db.prepare('INSERT OR REPLACE INTO preferences VALUES(?,?)').run(
        uid,
        JSON.stringify(nextPrefs),
      )

      stats = {
        lists: summary.lists,
        sections: summary.sections,
        tasks: summary.tasks,
        completedTasks: summary.completedTasks,
        smartLists: summary.smartLists,
        templates: summary.templates,
      }
    } else {
      const currentW = workspace(db, uid)
      const currentP = preferences(db, uid)
      const merged = mergeBackupIntoWorkspace(currentW, currentP, backup, input.opId)
      nextWorkspace = merged.workspace
      taskMap = merged.taskMap
      nextPrefs = merged.preferences
      stats = merged.stats

      for (const [id, entity] of Object.entries(nextWorkspace)) {
        if (currentW[id]) continue
        insertObject.run(uid, id, JSON.stringify(entity))
      }

      for (const [id, at] of Object.entries(merged.addedCompletionTimes)) {
        insertCompletion.run(uid, id, at, nextCursor)
      }

      for (const [id, entity] of Object.entries(nextWorkspace)) {
        if (currentW[id]) continue
        if (entity.kind !== 'task' || !entity.remindAt) continue
        if (progress(nextWorkspace, entity).complete) continue
        insertAlarm.run(uid, entity.id, entity.remindAt)
        if (entity.remindAt <= now) {
          markPastDelivered.run(uid, entity.id, entity.remindAt, uid)
        }
      }

      db.prepare('INSERT OR REPLACE INTO preferences VALUES(?,?)').run(
        uid,
        JSON.stringify(nextPrefs),
      )
    }

    if (input.attachments?.length) {
      checkAttachmentQuota(db, uid, input.attachments)
      for (const file of input.attachments) {
        const taskId = taskMap ? taskMap.get(file.taskId) : file.taskId
        if (!taskId || nextWorkspace[taskId]?.kind !== 'task')
          throw new DomainError('备份中的图片关联不正确')
        insertAttachment(db, uid, {
          ...file,
          taskId,
          id: input.mode === 'merge' ? randomUUID() : file.id,
        })
      }
    }

    db.prepare('UPDATE users SET head=?, pruned_through=? WHERE id=?').run(
      nextCursor,
      nextCursor,
      uid,
    )
    db.prepare('INSERT INTO revisions VALUES(?,?,?,?,?,?)').run(
      uid,
      nextCursor,
      input.opId,
      `backup:${signature}:${JSON.stringify(stats)}`,
      '[]',
      '{}',
    )

    let byUser = workspaceCache.get(db)
    if (!byUser) {
      byUser = new Map()
      workspaceCache.set(db, byUser)
    }
    byUser.set(uid, { head: nextCursor, data: nextWorkspace })

    return { ok: true as const, cursor: nextCursor, stats }
  })

  notifyWorkspace(db, uid, result.cursor)
  return result
}

export function archiveCompletedTasks(db: DB, uid: string, olderThanDays: number) {
  const w = workspace(db, uid)
  const times = completionTimes(db, uid)
  const cutoff = new Date(Date.now() - olderThanDays * 86400000).toISOString()
  const roots = Object.values(w).filter((e) => {
    if (e.kind !== 'task' || e.parentId !== null) return false
    if (!progress(w, e).complete) return false
    const at = times[e.id]
    if (!at || at > cutoff) return false
    return subtree(w, e).every((node) => {
      const nodeAt = times[node.id]
      return !nodeAt || nodeAt <= cutoff
    })
  })
  if (!roots.length) return { archived: 0, cursor: head(db, uid) }
  const batch = roots.slice(0, 500)
  const commands = batch.map((task) => ({
    action: 'remove' as const,
    id: task.id,
    kind: 'task' as const,
    values: {},
  }))
  const res = mutateAndNotify(db, uid, {
    opId: randomUUID(),
    base: head(db, uid),
    guards: [],
    command:
      commands.length === 1
        ? commands[0]
        : {
            action: 'batch',
            id: commands[0].id,
            kind: 'task',
            values: {},
            commands,
          },
  })
  return { archived: batch.length, cursor: res.cursor }
}

const trashWindow: Record<Exclude<TrashRetention, 'forever' | 'off'>, string> = {
  '7d': '-7 days',
  '30d': '-30 days',
  '365d': '-365 days',
}
export function cleanupTrash(db: DB, uid: string, retention = preferences(db, uid).trashRetention ?? '30d') {
  if (retention === 'off') db.prepare('DELETE FROM trash WHERE uid=?').run(uid)
  else if (retention !== 'forever')
    db.prepare(`DELETE FROM trash WHERE uid=? AND deleted_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now',?)`).run(
      uid, trashWindow[retention],
    )
  db.prepare(`DELETE FROM attachments WHERE uid=? AND deleted_op IS NOT NULL
    AND ((deleted_op='' AND created <= strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days'))
      OR (deleted_op<>'' AND NOT EXISTS (SELECT 1 FROM trash WHERE uid=attachments.uid AND op=attachments.deleted_op)))`).run(uid)
}
function liveTrashFilter(retention: TrashRetention) {
  if (retention === 'off') return '0'
  if (retention === 'forever') return '1'
  return `deleted_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','${trashWindow[retention]}')`
}
export function trashEntry(db: DB, uid: string, op: string) {
  const retention = preferences(db, uid).trashRetention ?? '30d'
  if (retention === 'off') return undefined
  return db.prepare('SELECT 1 FROM trash WHERE uid=? AND op=? AND ' + liveTrashFilter(retention)).get(uid, op)
}
export function trash(db: DB, uid: string) {
  const retention = preferences(db, uid).trashRetention ?? '30d'
  if (retention === 'off') return []
  return db.prepare(`SELECT trash.op,deleted_at,changes FROM trash
    JOIN revisions ON revisions.uid=trash.uid AND revisions.op=trash.op
    WHERE trash.uid=? AND ${liveTrashFilter(retention)} ORDER BY deleted_at DESC`).all(uid).map(row => {
    const deleted: Delta[] = (JSON.parse(String(row.changes)) as Delta[]).filter(d => d.before && !d.after)
    const ids = new Set(deleted.map(item => item.id))
    const root = deleted.find(({ before }) => before &&
      (before.kind === 'list' || (before.kind === 'section' && !ids.has(before.listId)) ||
        (before.kind === 'task' && !ids.has(before.listId) && (!before.parentId || !ids.has(before.parentId)))))
    return { op: String(row.op), deletedAt: String(row.deleted_at), title: root?.before?.title ?? '已删除事项', count: deleted.length }
  })
}
export function purgeTrash(db: DB, uid: string, op: string) {
  atomic(db, () => {
    db.prepare('DELETE FROM trash WHERE uid=? AND op=?').run(uid, op)
    db.prepare('DELETE FROM attachments WHERE uid=? AND deleted_op=?').run(uid, op)
    const rev = db
      .prepare('SELECT seq FROM revisions WHERE uid=? AND op=?')
      .get(uid, op)
    if (rev) {
      db.prepare(
        `UPDATE revisions SET changes='[]', completion_before='{}',
          request=CASE WHEN substr(request,1,4)='mcp:'
            THEN substr(request,1,4+instr(substr(request,5),':')) ELSE request END
          WHERE uid=? AND op=?`,
      ).run(uid, op)
      db.prepare(
        'UPDATE users SET pruned_through = MAX(pruned_through, ?) WHERE id=?',
      ).run(Number(rev.seq), uid)
    }
  })
}
