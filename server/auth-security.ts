import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server'
import type {
  AuthenticationResponseJSON, AuthenticatorTransport, RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { Secret, TOTP } from 'otpauth'
import { z } from 'zod'
import { DomainError } from '../shared/model.ts'
import {
  AUTH_VERSION, actionSchema, factorSchema, otpSchema, secretSchema, ticketSchema, usernameSchema,
  type SecurityAction,
} from '../shared/security.ts'
import { digest, equalHash, hash, matches, token } from './auth-secrets.ts'
import { atomic, type DB } from './store.ts'

type Account = { id: string; username: string; password: string; security_version: number }
type Flow = { uid: string | null; version: number | null; payload: string }
type Credential = {
  id: string; uid: string; rp_id: string; public_key: Uint8Array; counter: number; transports: string
}
type SecurityOptions = {
  requireUser: (r: FastifyRequest) => { id: string; device: string }
  signIn: (r: FastifyRequest, p: FastifyReply, uid: string, remember: boolean) => unknown
  onSessionRevocation?: (uid: string) => void
}

const limit = { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } }
const minutes = (n: number) => n * 60_000
const passkeyName = z.string().trim().min(1).max(64)
const verifySetup = z.object({ setup: ticketSchema, code: otpSchema })
const proofSchema = z.object({ proof: ticketSchema })
const recoveryError = () => new DomainError('账号或恢复密钥无效', 403)
const expired = () => new DomainError('验证已过期，请重新开始', 409)
const badFactor = () => new DomainError('验证码或备用码无效，或已使用', 403)

function encryptionKey() {
  const value = process.env.TOTP_ENCRYPTION_KEY ?? ''
  return /^[a-f0-9]{64}$/i.test(value) ? Buffer.from(value, 'hex') : null
}
function requireEncryptionKey() {
  const key = encryptionKey()
  if (!key) throw new DomainError('服务器尚未配置两步验证密钥', 409)
  return key
}
function seal(uid: string, secret: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', requireEncryptionKey(), iv).setAAD(Buffer.from(uid))
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
}
function open(uid: string, secret: string) {
  const key = requireEncryptionKey()
  const data = Buffer.from(secret, 'base64url')
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
    decipher.setAAD(Buffer.from(uid)).setAuthTag(data.subarray(12, 28))
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
  } catch {
    throw new DomainError('服务器无法读取两步验证密钥，请使用备用码或其他登录方式', 409)
  }
}
function authenticator(username: string, secret: Secret) {
  return new TOTP({ issuer: 'MinTODO', label: username, secret, algorithm: 'SHA1', digits: 6, period: 30 })
}
function otpStep(uid: string, secret: string, code: string) {
  const timestamp = Date.now()
  const totp = authenticator(uid, Secret.fromBase32(open(uid, secret)))
  const delta = totp.validate({ token: code, timestamp, window: 1 })
  if (delta === null) throw badFactor()
  return Math.floor(timestamp / 30_000) + delta
}
function relyingParty(r: FastifyRequest) {
  const url = URL.parse(r.protocol + '://' + r.host)
  if (!url || isIP(url.hostname.replace(/^\[|\]$/g, '')) ||
      (url.protocol !== 'https:' && url.hostname !== 'localhost')) return null
  return { origin: url.origin, rpID: url.hostname }
}
function requireRelyingParty(r: FastifyRequest) {
  const rp = relyingParty(r)
  if (!rp) throw new DomainError('通行密钥需要 HTTPS 域名或 localhost', 400)
  return rp
}
function credentialResponse<T>(value: unknown): T {
  return z.object({ id: z.string().min(1).max(2048) }).passthrough().parse(value) as T
}

export function securityRoutes(app: FastifyInstance, db: DB, options: SecurityOptions) {
  const { requireUser, signIn, onSessionRevocation } = options
  const attempts = new Map<string, { count: number; expires: number }>()

  function limitAccount(kind: string, account: string) {
    const now = Date.now()
    const key = kind + ':' + account.toLowerCase()
    let entry = attempts.get(key)
    if (!entry || entry.expires <= now) {
      if (attempts.size >= 4096) {
        for (const [id, row] of attempts) {
          if (row.expires <= now) attempts.delete(id)
        }
        if (attempts.size >= 4096) attempts.delete(attempts.keys().next().value!)
      }
      entry = { count: 0, expires: now + minutes(5) }
      attempts.set(key, entry)
    }
    if (++entry.count > 10) throw new DomainError('尝试过于频繁，请稍后再试', 429)
    return () => attempts.delete(key)
  }

  function findAccount(key: string, byUsername = false) {
    return db.prepare(byUsername
      ? 'SELECT id,username,password,security_version FROM users WHERE username=? AND disabled=0'
      : 'SELECT id,username,password,security_version FROM users WHERE id=? AND disabled=0'
    ).get(key) as Account | undefined
  }
  function account(uid: string) {
    const row = findAccount(uid)
    if (!row) throw expired()
    return row
  }
  function totpRecord(uid: string) {
    return db.prepare('SELECT secret,last_step FROM account_totp WHERE uid=?')
      .get(uid) as { secret: string; last_step: number } | undefined
  }
  function backupHash(uid: string, code: string) {
    return digest(uid + ':' + code.replaceAll('-', '').toLowerCase())
  }
  function generateBackupCodes(uid: string) {
    db.prepare('DELETE FROM account_backup_codes WHERE uid=?').run(uid)
    const insert = db.prepare('INSERT INTO account_backup_codes(uid,hash) VALUES(?,?)')
    return Array.from({ length: 10 }, () => {
      const code = randomBytes(10).toString('hex').match(/.{5}/g)!.join('-')
      insert.run(uid, backupHash(uid, code))
      return code
    })
  }
  function verifyFactor(uid: string, record: NonNullable<ReturnType<typeof totpRecord>>, code?: string) {
    if (!code) throw badFactor()
    if (/^\d{6}$/.test(code)) {
      const step = otpStep(uid, record.secret, code)
      if (step <= record.last_step) throw badFactor()
      db.prepare('UPDATE account_totp SET last_step=? WHERE uid=?').run(step, uid)
    } else if (!db.prepare('DELETE FROM account_backup_codes WHERE uid=? AND hash=?')
      .run(uid, backupHash(uid, code)).changes) {
      throw badFactor()
    }
  }

  function browserBinding(r: FastifyRequest, p?: FastifyReply) {
    let value = r.cookies.mt_auth
    if (!value && p) {
      value = token()
      p.setCookie('mt_auth', value, {
        path: '/', httpOnly: true, sameSite: 'strict', secure: r.protocol === 'https', maxAge: 900,
      })
    }
    if (!value) throw expired()
    return digest(value)
  }
  function sessionBinding(r: FastifyRequest) {
    return digest(r.cookies.mt_session ?? '')
  }
  function issue(binding: string, kind: string, owner: Account | null, payload: object, ttl = 5) {
    const value = token()
    db.prepare('DELETE FROM auth_flows WHERE expires<=?').run(Date.now())
    db.prepare('INSERT INTO auth_flows VALUES(?,?,?,?,?,?,?)')
      .run(digest(value), kind, owner?.id ?? null, owner?.security_version ?? null, binding,
        Date.now() + minutes(ttl), JSON.stringify(payload))
    return value
  }
  function read<T>(binding: string, kind: string, value: string, uid?: string) {
    const flow = db.prepare('SELECT uid,version,payload FROM auth_flows WHERE hash=? AND kind=? AND binding=? AND expires>?')
      .get(digest(value), kind, binding, Date.now()) as Flow | undefined
    if (!flow || (uid !== undefined && flow.uid !== uid) ||
        (flow.uid !== null && account(flow.uid).security_version !== flow.version)) throw expired()
    return { uid: flow.uid, payload: JSON.parse(flow.payload) as T }
  }
  function consume(value: string) {
    db.prepare('DELETE FROM auth_flows WHERE hash=?').run(digest(value))
  }
  function changed(uid: string) {
    db.prepare('UPDATE users SET security_version=security_version+1 WHERE id=?').run(uid)
    db.prepare('DELETE FROM auth_flows WHERE uid=?').run(uid)
  }
  function authorize(r: FastifyRequest, uid: string, action: SecurityAction, proof: string, target?: string) {
    const { payload } = read<{ method: 'password' | 'passkey'; target?: string }>(
      sessionBinding(r), 'proof:' + action, proof, uid,
    )
    if (payload.target !== target) throw expired()
    return payload.method
  }
  function consumeProof(r: FastifyRequest, uid: string, action: SecurityAction, proof: string, target?: string) {
    const method = authorize(r, uid, action, proof, target)
    consume(proof)
    return method
  }
  function proofTarget(action: SecurityAction, target?: string) {
    if ((action === 'admin-delete' || action === 'passkey-revoke') !== Boolean(target))
      throw new DomainError('验证目标无效', 400)
  }
  function passkeys(uid: string, rpID: string) {
    return db.prepare('SELECT id,transports FROM account_passkeys WHERE uid=? AND rp_id=?')
      .all(uid, rpID).map(row => ({
        id: String(row.id), transports: JSON.parse(String(row.transports)) as AuthenticatorTransport[],
      }))
  }
  function revokeSessions(uid: string, except = '') {
    db.prepare('DELETE FROM sessions WHERE device IN (SELECT id FROM devices WHERE uid=? AND id<>?)').run(uid, except)
    db.prepare('DELETE FROM subscriptions WHERE device IN (SELECT id FROM devices WHERE uid=? AND id<>?)').run(uid, except)
    db.prepare('UPDATE devices SET until=0, logged_out_at=COALESCE(logged_out_at, ?) WHERE uid=? AND id<>?')
      .run(Date.now(), uid, except)
  }
  function replaceTotp(uid: string, setup: { secret: string; step: number } | null) {
    db.prepare('DELETE FROM account_totp WHERE uid=?').run(uid)
    db.prepare('DELETE FROM account_backup_codes WHERE uid=?').run(uid)
    if (!setup) return undefined
    db.prepare('INSERT INTO account_totp VALUES(?,?,?)').run(uid, setup.secret, setup.step)
    return generateBackupCodes(uid)
  }
  function prepareTotp(binding: string, uid: string, parent: string) {
    const owner = account(uid)
    const secret = new Secret({ size: 20 })
    const uri = authenticator(owner.username, secret).toString()
    const setup = issue(binding, 'totp-setup', owner, { secret: seal(uid, secret.base32), parent: digest(parent) })
    return { secret: secret.base32, uri, setup }
  }
  function confirmedTotp(binding: string, uid: string, parent: string, input: z.infer<typeof verifySetup>) {
    const { payload } = read<{ secret: string; parent: string }>(binding, 'totp-setup', input.setup, uid)
    if (payload.parent !== digest(parent)) throw expired()
    return { secret: payload.secret, step: otpStep(uid, payload.secret, input.code) }
  }
  function passwordLogin(r: FastifyRequest, p: FastifyReply, uid: string, remember: boolean) {
    if (!totpRecord(uid)) return { user: signIn(r, p, uid, remember) }
    if (r.headers['x-mintodo-auth'] !== AUTH_VERSION)
      throw new DomainError('请刷新页面以使用两步验证', 426)
    return { ticket: issue(browserBinding(r, p), 'login-totp', account(uid), { remember }) }
  }

  app.post('/api/auth/login/totp', limit, async (r, p) => {
    const { ticket, code } = z.object({ ticket: ticketSchema, code: factorSchema }).parse(r.body)
    return atomic(db, () => {
      const flow = read<{ remember: boolean }>(browserBinding(r), 'login-totp', ticket)
      const uid = flow.uid!
      const clear = limitAccount('factor', uid)
      const record = totpRecord(uid)
      if (!record) throw expired()
      verifyFactor(uid, record, code)
      consume(ticket)
      clear()
      return { user: signIn(r, p, uid, flow.payload.remember) }
    })
  })

  app.get('/api/account/security', async r => {
    const { id } = requireUser(r)
    const rp = relyingParty(r)
    return {
      totp: Boolean(totpRecord(id)),
      totpAvailable: Boolean(encryptionKey()),
      passkeys: db.prepare(`
        SELECT id, name, created_at AS createdAt, last_used_at AS lastUsedAt
        FROM account_passkeys WHERE uid=? ORDER BY created_at, id
      `).all(id),
      passkeyAvailable: Boolean(rp),
      passkeyHere: Boolean(rp && passkeys(id, rp.rpID).length),
      recoveryCreatedAt: db.prepare('SELECT created_at FROM account_recovery WHERE uid=?').get(id)?.created_at ?? null,
    }
  })

  const actionInput = z.object({ action: actionSchema, target: z.string().min(1).max(2048).optional() })
  app.post('/api/account/security/verify/password', limit, async r => {
    const { id } = requireUser(r)
    const input = actionInput.extend({ secret: secretSchema, code: factorSchema.optional() }).parse(r.body)
    proofTarget(input.action, input.target)
    const user = account(id)
    const clear = limitAccount('password-reauth', id)
    if (!(await matches(input.secret, user.password))) throw new DomainError('当前密码不正确', 403)
    return atomic(db, () => {
      if (requireUser(r).id !== id || account(id).security_version !== user.security_version) throw expired()
      const record = totpRecord(id)
      if (record && input.action === 'totp-enable') throw expired()
      if (record) verifyFactor(id, record, input.code)
      clear()
      return { proof: issue(sessionBinding(r), 'proof:' + input.action, user, { method: 'password', target: input.target }) }
    })
  })

  type Assertion = { challenge: string; origin: string; rpID: string; action?: SecurityAction; target?: string; remember?: boolean }
  async function assertionOptions(r: FastifyRequest, p: FastifyReply, input: Omit<Assertion, 'origin' | 'rpID' | 'challenge'>) {
    const rp = requireRelyingParty(r)
    const owner = input.action ? account(requireUser(r).id) : null
    const allowCredentials = owner ? passkeys(owner.id, rp.rpID) : undefined
    if (owner && !allowCredentials?.length) throw new DomainError('此访问地址没有可用的通行密钥', 409)
    const result = await generateAuthenticationOptions({ rpID: rp.rpID, allowCredentials, userVerification: 'required' })
    const ticket = issue(owner ? sessionBinding(r) : browserBinding(r, p), 'assertion', owner,
      { ...rp, ...input, challenge: result.challenge })
    return { options: result, ticket }
  }
  async function finishAssertion(r: FastifyRequest, p: FastifyReply, authenticated: boolean) {
    const input = z.object({ ticket: ticketSchema, response: z.unknown() }).parse(r.body)
    const owner = authenticated ? requireUser(r).id : undefined
    const binding = authenticated ? sessionBinding(r) : browserBinding(r)
    const { payload } = read<Assertion>(binding, 'assertion', input.ticket, owner)
    if (Boolean(payload.action) !== authenticated) throw expired()
    const rp = requireRelyingParty(r)
    if (rp.origin !== payload.origin || rp.rpID !== payload.rpID) throw expired()
    const response = credentialResponse<AuthenticationResponseJSON>(input.response)
    const key = db.prepare('SELECT * FROM account_passkeys WHERE id=? AND rp_id=?').get(response.id, rp.rpID) as Credential | undefined
    const user = key && findAccount(key.uid)
    const handle = response.response?.userHandle
    const validHandle = key && handle === Buffer.from(key.uid).toString('base64url')
    const inactive = !key || !user || (owner ? owner !== key.uid : !validHandle)
    if (inactive || (handle && !validHandle)) throw new DomainError('通行密钥无效或已撤销', 403)
    const result = await verifyAuthenticationResponse({
      response, expectedChallenge: payload.challenge, expectedOrigin: rp.origin, expectedRPID: rp.rpID,
      credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter },
      requireUserVerification: true,
    }).catch(() => null)
    if (!result?.verified) throw new DomainError('通行密钥验证失败，请重试', 403)
    return atomic(db, () => {
      if (authenticated && requireUser(r).id !== key.uid) throw expired()
      read<Assertion>(binding, 'assertion', input.ticket, owner)
      if (account(key.uid).security_version !== user.security_version) throw expired()
      const updated = db.prepare('UPDATE account_passkeys SET counter=?, last_used_at=? WHERE id=? AND counter=?')
        .run(result.authenticationInfo.newCounter, Date.now(), key.id, key.counter)
      if (!updated.changes) throw expired()
      consume(input.ticket)
      if (payload.action) {
        if (payload.action === 'totp-enable' && totpRecord(key.uid)) throw expired()
        return { proof: issue(binding, 'proof:' + payload.action, user, { method: 'passkey', target: payload.target }) }
      }
      return { user: signIn(r, p, key.uid, Boolean(payload.remember)) }
    })
  }
  app.post('/api/auth/passkeys/options', limit, async (r, p) => {
    const { remember } = z.object({ remember: z.boolean().default(false) }).parse(r.body ?? {})
    return assertionOptions(r, p, { remember })
  })
  app.post('/api/auth/passkeys/verify', limit, async (r, p) => finishAssertion(r, p, false))
  app.post('/api/account/security/verify/passkey/options', limit, async (r, p) => {
    const input = actionInput.parse(r.body)
    proofTarget(input.action, input.target)
    return assertionOptions(r, p, input)
  })
  app.post('/api/account/security/verify/passkey/finish', limit, async (r, p) => finishAssertion(r, p, true))

  app.post('/api/account/password', limit, async r => {
    const { id, device } = requireUser(r)
    const input = proofSchema.extend({
      newSecret: secretSchema, totp: z.enum(['keep', 'replace', 'disable']).default('keep'),
      enrollment: verifySetup.optional(), revokeOtherDevices: z.boolean().default(false),
    }).parse(r.body)
    authorize(r, id, 'password', input.proof)
    const clear = input.totp === 'replace' ? limitAccount('factor', id) : undefined
    const nextHash = await hash(input.newSecret)
    const result = atomic(db, () => {
      if (requireUser(r).id !== id) throw expired()
      const method = consumeProof(r, id, 'password', input.proof)
      if (input.totp !== 'keep' && method !== 'passkey') throw new DomainError('此操作需要通行密钥验证', 403)
      const setup = input.totp === 'replace' && input.enrollment
        ? confirmedTotp(sessionBinding(r), id, input.proof, input.enrollment)
        : null
      if (input.totp === 'replace' && !setup) throw new DomainError('请先验证新验证器', 400)
      const newlyEnabled = setup && !totpRecord(id)
      const codes = input.totp === 'keep' ? undefined : replaceTotp(id, setup)
      if (newlyEnabled) db.prepare('UPDATE devices SET until=0 WHERE uid=?').run(id)
      db.prepare('UPDATE users SET password=? WHERE id=?').run(nextHash, id)
      if (input.revokeOtherDevices) revokeSessions(id, device)
      changed(id)
      clear?.()
      return { ok: true, codes }
    })
    if (input.revokeOtherDevices) onSessionRevocation?.(id)
    return result
  })

  const totpSetupAction = z.enum(['totp-enable', 'totp-replace', 'password'])
  app.post('/api/account/security/totp/setup', limit, async r => {
    const { id } = requireUser(r)
    const { action, proof } = proofSchema.extend({ action: totpSetupAction }).parse(r.body)
    if (authorize(r, id, action, proof) !== 'passkey' && action === 'password')
      throw new DomainError('此操作需要通行密钥验证', 403)
    return prepareTotp(sessionBinding(r), id, proof)
  })
  app.post('/api/account/security/totp/confirm', limit, async r => {
    const { id } = requireUser(r)
    const input = verifySetup.extend({ proof: ticketSchema, action: z.enum(['totp-enable', 'totp-replace']) }).parse(r.body)
    const clear = limitAccount('factor', id)
    return atomic(db, () => {
      consumeProof(r, id, input.action, input.proof)
      const enabled = Boolean(totpRecord(id))
      if ((input.action === 'totp-replace') !== enabled) throw expired()
      const codes = replaceTotp(id, confirmedTotp(sessionBinding(r), id, input.proof, input))
      if (!enabled) db.prepare('UPDATE devices SET until=0 WHERE uid=?').run(id)
      changed(id)
      clear()
      return { codes }
    })
  })
  app.post('/api/account/security/totp/manage', limit, async r => {
    const { id } = requireUser(r)
    const { action, proof } = proofSchema.extend({ action: z.enum(['totp-disable', 'totp-backup']) }).parse(r.body)
    return atomic(db, () => {
      consumeProof(r, id, action, proof)
      if (!totpRecord(id)) throw expired()
      const codes = action === 'totp-backup' ? generateBackupCodes(id) : replaceTotp(id, null)
      changed(id)
      return { ok: true, codes }
    })
  })

  app.post('/api/account/security/passkeys/options', limit, async r => {
    const { id } = requireUser(r)
    const { proof } = proofSchema.parse(r.body)
    authorize(r, id, 'passkey-add', proof)
    const rp = requireRelyingParty(r)
    const user = account(id)
    const result = await generateRegistrationOptions({
      rpName: 'MinTODO', rpID: rp.rpID, userName: user.username, userID: Buffer.from(id),
      attestationType: 'none', excludeCredentials: passkeys(id, rp.rpID),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    })
    authorize(r, id, 'passkey-add', proof)
    const ticket = issue(sessionBinding(r), 'registration', user, { ...rp, challenge: result.challenge, parent: digest(proof) })
    return { options: result, ticket }
  })
  app.post('/api/account/security/passkeys/finish', limit, async r => {
    const { id } = requireUser(r)
    const input = proofSchema.extend({ ticket: ticketSchema, name: passkeyName, response: z.unknown() }).parse(r.body)
    authorize(r, id, 'passkey-add', input.proof)
    const binding = sessionBinding(r)
    const { payload } = read<Assertion & { parent: string }>(binding, 'registration', input.ticket, id)
    const rp = requireRelyingParty(r)
    if (rp.origin !== payload.origin || rp.rpID !== payload.rpID || payload.parent !== digest(input.proof)) throw expired()
    const response = credentialResponse<RegistrationResponseJSON>(input.response)
    const result = await verifyRegistrationResponse({
      response, expectedChallenge: payload.challenge, expectedOrigin: rp.origin, expectedRPID: rp.rpID,
      requireUserVerification: true,
    }).catch(() => null)
    if (!result?.verified || !result.registrationInfo) throw new DomainError('无法验证该通行密钥', 403)
    const key = result.registrationInfo.credential
    return atomic(db, () => {
      if (requireUser(r).id !== id) throw expired()
      read(binding, 'registration', input.ticket, id)
      consumeProof(r, id, 'passkey-add', input.proof)
      const inserted = db.prepare(`
        INSERT OR IGNORE INTO account_passkeys (id, uid, rp_id, name, public_key, counter, transports, created_at)
        VALUES (?,?,?,?,?,?,?,?)
      `)
        .run(key.id, id, rp.rpID, input.name, key.publicKey, key.counter, JSON.stringify(key.transports ?? []), Date.now())
      if (!inserted.changes) throw new DomainError('该通行密钥已经绑定', 409)
      changed(id)
      return { ok: true }
    })
  })
  const keyId = z.object({ key: z.string().min(1).max(2048) })
  app.patch('/api/account/security/passkeys/:key', limit, async r => {
    const { id } = requireUser(r)
    const { key } = keyId.parse(r.params)
    const { name } = z.object({ name: passkeyName }).parse(r.body)
    if (!db.prepare('UPDATE account_passkeys SET name=? WHERE id=? AND uid=?').run(name, key, id).changes)
      throw new DomainError('该通行密钥已撤销', 404)
    return { ok: true }
  })
  app.delete('/api/account/security/passkeys/:key', limit, async r => {
    const { id } = requireUser(r)
    const { key } = keyId.parse(r.params)
    const { proof } = proofSchema.parse(r.body)
    return atomic(db, () => {
      consumeProof(r, id, 'passkey-revoke', proof, key)
      db.prepare('DELETE FROM account_passkeys WHERE id=? AND uid=?').run(key, id)
      changed(id)
      return { ok: true }
    })
  })

  const recoveryAction = z.enum(['recovery-add', 'recovery-replace'])
  app.post('/api/account/security/recovery/options', limit, async r => {
    const { id } = requireUser(r)
    const { action, proof } = proofSchema.extend({ action: recoveryAction }).parse(r.body)
    authorize(r, id, action, proof)
    const recovery = token()
    const salt = token()
    const setup = issue(sessionBinding(r), action, account(id), { salt, hash: digest(salt + ':' + recovery), parent: digest(proof) })
    return { recovery, setup }
  })
  app.post('/api/account/security/recovery/confirm', limit, async r => {
    const { id } = requireUser(r)
    const { action, proof, setup } = proofSchema.extend({
      action: recoveryAction, setup: ticketSchema, saved: z.literal(true),
    }).parse(r.body)
    return atomic(db, () => {
      consumeProof(r, id, action, proof)
      const { payload } = read<{ salt: string; hash: string; parent: string }>(sessionBinding(r), action, setup, id)
      const enabled = Boolean(db.prepare('SELECT 1 FROM account_recovery WHERE uid=?').get(id))
      if (payload.parent !== digest(proof) || (action === 'recovery-replace') !== enabled) throw expired()
      db.prepare('INSERT OR REPLACE INTO account_recovery VALUES(?,?,?,?)')
        .run(id, payload.salt, payload.hash, Date.now())
      changed(id)
      return { ok: true }
    })
  })
  app.delete('/api/account/security/recovery', limit, async r => {
    const { id } = requireUser(r)
    const { proof } = proofSchema.parse(r.body)
    return atomic(db, () => {
      consumeProof(r, id, 'recovery-revoke', proof)
      db.prepare('DELETE FROM account_recovery WHERE uid=?').run(id)
      changed(id)
      return { ok: true }
    })
  })

  app.post('/api/auth/recovery/start', limit, async (r, p) => {
    const { username, recovery } = z.object({ username: usernameSchema, recovery: z.string().trim().max(200) }).parse(r.body)
    const user = findAccount(username, true)
    const clear = limitAccount('recovery', user?.id ?? username)
    const row = db.prepare('SELECT salt,hash FROM account_recovery WHERE uid=?')
      .get(user?.id ?? '') as { salt: string; hash: string } | undefined
    const valid = equalHash(digest((row?.salt ?? '0'.repeat(43)) + ':' + recovery), row?.hash ?? '0'.repeat(64))
    if (!valid || !row || !user) throw recoveryError()
    clear()
    return {
      ticket: issue(browserBinding(r, p), 'recovery', user, {}, 10),
      username: user.username, totpAvailable: Boolean(encryptionKey()),
    }
  })
  app.post('/api/auth/recovery/totp', limit, async r => {
    const { ticket } = z.object({ ticket: ticketSchema }).parse(r.body)
    const binding = browserBinding(r)
    const { uid } = read(binding, 'recovery', ticket)
    return prepareTotp(binding, uid!, ticket)
  })
  app.post('/api/auth/recovery/finish', limit, async (r, p) => {
    const input = z.object({
      ticket: ticketSchema, newSecret: secretSchema, totp: z.enum(['disable', 'replace']), enrollment: verifySetup.optional(),
    }).parse(r.body)
    const binding = browserBinding(r)
    const { uid } = read(binding, 'recovery', input.ticket)
    const clear = limitAccount('recovery-finish', uid!)
    const nextHash = await hash(input.newSecret)
    const result = atomic(db, () => {
      read(binding, 'recovery', input.ticket, uid!)
      const setup = input.totp === 'replace' && input.enrollment
        ? confirmedTotp(binding, uid!, input.ticket, input.enrollment) : null
      if (input.totp === 'replace' && !setup) throw new DomainError('请先验证新验证器', 400)
      const clearSession = Boolean(db.prepare(
        'SELECT 1 FROM sessions s JOIN devices d ON d.id=s.device WHERE s.hash=? AND d.uid=?',
      ).get(sessionBinding(r), uid!))
      const codes = replaceTotp(uid!, setup)
      db.prepare('UPDATE users SET password=? WHERE id=?').run(nextHash, uid!)
      db.prepare('DELETE FROM account_passkeys WHERE uid=?').run(uid!)
      db.prepare('DELETE FROM tokens WHERE uid=?').run(uid!)
      revokeSessions(uid!)
      changed(uid!)
      clear()
      return { codes, clearSession }
    })
    if (result.clearSession) p.clearCookie('mt_session', { path: '/', secure: r.protocol === 'https' })
    onSessionRevocation?.(uid!)
    return { ok: true, codes: result.codes }
  })

  return { passwordLogin, consumeProof, changed }
}
