# MCP 接入指南

[返回项目说明](../README.md) · [部署指南](deployment.md) · [使用指南](usage.md) | [English](mcp.en.md)

MinTODO 内置 Streamable HTTP MCP 端点，支持通过分权、带有效期的 Bearer 应用令牌让 AI Agent 安全地读取与更新同一份待办。

## 目录

- [端点与鉴权](#端点与鉴权)
- [权限级别与能力清单](#权限级别与能力清单)
- [Codex 配置与连接诊断](#codex-配置与连接诊断)
- [常用工具参数](#常用工具参数)
- [批量写入示例](#批量写入示例)

---

## 端点与鉴权

在 MinTODO 的「设置 → 应用连接」中创建应用令牌（令牌明文仅在创建时显示一次），然后在支持 Streamable HTTP 的 MCP 客户端中填写：

| 参数 | 值 |
| --- | --- |
| 地址 | `https://todo.example.com/mcp` |
| 传输 | Streamable HTTP |
| 请求头 | `Authorization: Bearer <应用令牌>` |

应用连接会记录最近使用时间，并可随时在设置中单独撤销。

> [!TIP]
> 写入重试请沿用同一个 `operationId`（未指定 `id` 时服务端会按操作 ID 确定性派生，避免重复创建）。

## 权限级别与能力清单

| 权限级别 | 开放的工具、资源与提示词 |
| --- | --- |
| **只读** | 工具：`lists`、`search_tasks`、`get_subtree`、`read_task_image`、`agenda`、`changes_since`、`list_tags`、`list_templates`、`list_trash`<br>资源：`mintodo://today`、`mintodo://lists`<br>提示词：`daily_plan`、`weekly_review`、`breakdown_tasks` |
| **读写（禁止删除）** | 包含只读全部能力，另开放 `change_item`（不含删除）、`batch_items`、`create_from_template`、`save_template`、`restore_trash` 与非删除类 `undo_operation` |
| **完整读写** | 包含上述全部能力，额外开放删除、`delete_template` 与完整 `undo_operation` |

## Codex 配置与连接诊断

### Codex 配置

在 `~/.codex/config.toml` 中添加以下配置，将地址替换为实际的 MCP 端点：

```toml
[mcp_servers.mintodo]
url = "https://todo.example.com/mcp"
bearer_token_env_var = "MINTODO_TOKEN"
```

这里填写的是环境变量名 `MINTODO_TOKEN`，请在启动 Codex 的环境中为该变量设置应用令牌值。更新环境变量后，重启 Codex 并开启新会话。参见 [Codex MCP 配置说明](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)。

### 连接诊断

在已安装项目依赖的仓库根目录中，设置 `MINTODO_MCP_URL`（MCP 端点地址）和 `MINTODO_TOKEN`（应用令牌），运行只读诊断脚本：

```bash
MINTODO_MCP_URL="https://todo.example.com/mcp" MINTODO_TOKEN="<应用令牌>" pnpm mcp:check
```

Windows PowerShell 示例：

```powershell
$env:MINTODO_MCP_URL = "https://todo.example.com/mcp"
$env:MINTODO_TOKEN = "<应用令牌>"
pnpm mcp:check
```

诊断会依次检查网络可达性、应用令牌认证、MCP 初始化、工具发现和只读调用。输出仅包含工具名称与可用权限，不会打印令牌或事项内容。

## 常用工具参数

- **总结待办**：使用 `search_tasks` 传入 `{"view":"open","detail":"compact"}`。它包含无日期事项，父事项按叶子进度判断完成。用 `nextOffset` 翻页，直到返回 `null`；分页期间若 `cursor` 发生变化，可从第一页重查。`agenda` 和 `get_subtree` 同样支持 `detail: "compact"`。
- **读取图片附件**：有图片的事项会返回 `imageCount`。调用 `read_task_image` 并传入 `taskId` 与从 `1` 开始的 `index` 即可读取单张图片。
- **列表与相对排序**：`lists` 的 `{"format":"grouped"}` 会将分区放在所属列表下，计数包含各分区的父项与子项，`order` 为排序权重。将事项排在同级对象前可使用 `{"action":"edit","id":"<事项 UUID>","beforeId":"<同级对象 UUID>"}`，排到其后则使用 `afterId`。
- **包含与排除筛选**：`search_tasks` 和 `agenda` 均支持按 `listId`、`sectionId`、`tag` 包含筛选，以及通过 `excludeListIds`、`excludeSectionIds`、`excludeTags` 排除。任一排除条件命中即排除该事项，日程清单计数同样应用这些条件。
- **完成状态与重复递推**：创建事项可传顶层 `completed: true`。有子项时按叶子事项计算父项的完成状态，完整的已完成重复子树会生成下一期。`toggle` 必须提供 `completed`，并会设置整个子树的完成状态。
- **日期、时间与提醒**：`due`、`time` 和 `zone` 表示事项本地日历时间。`remindAt` 接受 UTC 或带明确偏移量的 ISO 8601 时间（例如 `2026-12-19T13:30:00+08:00`）。完整结果中的 `remindAt` 为 UTC，`remindAtLocal` 为事项时区下的时间。
- **标签更新**：编辑时 `tags` 会替换整组标签，`addTags` 和 `removeTags` 可在保留其他标签的前提下增量更新；替换与增量更新不能用于同一条命令。

## 批量写入示例

调用 `batch_items` 可在单个事务中按顺序执行 1–500 条命令。正式使用时请将示例中的 `operationId` 替换为本次操作专用的 UUID。临时名称（`ref`）只能引用前序创建命令，同一字段也可直接传入正式 UUID：

```json
{
  "operationId": "c238b480-2d7e-4b1a-8991-e1a9c06bf36a",
  "resultDetail": "summary",
  "commands": [
    { "action": "create", "kind": "list", "ref": "research", "values": { "title": "科研计划" } },
    { "action": "create", "kind": "section", "ref": "tests", "values": { "listRef": "research", "title": "实验阶段" } },
    { "action": "create", "ref": "parent", "values": { "listRef": "research", "sectionRef": "tests", "title": "完成性能测试" } },
    { "action": "create", "completed": true, "values": { "parentRef": "parent", "title": "准备电解液" } }
  ]
}
```

- 批量回执中的 `refs` 将临时名称映射到正式 UUID；`resultDetail` 设为 `summary` 时返回逐条摘要，设为 `full` 时附带目标实体的完整信息。
- 使用同一个 `operationId` 与相同请求内容，可在修订记录保留期间取回原回执。
- 若携带 `baseCursor` 且当前工作区已更新，请先重新读取最新状态后再提交。
