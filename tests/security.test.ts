import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { Secret, TOTP } from 'otpauth'
import { createApp } from '../server/app.ts'
import { openStore } from '../server/store.ts'
import { digest, hash } from '../server/auth-secrets.ts'
import { AUTH_VERSION } from '../shared/security.ts'
import { SYNC_PROTOCOL } from '../shared/model.ts'

const secret = 'a'.repeat(64)
const newSecret = 'b'.repeat(64)
const origin = 'http://localhost:8788'

async function setup(file = ':memory:') {
  const { app, db } = await createApp(file, false)

  function browser() {
    const cookies = new Map<string, string>()
    async function request(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', payload?: object, uid?: string) {
      const result = await app.inject({
        method, url: '/api' + path, payload,
        headers: {
          origin, host: new URL(origin).host, cookie: [...cookies].map(([key, value]) => key + '=' + value).join('; '),
          'x-mintodo-auth': AUTH_VERSION, 'x-mintodo-protocol': String(SYNC_PROTOCOL),
          ...(uid ? { 'x-mintodo-account': uid } : {}),
        },
      })
      for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value)
      return result
    }
    return {
      cookies, request,
      async json(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', payload?: object, uid?: string) {
        const r = await request(path, method, payload, uid)
        assert.equal(r.statusCode, 200, r.body)
        return r.json()
      },
    }
  }
  return { app, db, browser }
}

test('password path requires TOTP or an unused backup code and remember grants only follow complete login', async () => {
  const previous = process.env.TOTP_ENCRYPTION_KEY
  process.env.TOTP_ENCRYPTION_KEY = randomBytes(32).toString('hex')
  const { app, db, browser } = await setup()
  try {
    const primary = browser()
    const login = { username: 'Tester', secret, remember: true }
    const { user } = await primary.json('/auth/register', 'POST', login)
    const oldBrowserCookie = primary.cookies.get('mt_browser')
    const uid = user.id
    const { proof } = await primary.json('/account/security/verify/password', 'POST', { action: 'totp-enable', secret }, uid)
    const setup = await primary.json('/account/security/totp/setup', 'POST', { action: 'totp-enable', proof }, uid)
    const totp = new TOTP({ secret: Secret.fromBase32(setup.secret) })
    const last = totp.generate({ timestamp: Date.now() - 30_000 })
    assert.equal((await primary.request('/account/security/totp/confirm', 'POST', {
      ...setup, proof, action: 'totp-enable', code: 'invalid',
    }, uid)).statusCode, 400)
    const { codes } = await primary.json('/account/security/totp/confirm', 'POST', {
      setup: setup.setup, proof, action: 'totp-enable', code: last,
    }, uid)
    assert.equal(codes.length, 10)
    assert.equal(new Set(codes).size, 10)
    assert.notEqual(db.prepare('SELECT secret FROM account_totp WHERE uid=?').get(uid)?.secret, setup.secret)
    assert.equal(db.prepare('SELECT 1 FROM account_backup_codes WHERE hash=?').get(codes[0]), undefined)

    const remembered = browser()
    remembered.cookies.set('mt_browser', oldBrowserCookie!)
    assert.equal((await remembered.request('/auth/resume', 'POST', { id: uid })).statusCode, 401)
    const { ticket } = await primary.json('/auth/login', 'POST', login)
    assert.equal((await remembered.request('/auth/login/totp', 'POST', { ticket, code: codes[0] })).statusCode, 409)
    assert.equal((await primary.request('/auth/login/totp', 'POST', { ticket, code: last })).statusCode, 403)
    const current = totp.generate()
    assert.equal((await primary.json('/auth/login/totp', 'POST', { ticket, code: current })).user.id, uid)
    assert.notEqual(primary.cookies.get('mt_browser'), oldBrowserCookie)
    assert.equal((await remembered.request('/auth/resume', 'POST', { id: uid })).statusCode, 401)

    const fresh = browser()
    const challenge = await fresh.json('/auth/login', 'POST', login)
    assert.equal(fresh.cookies.has('mt_session'), false)
    assert.equal(challenge.user, undefined)
    assert.equal((await fresh.request('/auth/login/totp', 'POST', { ticket: challenge.ticket, code: current })).statusCode, 403)
    assert.equal((await fresh.json('/auth/login/totp', 'POST', { ticket: challenge.ticket, code: codes[0] })).user.id, uid)
    assert.equal((await fresh.request('/auth/login/totp', 'POST', { ticket: challenge.ticket, code: codes[1] })).statusCode, 409)
    assert.equal((await fresh.request('/account/security/verify/password', 'POST', { action: 'password', secret, code: codes[0] }, uid)).statusCode, 403)
    const stepUp = await fresh.json('/account/security/verify/password', 'POST', { action: 'password', secret, code: codes[1] }, uid)
    assert.equal((await primary.request('/account/password', 'POST', { ...stepUp, newSecret }, uid)).statusCode, 409)
    assert.equal((await fresh.request('/account/security/totp/manage', 'POST', { ...stepUp, action: 'totp-disable' }, uid)).statusCode, 409)
    await fresh.json('/account/password', 'POST', { ...stepUp, newSecret }, uid)
    assert.equal((await fresh.request('/account/password', 'POST', { ...stepUp, newSecret: secret }, uid)).statusCode, 409)
    const status = await fresh.json('/account/security', 'GET', undefined, uid)
    assert.equal(status.totp, true)
    assert.equal(status.recoveryCreatedAt, null)
  } finally {
    await app.close()
    if (previous === undefined) delete process.env.TOTP_ENCRYPTION_KEY
    else process.env.TOTP_ENCRYPTION_KEY = previous
  }
})

test('cold recovery requires confirmed activation, survives recovery, and atomically replaces or revokes the key', async () => {
  const previous = process.env.TOTP_ENCRYPTION_KEY
  process.env.TOTP_ENCRYPTION_KEY = randomBytes(32).toString('hex')
  const { app, db, browser } = await setup()
  try {
    const primary = browser()
    const recover = browser()
    const username = 'Recoverable'
    const { user } = await primary.json('/auth/register', 'POST', { username, secret, remember: true })
    const uid = user.id
    const prepare = async (action: 'recovery-add' | 'recovery-replace', password: string, code?: string) => {
      const { proof } = await primary.json('/account/security/verify/password', 'POST', { action, secret: password, code }, uid)
      return { proof, action, ...await primary.json('/account/security/recovery/options', 'POST', { proof, action }, uid) }
    }
    const initial = await prepare('recovery-add', secret)
    const confirmed = ({ recovery, ...rest }: typeof initial) => ({ ...rest, saved: true })
    const start = (recovery: string) => recover.request('/auth/recovery/start', 'POST', { username, recovery })
    assert.equal((await start(initial.recovery)).statusCode, 403)
    assert.equal((await primary.request('/account/security/recovery/confirm', 'POST', { ...confirmed(initial), saved: false }, uid)).statusCode, 400)
    await primary.json('/account/security/recovery/confirm', 'POST', confirmed(initial), uid)
    assert.equal(db.prepare('SELECT 1 FROM account_recovery WHERE hash=?').get(digest(initial.recovery)), undefined)
    const status = await primary.json('/account/security', 'GET', undefined, uid)
    assert.equal(typeof status.recoveryCreatedAt, 'number')
    assert.equal(status.recovery, undefined)

    const pending = await prepare('recovery-replace', secret)
    assert.equal((await start(pending.recovery)).statusCode, 403)
    const r = await start(initial.recovery)
    assert.equal(r.statusCode, 200, r.body)
    const { ticket } = r.json()
    const oldToken = await primary.json('/account/tokens', 'POST', { name: 'old-calendar', scope: 'calendar', until: null }, uid)
    const newTotp = await recover.json('/auth/recovery/totp', 'POST', { ticket })
    const wrong = await recover.request('/auth/recovery/finish', 'POST', { ticket, newSecret, totp: 'replace' })
    assert.equal(wrong.statusCode, 400)
    assert.equal((await primary.json('/auth/state')).user.id, uid)
    const code = new TOTP({ secret: Secret.fromBase32(newTotp.secret) }).generate()
    const success = await recover.json('/auth/recovery/finish', 'POST', {
      ticket, newSecret, totp: 'replace', enrollment: { setup: newTotp.setup, code },
    })
    assert.equal(success.codes.length, 10)
    assert.equal(success.user, undefined)
    assert.equal((await recover.request('/auth/recovery/finish', 'POST', { ticket, newSecret, totp: 'disable' })).statusCode, 409)
    assert.equal((await primary.request('/account/security', 'GET', undefined, uid)).statusCode, 401)
    assert.equal((await primary.request('/auth/resume', 'POST', { id: uid })).statusCode, 401)
    assert.equal((await primary.request('/calendar.ics?token=' + oldToken.token)).statusCode, 401)
    assert.equal((await start(initial.recovery)).statusCode, 200)
    const login = await primary.json('/auth/login', 'POST', { username, secret: newSecret })
    await primary.json('/auth/login/totp', 'POST', { ticket: login.ticket, code: success.codes[0] })

    const replacement = await prepare('recovery-replace', newSecret, success.codes[1])
    const outdated = (await start(initial.recovery)).json()
    assert.equal((await start(replacement.recovery)).statusCode, 403)
    await primary.json('/account/security/recovery/confirm', 'POST', confirmed(replacement), uid)
    assert.equal((await recover.request('/auth/recovery/finish', 'POST', { ...outdated, newSecret, totp: 'disable' })).statusCode, 409)
    assert.equal((await start(initial.recovery)).statusCode, 403)
    assert.equal((await start(replacement.recovery)).statusCode, 200)
    const revoke = await primary.json('/account/security/verify/password', 'POST', {
      action: 'recovery-revoke', secret: newSecret, code: success.codes[2],
    }, uid)
    await primary.json('/account/security/recovery', 'DELETE', revoke, uid)
    assert.equal((await start(replacement.recovery)).statusCode, 403)
  } finally {
    await app.close()
    if (previous === undefined) delete process.env.TOTP_ENCRYPTION_KEY
    else process.env.TOTP_ENCRYPTION_KEY = previous
  }
})

test('migration discards v11 recovery verifiers and preserves existing password login', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mintodo-auth-migrate-'))
  const file = join(dir, 'legacy.sqlite')
  try {
    const db = openStore(file)
    try {
      db.exec(`
        DROP TABLE auth_flows;
        DROP TABLE account_backup_codes;
        DROP TABLE account_passkeys;
        DROP TABLE account_totp;
        DROP TABLE account_recovery;
        ALTER TABLE users DROP COLUMN security_version;
        ALTER TABLE users ADD COLUMN recovery TEXT NOT NULL DEFAULT '';
        PRAGMA user_version=11;
      `)
      db.prepare('INSERT INTO users(id,username,role,password,recovery) VALUES(?,?,?,?,?)')
        .run('test-legacy', 'Legacy', 'admin', await hash(secret), digest('prior-recovery'))
    } finally {
      db.close()
    }
    const { app, browser, db: migrated } = await setup(file)
    try {
      const client = browser()
      assert.equal((await client.request('/auth/recover', 'POST', { username: 'Legacy', recovery: 'prior-recovery', secret })).statusCode, 426)
      assert.equal((await client.request('/auth/recovery/start', 'POST', { username: 'Legacy', recovery: 'prior-recovery' })).statusCode, 403)
      assert.equal((await client.json('/auth/login', 'POST', { username: 'Legacy', secret })).user.username, 'Legacy')
      assert.equal((await client.json('/account/security', 'GET', undefined, 'test-legacy')).recoveryCreatedAt, null)
      assert.equal(migrated.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='recovery'").get(), undefined)
    } finally {
      await app.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('migration keeps existing passkeys and starts their usage history without a timestamp', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mintodo-passkey-migrate-'))
  const file = join(dir, 'legacy.sqlite')
  try {
    const db = openStore(file)
    const createdAt = Date.now() - 86_400_000
    try {
      db.exec('ALTER TABLE account_passkeys DROP COLUMN last_used_at; PRAGMA user_version=12;')
      db.prepare('INSERT INTO users(id,username,role,password) VALUES(?,?,?,?)')
        .run('test-legacy', 'Legacy', 'admin', await hash(secret))
      db.prepare('INSERT INTO account_passkeys VALUES(?,?,?,?,?,?,?,?)')
        .run('test-key', 'test-legacy', 'localhost', '旧通行密钥', Uint8Array.of(1), 4, '[]', createdAt)
    } finally {
      db.close()
    }

    const { app, browser } = await setup(file)
    try {
      const client = browser()
      const { user } = await client.json('/auth/login', 'POST', { username: 'Legacy', secret })
      const status = await client.json('/account/security', 'GET', undefined, user.id)
      assert.deepEqual(status.passkeys, [{ id: 'test-key', name: '旧通行密钥', createdAt, lastUsedAt: null }])
    } finally {
      await app.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
