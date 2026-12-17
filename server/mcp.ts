import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { FastifyInstance } from 'fastify'
import type { DB } from './store.ts'
import { appIdentity, isHttps } from './auth.ts'
import { DomainError } from '../shared/model.ts'
import { registerReadTools } from './mcp/read.ts'
import { registerWriteTools } from './mcp/write.ts'
import { registerResourcesAndPrompts } from './mcp/content.ts'
import { resolveAppVersion } from './version.ts'
import { tagMeta } from './log.ts'

const SERVER_VERSION = resolveAppVersion()

export function mcpRoutes(app: FastifyInstance, db: DB) {
  app.addHook('onRequest', async (r) => {
    if (r.routeOptions.url !== '/mcp' || r.headers.origin === undefined) return
    const protocol = isHttps(r) ? 'https' : 'http'
    const origin = URL.parse(protocol + '://' + r.host)?.origin
    if (r.headers.origin !== origin) {
      tagMeta(r, { origin: r.headers.origin, expected: origin })
      throw new DomainError('MCP 请求来源无效', 403)
    }
  })
  app.post(
    '/mcp',
    { config: { rateLimit: { max: 240, timeWindow: '1 minute' } } },
    async (r, p) => {
      const { uid, scope } = appIdentity(db, r)
      const canWrite = scope === 'write' || scope === 'write_safe'
      const allowDelete = scope === 'write'
      const server = new McpServer({ name: 'MinTODO', version: SERVER_VERSION })

      registerReadTools(server, db, uid)
      if (canWrite) registerWriteTools(server, db, uid, allowDelete)
      registerResourcesAndPrompts(server, db, uid)

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      await server.connect(transport)
      p.hijack()
      const started = performance.now()
      const calls = (Array.isArray(r.body) ? r.body : [r.body]) as Array<
        { method?: unknown; params?: { name?: unknown } } | undefined
      >
      p.raw.once('close', () => {
        void server.close()
        r.log.info(
          {
            module: 'mcp',
            uid,
            scope,
            rpc: calls.map((c) => [c?.method, c?.params?.name].filter((v) => typeof v === 'string').join(':')).join(','),
            status: p.raw.statusCode,
            ms: Math.round((performance.now() - started) * 10) / 10,
          },
          'POST /mcp',
        )
      })
      await transport.handleRequest(r.raw, p.raw, r.body)
    },
  )
  for (const method of ['GET', 'DELETE'] as const)
    app.route({
      method,
      url: '/mcp',
      handler: async (r, p) => {
        appIdentity(db, r)
        return p.header('allow', 'POST').code(405).send()
      },
    })
}
