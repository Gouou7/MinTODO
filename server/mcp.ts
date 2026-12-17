import { readFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { FastifyInstance } from 'fastify'
import type { DB } from './store.ts'
import { appIdentity, isHttps } from './auth.ts'
import { DomainError } from '../shared/model.ts'
import { registerReadTools } from './mcp/read.ts'
import { registerWriteTools } from './mcp/write.ts'
import { registerResourcesAndPrompts } from './mcp/content.ts'

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version?: string }
const SERVER_VERSION = pkg.version ?? '0.1.0'

export function mcpRoutes(app: FastifyInstance, db: DB) {
  app.addHook('onRequest', async (r) => {
    if (r.routeOptions.url !== '/mcp' || r.headers.origin === undefined) return
    const protocol = isHttps(r) ? 'https' : 'http'
    const origin = URL.parse(protocol + '://' + r.host)?.origin
    if (r.headers.origin !== origin)
      throw new DomainError('MCP 请求来源无效', 403)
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
      p.raw.once('close', () => {
        void server.close()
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
