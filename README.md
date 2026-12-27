# MinTODO

<p align="center">
  <img src="public/icon.svg" alt="MinTODO" width="128" height="128">
</p>

<p align="center">
  <strong>轻量级自托管多用户待办 PWA，支持离线同步与 Streamable HTTP MCP 接入</strong>
</p>

<p align="center">
  <a href="#核心特性">核心特性</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#agent-接入mcp">Agent 接入</a> ·
  <a href="docs/deployment.md">部署指南</a> ·
  <a href="#本地运行">本地运行</a> ·
  <a href="https://github.com/gouou7/MinTODO/issues">反馈问题</a>
</p>

MinTODO 采用单进程 Node.js 服务与内置 SQLite 存储，无需额外数据库或外部依赖即可自托管部署。支持以列表、分区和多级子事项组织任务，在已记住的设备上离线编辑并自动同步，同时提供 Streamable HTTP MCP 端点，让 AI Agent 安全地读取与更新同一份待办。

## 核心特性

- **清晰的任务组织**：支持自建列表、分区与多级子事项，支持跨层级拖拽排序（触屏长按）与一键折叠同步；内置「今天」「计划」等智能列表及专注模式。
- **自然语言与快捷操作**：输入如「明天下午3点 开组会 #科研」自动识别日期、时间与标签（可一键取消）；支持回车连续添加、多行粘贴、`Ctrl+K`（macOS 为 `⌘K`）命令面板、右键/长按上下文菜单以及 `Ctrl+Z`（`⌘Z`）撤销勾选。
- **周期重复与进度追踪**：支持按日、周、月递推重复；父项自动按已完成叶子数计算进度圆，勾选可整组完成或重开，完成重复项时自动生成下一期子树。
- **离线优先与 PWA 提醒**：离线编辑保存在当前账号的 IndexedDB 中，恢复网络后增量同步并支持字段级自动合并与冲突解决；支持安装为 PWA 并通过 Web Push 投递到期提醒。
- **多用户与多账号切换**：支持管理员生成激活码邀请注册或按需开放公开注册，支持在侧栏底部或登录页快速切换多个已记住账号，提供回收站、任务模板与数据导出。
- **受控 MCP 接入**：支持签发分权（只读、读写禁止删除、完整读写）且带有效期的 Bearer 应用令牌，供支持 Streamable HTTP 的 Agent 客户端接入并可随时单独撤销。

## 快速开始

使用 Docker Compose 部署 MinTODO。将 `.env.example` 复制为 `.env` 并按需编辑，然后运行 `docker compose up --build -d`。生产环境请配置 HTTPS 反向代理。

镜像部署、反向代理、账号初始化、可选定时备份、恢复和升级步骤见[部署指南](docs/deployment.md)。

## 使用要点

- **创建与整理**：点击顶部「新建事项」或列表空白处添加事项；在具体列表中点击「新建分区」创建分区；右键（触屏长按）列表、分区（含默认「事项」分区）或事项可展开/折叠、重命名、改期、移动、排序或存为模板；按住 `Ctrl/⌘` 或 `Shift` 点击（或右键「选择事项」）可进入多选模式批量操作；键盘可用 `Shift+F10` 或菜单键打开菜单。
- **拖拽排序**：直接拖动任务行可跨层级排序，松开到目标任务中央会放入其子项；自建列表与分区同样支持直接拖动排序。
- **视图与重复**：「今天」包含逾期事项（开启「设置 → 通用 → 显示已完成任务」后会一并列出当天已完成项）；「计划」按截止日期分组。全天日期保留原日历日期，含具体时间的事项按当前设备时区归类。父项仍在进行时，重复任务的下一期留在父项下；父项已整组完成时，下一期从同一分区顶层开始。
- **滚动条与交互**：滚动条随鼠标或触控自适应切换，支持键盘方向键/翻页键，并可在「设置 → 通用 → 滚动条」中切换自适应、始终显示或系统原生。
- **图片附件与备份**：在事项详情的备注下方选取图片，或直接在备注框粘贴。只保存压缩后的图片。离线添加的图片在重新联网并打开应用后继续上传。要迁移图片，请在「设置 → 通用 → 数据与清理」导出 ZIP 备份。
- **PWA 安装与推送**：在浏览器菜单中安装 PWA。iPhone / iPad 请先「添加到主屏幕」，再进入「设置 → 通用」，在「提醒推送」中开启通知。推送投递需服务器与设备联网，实际送达时间取决于系统推送服务。
- **回收站**：删除的记录可在「设置 → 回收站」中恢复（默认保留 30 天）。

## Agent 接入（MCP）

在「设置 → 应用连接」中创建应用令牌（令牌明文仅显示一次），在支持 Streamable HTTP 的 MCP 客户端中填写：

| 参数 | 值 |
| --- | --- |
| 地址 | `https://todo.example.com/mcp` |
| 传输 | Streamable HTTP |
| 请求头 | `Authorization: Bearer <应用令牌>` |

不同权限级别开放的能力如下：

| 权限级别 | 开放的工具、资源与提示词 |
| --- | --- |
| **只读** | 工具：`lists`、`search_tasks`、`get_subtree`、`agenda`、`changes_since`、`list_tags`、`list_templates`、`list_trash`<br>资源：`mintodo://today`、`mintodo://lists`；以及规划/拆解提示词 |
| **读写（禁止删除）** | 包含只读全部能力，另开放 `change_item`（不含删除）、`batch_items`、`create_from_template`、`save_template`、`restore_trash` 与非删除类 `undo_operation` |
| **完整读写** | 包含上述全部能力，额外开放删除、`delete_template` 与完整 `undo_operation` |

写入重试请沿用同一个操作 ID（未指定 `id` 时服务端会按操作 ID 确定性派生，避免重复创建）。应用连接会记录最近使用时间，并可随时在设置中单独撤销。

### Codex 配置与连接诊断

在 `~/.codex/config.toml` 中添加以下配置，将地址替换为实际的 MCP 端点。

```toml
[mcp_servers.mintodo]
url = "https://todo.example.com/mcp"
bearer_token_env_var = "MINTODO_TOKEN"
```

这里填写环境变量名 `MINTODO_TOKEN`，并在启动 Codex 的环境中为它设置应用令牌值。更新环境变量后，请重启 Codex 并开启新会话。[Codex MCP 配置说明](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

在装好项目依赖的目录中，将 `MINTODO_MCP_URL` 设为 MCP 端点地址，并设置同一个 `MINTODO_TOKEN`，即可运行只读诊断。

```powershell
pnpm mcp:check
```

诊断会检查网络、应用令牌、MCP 初始化、工具发现和只读调用。输出包含工具名称与可用权限，省略令牌和事项内容。

### 常用工具参数

- 总结待办可用 `search_tasks` 的 `{"view":"open","detail":"compact"}`。它包含无日期事项，父事项按叶子进度判断完成。用 `nextOffset` 翻页，直到它为 `null`。分页期间如 `cursor` 变化，可从第一页重查。`agenda` 和 `get_subtree` 同样支持 `detail: "compact"`。
- 有图片的事项会返回 `imageCount`。要查看一张图，调用 `read_task_image` 并传入 `taskId` 与从 1 开始的 `index`。
- `lists` 的 `{"format":"grouped"}` 将分区放在所属清单下。清单计数包含各分区的父项和子项。`order` 是排序权重。将事项排在同级对象前可用 `{"action":"edit","id":"<事项 UUID>","beforeId":"<同级对象 UUID>"}`，排到其后则用 `afterId`。
- `search_tasks` 和 `agenda` 均支持按 `listId`、`sectionId`、`tag` 包含筛选，以及通过 `excludeListIds`、`excludeSectionIds`、`excludeTags` 排除。任一排除条件命中即排除该事项，日程清单计数也采用这些条件。
- 创建事项可传顶层 `completed: true`。有子项时按叶子事项计算父项的完成状态，完整的已完成重复子树会生成下一期。`toggle` 必须提供 `completed`，会设置整个子树的完成状态。
- `due`、`time` 和 `zone` 表示事项本地日历时间。`remindAt` 接受 UTC 或明确的偏移量，例如 `2026-12-19T13:30:00+08:00`。完整结果中的 `remindAt` 为 UTC，`remindAtLocal` 为事项时区下的时间。
- 编辑时 `tags` 替换整组标签，`addTags` 和 `removeTags` 可以在保留其他标签的情况下增量更新。替换和增量更新不能用于同一条命令。

`batch_items` 示例。正式使用时请将示例中的 `operationId` 替换为本次操作专用的 UUID。临时名称只能引用前序创建命令，同一字段可以改用正式 UUID。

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

批量回执中的 `refs` 将临时名称映射到正式 UUID。`summary` 提供逐条摘要，`full` 附带目标实体的完整信息。用同一个 `operationId` 和相同请求可在修订记录保留期间取回原回执。若携带 `baseCursor` 且当前工作区已更新，请先重新读取再提交。

## 本地运行

需要 Node.js 24.10 或更新的 24.x 版本以及 pnpm。

```bash
pnpm install
pnpm build
pnpm start
```

启动后访问 `http://localhost:8788`。

## 技术栈

- **客户端**：React 19、TypeScript、Vite 7、Tailwind CSS 4、Radix UI、Dexie（IndexedDB）、PWA
- **服务端**：Fastify 5、Node.js 24 内置 SQLite（`node:sqlite`）、`web-push`、`@modelcontextprotocol/sdk`

## 许可证

本项目采用 [GNU General Public License v3.0](LICENSE) 许可。
