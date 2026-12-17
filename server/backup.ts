import { DatabaseSync, backup } from 'node:sqlite'
import { closeSync, openSync, statSync, unlinkSync } from 'node:fs'
import { createLogger } from './log.ts'

try {
  process.loadEnvFile?.()
} catch {
  // .env is optional
}
const log = createLogger().child({ module: 'backup' })
const target = process.argv[2]
if (!target) {
  log.error('backup target path is required')
  process.exit(1)
}
const source = process.env.DB_PATH || 'data/mintodo.sqlite'
const started = performance.now()
let db: DatabaseSync | undefined
try {
  db = new DatabaseSync(source, { readOnly: true })
  closeSync(openSync(target, 'wx', 0o600))
  try {
    await backup(db, target)
    const verify = new DatabaseSync(target, { readOnly: true })
    try {
      if (
        verify.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok'
      )
        throw new Error('备份验证失败')
    } finally {
      verify.close()
    }
    log.info(
      {
        source,
        target,
        bytes: statSync(target).size,
        ms: Math.round(performance.now() - started),
      },
      'backup completed',
    )
  } catch (error) {
    unlinkSync(target)
    throw error
  }
} catch (error) {
  log.error({ err: error, source, target }, 'backup failed')
  process.exitCode = 1
} finally {
  db?.close()
}
