import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { DB } from '../store.ts'
import { workspace } from '../store.ts'
import { zoneSchema } from '../../shared/model.ts'
import { buildAgenda, summarizeLists } from './helpers.ts'

export function registerResourcesAndPrompts(
  server: McpServer,
  db: DB,
  uid: string,
) {
  server.registerResource(
    'today',
    'mintodo://today',
    {
      title: '今日待办与逾期事项',
      description: '当前账号的今日到期与已逾期未完成事项快照',
      mimeType: 'application/json',
    },
    async (uri) => {
      const data = buildAgenda(db, uid, undefined, 1, false)
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify({
              zone: data.zone,
              today: data.today,
              cursor: data.cursor,
              overdue: data.overdue,
              dueToday: data.dueToday,
            }),
          },
        ],
      }
    },
  )

  server.registerResource(
    'lists',
    'mintodo://lists',
    {
      title: '列表与分区',
      description: '当前账号的所有列表、分区及未完成任务统计',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(summarizeLists(workspace(db, uid))),
        },
      ],
    }),
  )

  server.registerPrompt(
    'daily_plan',
    {
      title: '每日规划',
      description: '查看今日与逾期任务并制定当天的执行顺序',
      argsSchema: {
        zone: zoneSchema.optional(),
      },
    },
    ({ zone }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `请调用 agenda 工具${zone ? `（时区 ${zone}）` : ''}查看我的逾期、今日和近期任务，帮我按优先级和依赖关系排出今天的执行计划，并标出可能需要改期或拆分的事项。`,
          },
        },
      ],
    }),
  )

  server.registerPrompt(
    'weekly_review',
    {
      title: '周回顾',
      description: '回顾已完成任务与逾期事项，整理下周计划',
      argsSchema: {
        zone: zoneSchema.optional(),
      },
    },
    ({ zone }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `请先调用 agenda${zone ? `（时区 ${zone}）` : ''} 获取当前日期与逾期/近期任务，再结合 search_tasks(view="completed", completedAfter=<7天前日期>, sort="completedAt", includeNotes=false) 帮我做一次周回顾：总结过去一周的完成情况、列出积压逾期任务，并给出下周整理建议。`,
          },
        },
      ],
    }),
  )

  server.registerPrompt(
    'breakdown_tasks',
    {
      title: '拆解并批量创建任务',
      description: '将一段文本、会议纪要或计划拆解为层级待办并原子写入',
      argsSchema: {
        text: z.string().min(1),
        listTitle: z.string().optional(),
      },
    },
    ({ text, listTitle }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `请先调用 lists 确认目标列表${listTitle ? `（优先匹配「${listTitle}」）` : ''}，再把以下内容拆解为清晰的父子任务结构（含合理截止日期与标签），向我确认或直接使用 batch_items 一次性创建：\n\n${text}`,
          },
        },
      ],
    }),
  )
}
