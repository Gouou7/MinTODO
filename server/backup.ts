import { DatabaseSync, backup } from 'node:sqlite'
import { closeSync, openSync, unlinkSync } from 'node:fs'
const target = process.argv[2]
if (!target) throw new Error('请输入尚未使用的备份文件路径')
const db = new DatabaseSync(process.env.DB_PATH || 'data/mintodo.sqlite', {
  readOnly: true,
})
try {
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
  } catch (error) {
    unlinkSync(target)
    throw error
  }
} finally {
  db.close()
}
