import test from 'node:test'
import assert from 'node:assert/strict'
import type { FastifyBaseLogger } from 'fastify'
import { createApp } from '../server/app.ts'
import { createLogger, redactUrl, requestId } from '../server/log.ts'

function memorySink() {
  const lines: string[] = []
  return {
    lines,
    write(chunk: string) {
      for (const line of chunk.split('\n')) {
        if (line.trim()) lines.push(line)
      }
    },
  }
}

test('logger supports pretty and json formats with secret redaction', () => {
  const prettyOut = memorySink()
  const prettyLog = createLogger(
    { LOG_LEVEL: 'debug', LOG_FORMAT: 'pretty', NO_COLOR: '1' },
    prettyOut,
  )
  prettyLog.info({ module: 'store', schema: 10 }, 'database ready')
  prettyLog.error({ err: new Error('disk full'), token: 'mt_top_secret' }, 'write failed')

  assert.equal(prettyOut.lines.length >= 3, true)
  assert.match(prettyOut.lines[0], /INFO\s+\[store\] database ready schema=10/)
  assert.match(prettyOut.lines[1], /ERROR write failed token=\[redacted\] err="Error: disk full"/)
  assert.equal(prettyOut.lines.some((l) => l.includes('mt_top_secret')), false)

  const jsonOut = memorySink()
  const jsonLog = createLogger({ LOG_LEVEL: 'info', LOG_FORMAT: 'json' }, jsonOut)
  jsonLog.debug('ignored debug')
  jsonLog.warn({ headers: { authorization: 'Bearer mt_abc', cookie: 'mt_session=xyz' } }, 'auth check')

  assert.equal(jsonOut.lines.length, 1)
  const record = JSON.parse(jsonOut.lines[0])
  assert.equal(record.level, 'warn')
  assert.equal(record.msg, 'auth check')
  assert.equal(record.headers.authorization, '[redacted]')
  assert.equal(record.headers.cookie, '[redacted]')

  assert.equal(redactUrl('/api/calendar.ics?token=mt_12345&foo=1'), '/api/calendar.ics?token=[redacted]&foo=1')
  assert.equal(requestId({ headers: { 'x-request-id': 'nginx-req-42' } }), 'nginx-req-42')
  assert.match(requestId({ headers: { 'x-request-id': 'bad id with spaces' } }), /^[0-9a-f]{8}$/)
})

test('request logging emits X-Request-Id, diagnostic metadata and redacts query tokens', async () => {
  const sink = memorySink()
  const log = createLogger({ LOG_LEVEL: 'info', LOG_FORMAT: 'json' }, sink) as unknown as FastifyBaseLogger
  const { app } = await createApp(':memory:', false, undefined, log)
  try {
    // Health check is quiet at info level
    const countBeforeHealth = sink.lines.length
    const health = await app.inject({ method: 'GET', url: '/api/health' })
    assert.equal(health.statusCode, 200)
    assert.ok(health.headers['x-request-id'])
    assert.equal(sink.lines.length, countBeforeHealth)

    // Proxy X-Request-Id propagation + 426 protocol mismatch diagnostic fields
    const outdated = await app.inject({
      method: 'GET',
      url: '/api/sync',
      headers: { 'x-request-id': 'proxy-req-1', 'x-mintodo-protocol': '0' },
    })
    assert.equal(outdated.statusCode, 426)
    assert.equal(outdated.headers['x-request-id'], 'proxy-req-1')
    const syncEntry = JSON.parse(sink.lines.at(-1)!)
    assert.equal(syncEntry.reqId, 'proxy-req-1')
    assert.equal(syncEntry.status, 426)
    assert.equal(syncEntry.protocol, '0')
    assert.ok(syncEntry.reason)

    // Reverse-proxy Origin mismatch logs expected vs actual origin
    const csrf = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { host: 'todo.example.com', origin: 'https://todo.example.com' },
      payload: { username: 'alice', secret: 'password123', remember: false },
    })
    assert.equal(csrf.statusCode, 403)
    const csrfEntry = JSON.parse(sink.lines.at(-1)!)
    assert.equal(csrfEntry.origin, 'https://todo.example.com')
    assert.equal(csrfEntry.expected, 'http://todo.example.com')

    // Query token redaction in URL log
    await app.inject({ method: 'GET', url: '/api/calendar.ics?token=mt_secret_calendar_token' })
    const calEntry = JSON.parse(sink.lines.at(-1)!)
    assert.equal(calEntry.msg, 'GET /api/calendar.ics?token=[redacted]')
    assert.equal(sink.lines.some((l) => l.includes('mt_secret_calendar_token')), false)
  } finally {
    await app.close()
  }
})
