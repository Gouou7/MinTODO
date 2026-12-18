import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

async function check() {
  const url = URL.parse(process.env.MINTODO_MCP_URL ?? '')
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    console.error('配置失败。请在 MINTODO_MCP_URL 中填写 HTTP(S) MCP 端点地址。')
    return false
  }
  const token = process.env.MINTODO_TOKEN?.trim()
  if (!token) {
    console.error('配置失败。未设置 MINTODO_TOKEN。')
    return false
  }

  let status
  let stage = 'MCP 初始化'
  const deadline = AbortSignal.timeout(15000)
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (input, init) => {
      const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
      const response = await fetch(input, { ...init, signal, redirect: 'manual' })
      if (status === undefined) console.log(`地址可达（HTTP ${response.status}）。`)
      status = response.status
      return response
    },
  })
  const client = new Client({ name: 'mintodo-check', version: '1.0.0' })
  try {
    await client.connect(transport, { timeout: 5000 })
    console.log('应用令牌认证通过，MCP 初始化成功。')

    stage = '工具发现'
    const names = new Set()
    let cursor
    do {
      const page = await client.listTools({ cursor }, { timeout: 5000 })
      for (const tool of page.tools) names.add(tool.name)
      cursor = page.nextCursor
    } while (cursor && !deadline.aborted)
    if (cursor || !names.has('search_tasks')) {
      console.error('工具发现失败。未能取得完整工具列表或缺少 search_tasks。')
      return false
    }
    const scope = names.has('delete_template') ? '完整读写'
      : names.has('change_item') ? '读写（禁止删除）' : '只读'
    console.log(`工具发现成功，可用权限为${scope}。`)
    console.log([...names].sort().map((name) => JSON.stringify(name)).join(', '))

    stage = '只读调用'
    const result = await client.callTool({ name: 'search_tasks', arguments: { limit: 1 } }, undefined, { timeout: 5000 })
    if (result.isError) {
      console.error('只读调用失败。search_tasks 返回工具错误。')
      return false
    }
    console.log('只读调用成功。')
    return true
  } catch {
    if (status === undefined) console.error('地址不可达。请检查 URL、网络和 TLS。')
    else if (status === 401) console.error('应用令牌认证失败。请检查令牌值、有效期及撤销状态。')
    else if (status === 403) console.error(`${stage}失败（HTTP 403）。请检查反向代理和端点访问规则。`)
    else if (status === 404 || status === 405 || (status >= 300 && status < 400))
      console.error(`${stage}失败（HTTP ${status}）。请检查 MCP 端点路径和反向代理配置。`)
    else console.error(`${stage}失败（HTTP ${status}）。请检查服务日志与 Streamable HTTP 配置。`)
    return false
  } finally {
    await client.close()
  }
}

if (!(await check())) process.exitCode = 1
