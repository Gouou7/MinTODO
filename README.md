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
  <a href="#备份恢复与升级">备份与升级</a> ·
  <a href="#本地运行">本地运行</a> ·
  <a href="https://github.com/gouou7/MinTODO/issues">反馈问题</a>
</p>

MinTODO 采用单进程 Node.js 服务与内置 SQLite 存储，无需额外数据库或外部依赖即可自托管部署。支持以列表、分区和多级子事项组织任务，在已记住的设备上离线编辑并自动同步，同时提供 Streamable HTTP MCP 端点，让 AI Agent 安全地读取与更新同一份待办。

## 核心特性

- **清晰的任务组织**：支持自建列表、分区与多级子事项，支持跨层级拖拽排序（触屏长按）与一键折叠同步；内置「今天」「计划」等智能列表及专注模式。
- **自然语言与快捷操作**：输入如「明天下午3点 开组会 #科研」自动识别日期、时间与标签（可一键取消）；支持回车连续添加、多行粘贴、`Ctrl+K`（macOS 为 `⌘K`）命令面板、右键/长按上下文菜单以及 `Ctrl+Z`（`⌘Z`）撤销勾选。
- **周期重复与进度追踪**：支持按日、周、月递推重复；父项自动按已完成叶子数计算进度圆，勾选可整组完成或重开，完成重复项时自动生成下一期子树。
- **离线优先与 PWA 提醒**：离线编辑保存在当前账号的 IndexedDB 中，恢复网络后增量同步并支持字段级自动合并与冲突解决；支持安装为 PWA 并通过 Web Push 投递到期提醒。
- **多用户与多账号切换**：支持管理员生成激活码邀请注册或按需开放公开注册，支持在侧栏底部或登录页快速切换多个已记住账号，提供 30 天回收站、任务模板与 JSON / Markdown 导出。
- **受控 MCP 接入**：支持签发分权（只读、读写禁止删除、完整读写）且带有效期的 Bearer 应用令牌，供支持 Streamable HTTP 的 Agent 客户端接入并可随时单独撤销。

## 快速开始

生产部署建议使用 **Docker Engine + Docker Compose v2**，并在前置配置 **HTTPS 反向代理**（如 Nginx、Caddy）。

### 1. 配置环境变量并启动

```bash
cp .env.example .env
# 按需编辑 .env 后启动
docker compose up --build -d
docker compose ps
```

> [!NOTE]
> - 仓库的 [`compose.yaml`](compose.yaml) 默认从当前源码构建；如需使用 Docker Hub 预构建的多平台镜像（`linux/amd64`、`linux/arm64`），可将 `build: .` 替换为 `image: gouou7/mintodo:latest` 后执行 `docker compose pull && docker compose up -d`。
> - 容器默认仅监听宿主机 `127.0.0.1:8788`，可通过 `curl http://127.0.0.1:8788/api/health` 检查服务状态。

完整配置示例见[中文版](.env.example)和[英文版](.env.en.example)。下表列出常用环境变量。

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `VAPID_SUBJECT` | `mailto:admin@example.com` | Web Push 推送服务的管理员联系邮箱，需保留 `mailto:` 前缀；使用推送提醒时请填写真实邮箱，避免被推送服务商拒收 |
| `ALLOW_REGISTRATION` | `false` | 是否开放公开注册。管理员可在「设置 → 管理员设置 → 新增用户」生成激活码 |
| `TOTP_ENCRYPTION_KEY` | 空 | 两步验证种子的服务端加密密钥。启用两步验证前，用 `openssl rand -hex 32` 生成 64 位十六进制字符串并填入 |
| `BACKUP_KEEP` | `14` | 启用 `backup` profile 时的最大备份保留份数 |
| `BACKUP_INTERVAL_SECONDS` | `86400` | 启用 `backup` profile 时的定时备份间隔（秒） |
| `LOG_LEVEL` | `info` | 日志级别：`trace`、`debug`、`info`、`warn`、`error`、`fatal`、`silent`；排查问题时可临时设为 `debug` |
| `LOG_FORMAT` | `pretty` | 日志格式：`pretty` 输出单行可读文本（终端下带颜色）；`json` 输出结构化日志，便于 Loki、ELK 等采集 |

> [!TIP]
> 使用 `docker compose logs -f mintodo` 查看日志。每个 API 请求输出一行（方法、路径、状态码、耗时、用户 ID、客户端 IP 及失败原因），并带有请求 ID；该 ID 会通过 `X-Request-Id` 响应头返回，反向代理传入合法的 `X-Request-Id` 时沿用其值，便于串联代理与应用日志。URL 中的令牌等敏感参数会自动脱敏。

### 2. 配置 HTTPS 反向代理

参考 [`deploy/nginx.conf.example`](deploy/nginx.conf.example) 将独立域名（或子域名）的**根路径**全部反向代理至宿主机的 `127.0.0.1:8788`（包含 `/api` 与 `/mcp`），并注意：

- 保留原始 `Host` 头（例如 Nginx 的 `proxy_set_header Host $http_host;`）并清空客户端伪造的 `X-Forwarded-Host`
- 将 `X-Forwarded-Proto` 设置为 `https`（例如 `proxy_set_header X-Forwarded-Proto $scheme;`）
- 为实时同步 SSE 端点 `/api/events` 关闭代理缓冲（`proxy_buffering off;`）并延长读超时

> [!NOTE]
> 通过反代后的 HTTPS 域名访问应用时，「设置 → 应用连接」会自动显示对应的公网 MCP 地址（`https://<你的域名>/mcp`）。

### 3. 初始化管理员账号

通过 HTTPS 域名首次访问站点，创建第一个管理员账号。注册后的两步验证和通行密钥引导均可跳过。

### 4. 设置登录与安全

- 在「设置 → 账户与安全」管理密码、两步验证和通行密钥。启用两步验证后，使用密码登录时输入验证器验证码或一次性备用码。启用前已记住的设备下次续签时需要完整登录，之后可以重新记住。通行密钥可直接登录。
- 通行密钥与创建时的访问域名绑定。生产环境使用 HTTPS，开发环境可使用 localhost。迁移域名时，可先用密码登录，再在新域名下添加通行密钥。
- 恢复密钥默认未启用，可在安全设置中主动添加。保存确认后立即生效，能完整恢复账户。升级会停用旧版自动生成的密钥，请按需添加新密钥。通过登录页「恢复账户」重设密码后，原有登录会话、通行密钥、两步验证凭据和外部连接会失效，恢复密钥可继续使用。
- 单独备份 `TOTP_ENCRYPTION_KEY` 和数据库。迁移或还原数据库时加载原密钥，否则已有验证器会无法校验。用户仍可使用有效备用码、通行密钥或恢复密钥。

> [!IMPORTANT]
> - 关闭公开注册时，可在「设置 → 管理员设置 → 新增用户」为指定用户名生成激活码。管理员设置也可禁用、启用或删除已有用户。
> - 账号、设备与应用令牌独立于 MintNotes。任务数据、备份文件及浏览器本地缓存包含可读内容，请将数据卷与已记住的设备交由可信用户管理。

## 使用要点

- **创建与整理**：点击顶部「新建事项」或列表空白处添加事项；在具体列表中点击「新建分区」创建分区；右键（触屏长按）列表、分区（含默认「事项」分区）或事项可展开/折叠、重命名、改期、移动、排序或存为模板；按住 `Ctrl/⌘` 或 `Shift` 点击（或右键「选择事项」）可进入多选模式批量操作；键盘可用 `Shift+F10` 或菜单键打开菜单。
- **拖拽排序**：直接拖动任务行可跨层级排序，松开到目标任务中央会放入其子项；自建列表与分区同样支持直接拖动排序。
- **视图与重复**：「今天」包含逾期事项（开启「设置 → 通用 → 显示已完成任务」后会一并列出当天已完成项）；「计划」按截止日期分组。全天日期保留原日历日期，含具体时间的事项按当前设备时区归类。父项仍在进行时，重复任务的下一期留在父项下；父项已整组完成时，下一期从同一分区顶层开始。
- **滚动条与交互**：滚动条随鼠标或触控自适应切换，支持键盘方向键/翻页键，并可在「设置 → 通用 → 滚动条」中切换自适应、始终显示或系统原生。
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

## 备份、恢复与升级

数据库、会话、推送密钥与投递记录均持久化在 `mintodo-data` 卷中。服务端默认保留最近 500 条修订历史用于增量同步与去重（回收站内未过期记录额外保留）；早于已裁剪版本的客户端同步会自动回退为全量快照。

### 手动在线备份

在线备份通过 SQLite 备份 API 生成一致快照并校验完整性（目标文件需尚未存在）：

```bash
docker compose exec mintodo node server/backup.ts /tmp/mintodo-backup.sqlite
docker compose cp mintodo:/tmp/mintodo-backup.sqlite ./mintodo-backup.sqlite
```

### 定时自动备份

启用内置 `backup` profile（默认每 24 小时备份一次，保留最近 14 份至 `mintodo-backups` 卷）：

```bash
docker compose --profile backup up --build -d
```

### 从备份恢复

恢复前先停止服务并保留原卷，再通过空的新数据卷导入备份，避免原库 WAL 文件干扰。以下示例使用独立的 Compose 项目名创建新卷：

```bash
docker compose stop mintodo
docker compose -p mintodo-restored build
docker compose -p mintodo-restored run --rm --no-deps -T mintodo sh -c 'cat > /data/mintodo.sqlite' < mintodo-backup.sqlite
docker compose -p mintodo-restored up --build -d
```

### 版本升级

升级前建议先制作备份，再重新拉取/构建并启动容器。程序启动时会在事务中自动执行数据库迁移，旧版本程序会拒绝打开已迁移的新版本数据库。

```bash
docker compose up --build -d
```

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
