import { randomBytes } from 'node:crypto'
import { pino, stdTimeFunctions, type Level, type Logger } from 'pino'
import type { FastifyReply, FastifyRequest } from 'fastify'

/**
 * 统一日志：
 * - LOG_LEVEL：trace / debug / info（默认）/ warn / error / fatal / silent
 * - LOG_FORMAT：pretty（默认，单行可读文本，终端下带颜色）/ json（结构化，供 Loki、ELK 等采集）
 * - NO_COLOR / FORCE_COLOR：控制 pretty 模式的颜色输出
 */
const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'] as const
type LogLevel = (typeof LEVELS)[number]

export function logSettings(env: NodeJS.ProcessEnv = process.env) {
  const rawLevel = String(env.LOG_LEVEL ?? '').trim().toLowerCase()
  const level: LogLevel = (LEVELS as readonly string[]).includes(rawLevel)
    ? (rawLevel as LogLevel)
    : 'info'
  const format: 'pretty' | 'json' =
    String(env.LOG_FORMAT ?? '').trim().toLowerCase() === 'json' ? 'json' : 'pretty'
  const color =
    format === 'pretty' &&
    !env.NO_COLOR &&
    (!!env.FORCE_COLOR || !!process.stdout.isTTY)
  return { level, format, color }
}

const LABELS: Record<number, [string, string]> = {
  10: ['TRACE', '90'],
  20: ['DEBUG', '36'],
  30: ['INFO ', '32'],
  40: ['WARN ', '33'],
  50: ['ERROR', '31'],
  60: ['FATAL', '35;1'],
}
const HIDDEN = new Set(['time', 'level', 'msg', 'pid', 'hostname', 'reqId', 'module', 'err'])

const pad = (n: number, w = 2) => String(n).padStart(w, '0')
function stamp(ms: number) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}
function value(v: unknown) {
  const s = typeof v === 'string' ? (/^[^\s"=]+$/.test(v) ? v : JSON.stringify(v)) : JSON.stringify(v)
  return s && s.length > 500 ? s.slice(0, 500) + '…' : s
}

/** 把 pino 的 JSON 行转成单行可读文本：时间 级别 [模块] 请求ID 消息 key=value，错误堆栈缩进跟随。 */
export function formatLine(line: string, color = false) {
  let o: Record<string, unknown>
  try {
    o = JSON.parse(line)
  } catch {
    return line.endsWith('\n') ? line : line + '\n'
  }
  const paint = (code: string, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s)
  const [label, code] = LABELS[Number(o.level)] ?? ['?????', '0']
  const parts = [paint('90', stamp(Number(o.time) || Date.now())), paint(code, label)]
  if (o.module) parts.push(paint('35', `[${o.module}]`))
  if (o.reqId) parts.push(paint('90', `#${o.reqId}`))
  if (o.msg !== undefined) parts.push(String(o.msg))
  for (const [k, v] of Object.entries(o)) {
    if (HIDDEN.has(k) || v === undefined) continue
    parts.push(paint('90', `${k}=`) + value(v))
  }
  const err = o.err as { type?: string; message?: string; stack?: string } | undefined
  let out = parts.join(' ')
  if (err) {
    out += ' ' + paint('90', 'err=') + value(`${err.type ?? 'Error'}: ${err.message ?? ''}`)
    if (err.stack) out += '\n' + paint(code, err.stack.replace(/^/gm, '    '))
  }
  return out + '\n'
}

export function createLogger(
  env: NodeJS.ProcessEnv = process.env,
  dest?: { write(chunk: string): unknown },
): Logger {
  const { level, format, color } = logSettings(env)
  const options = {
    level,
    timestamp: stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'password',
        'secret',
        'recovery',
        'ticket',
        'proof',
        'token',
        'authorization',
        'cookie',
        'req.headers.authorization',
        'req.headers.cookie',
        'headers.authorization',
        'headers.cookie',
        '*.password',
        '*.secret',
        '*.recovery',
        '*.ticket',
        '*.proof',
        '*.token',
      ],
      censor: '[redacted]',
    },
  }
  if (format === 'json')
    return pino(
      { ...options, formatters: { level: (label) => ({ level: label }) } },
      dest as never,
    )
  const out = dest ?? process.stdout
  return pino(
    { ...options, timestamp: stdTimeFunctions.epochTime },
    { write: (line: string) => void out.write(formatLine(line, color)) },
  )
}

/** 进程级共享 logger；Fastify、数据库迁移与 CLI 脚本共用同一配置。 */
export const logger = createLogger()

/* ---------- HTTP 请求日志辅助 ---------- */

const REQUEST_ID = /^[\w.:-]{1,64}$/
/** 沿用反向代理传入的 X-Request-Id（格式合法时），否则生成短 ID，便于串联 Nginx 与应用日志。 */
export function requestId(raw: { headers: Record<string, string | string[] | undefined> }) {
  const h = raw.headers['x-request-id']
  return typeof h === 'string' && REQUEST_ID.test(h) ? h : randomBytes(4).toString('hex')
}

const users = new WeakMap<object, string>()
const reasons = new WeakMap<object, string>()
const extras = new WeakMap<object, Record<string, unknown>>()
/** 记录本次请求已认证的用户 ID，供请求完成日志输出。 */
export function tagUser(r: FastifyRequest, uid: string) {
  users.set(r, uid)
}
/** 记录 4xx/5xx 的失败原因，避免为同一请求输出两条日志。 */
export function tagReason(r: FastifyRequest, reason: string) {
  reasons.set(r, reason)
}
/** 为当前请求附加诊断字段（如同步模式、操作类型、Origin 校验差异），随完成日志一并输出。 */
export function tagMeta(r: object, fields: Record<string, unknown>) {
  const prev = extras.get(r)
  extras.set(r, prev ? { ...prev, ...fields } : fields)
}

const SECRET_QUERY = /([?&](?:token|key|secret|password)=)[^&#]*/gi
export const redactUrl = (url: string) => url.replace(SECRET_QUERY, '$1[redacted]')

/** 每个请求完成后输出一行：方法 路径 状态码 耗时 用户 IP [原因]。静态资源与健康检查降为 debug。 */
export function logRequest(r: FastifyRequest, p: FastifyReply) {
  const url = redactUrl(r.url)
  const status = p.statusCode
  const quiet = url.startsWith('/api/health') || !(url.startsWith('/api/') || url.startsWith('/mcp'))
  const level: Level =
    status >= 500
      ? 'error'
      : status === 401 || status === 404
        ? quiet ? 'debug' : 'info'
        : status >= 400
          ? 'warn'
          : quiet ? 'debug' : 'info'
  r.log[level](
    {
      status,
      ms: Math.round(p.elapsedTime * 10) / 10,
      uid: users.get(r),
      ip: r.ip,
      ...extras.get(r),
      reason: reasons.get(r),
    },
    `${r.method} ${url}`,
  )
}
