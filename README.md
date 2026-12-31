<div align="center">
  <img src="public/icon_freeform.svg" alt="MinTODO" width="96" height="96" />
  <h1>MinTODO</h1>
  <p><strong>自托管待办应用，轻量 PWA 客户端，支持离线同步、Web 消息推送、多用户与 MCP 连接。</strong></p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-00C387?style=flat-square" alt="License: AGPL-3.0" /></a>
    <a href="https://hub.docker.com/r/gouou7/mintodo"><img src="https://img.shields.io/docker/v/gouou7/mintodo?style=flat-square&logo=docker&logoColor=white&label=Docker&color=2496ED" alt="Docker Hub" /></a>
    <a href="package.json"><img src="https://img.shields.io/badge/Node.js-24%20LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24 LTS" /></a>
    <a href="docs/mcp.md"><img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-0F766E?style=flat-square" alt="MCP Streamable HTTP" /></a>
  </p>

  <p>
    <strong>简体中文</strong> · <a href="README.en.md">English</a>
  </p>

  <p>
    <a href="#核心特性">核心特性</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#安全须知">安全须知</a> ·
    <a href="#文档导航">文档导航</a> ·
    <a href="https://github.com/Gouou7/MinTODO/issues">反馈问题</a>
  </p>
</div>

MinTODO 采用单进程 Node.js 服务与内置 SQLite 存储，无需额外数据库或外部依赖即可自托管部署。桌面与移动设备通过浏览器或轻量 PWA 即可访问并离线编辑，支持列表、分区、多级子事项与周期重复，联网后自动增量同步并通过 Web Push 投递到期提醒。

## 核心特性

- **MCP，让 Agent 管理你的待办！**：内置 Streamable HTTP MCP 端点，可签发分权（只读／读写禁止删除／完整读写）且带有效期的 Bearer 应用令牌，让 AI Agent 安全读取与更新待办，详见[MCP 接入指南](docs/mcp.md)。
- **通行密钥与 TOTP 两步验证**：支持通行密钥（Passkey）与密码＋TOTP 两步验证（含一次性备用码）登录，配合可选账户恢复密钥保障账户安全。
- **多用户**：支持多用户独立工作区，提供管理员激活码邀请或按需开放公开注册、记住设备与多账号快速切换。
- **导入导出**：支持 ZIP（含图片附件）、JSON 与 Markdown 导出，以及 ZIP / JSON 合并或覆盖导入，方便备份与迁移。

## 快速开始

生产环境建议使用 **Docker Engine + Docker Compose v2**，并在前置配置 **HTTPS 反向代理**（如 Nginx、Caddy）。

### 1. 启动服务

`compose.yaml` 默认拉取 Docker Hub 多平台镜像 `gouou7/mintodo:latest`（支持 `linux/amd64` / `linux/arm64`，也可按需固定为具体版本标签）：

```bash
cp .env.example .env
docker compose up -d
curl http://127.0.0.1:8788/api/health
```

健康检查预期返回 `{"ok":true}`。

> [!NOTE]
> - `.env` 默认值已适配标准 HTTPS 反向代理；如需启用 TOTP 两步验证请配置 `TOTP_ENCRYPTION_KEY`，如需启用 Web Push 请填写真实的 `VAPID_SUBJECT`。
> - Linux 主机如自定义 `PUID` 与 `PGID`，请按[部署指南](docs/deployment.md)调整数据卷权限。
> - 容器默认仅绑定在 `127.0.0.1:8788`（可通过 `HOST_PORT` 调整），请勿将 HTTP 端口直接暴露到公网。

### 2. 配置 HTTPS 反向代理

参考 [`deploy/nginx.conf.example`](deploy/nginx.conf.example) 为域名配置 TLS 证书并将根路径（包含 `/api` 与 `/mcp`）转发至 `127.0.0.1:8788`。请确保为 `/api/events` 关闭代理缓冲以支持实时同步推送，并将 `/api/account/import-zip` 的请求体上限放宽至 `96m`。

### 3. 初始化管理员账号

通过 HTTPS 域名首次访问站点，创建的第一个账号将自动成为管理员。注册后的两步验证与通行密钥引导均可跳过；账户恢复密钥默认未启用，建议登录后在「设置 → 账户与安全」中主动添加并离线保管。

如需从源码本地构建镜像、使用 `pnpm` 主机部署、查看环境变量说明、配置可选定时备份、恢复或升级，请阅读[部署指南](docs/deployment.md)；日常功能与快捷操作请参阅[使用指南](docs/usage.md)；Agent 接入与工具参数请参阅[MCP 接入指南](docs/mcp.md)。

## 安全须知

- **数据存储与设备边界**：任务数据、导出备份及浏览器本地缓存包含可读内容（非端到端加密），请将数据卷与已记住设备交由可信用户管理。
- **保管恢复密钥与 `TOTP_ENCRYPTION_KEY`**：`TOTP_ENCRYPTION_KEY` 须与数据库分开备份，迁移或恢复时保持原密钥；通过恢复密钥重设密码会使原有会话、通行密钥、两步验证凭据与应用连接失效，详见[部署指南 · 设置登录与安全](docs/deployment.md#4-设置登录与安全)。
- **谨慎授权应用令牌**：MCP 应用令牌明文仅在创建时展示一次，请按最小权限签发，不再使用时及时在「设置 → 应用连接」中撤销。
- **区分退出登录与离线缓存**：退出登录或清除站点数据会删除本机尚未同步的离线更改与待上传图片，操作前请先联网完成同步。

## 技术栈

| 层级 | 核心技术 |
| --- | --- |
| 客户端 | React 19、TypeScript、Vite 7、Tailwind CSS 4、shadcn/ui（Radix UI + Base UI）、Dexie（IndexedDB）、PWA |
| 服务端 | Fastify 5、Node.js 24 内置 SQLite（`node:sqlite`）、`web-push`、`@modelcontextprotocol/sdk` |
| 运行环境 | 单容器非 root 运行（Node.js 24 LTS）；现代浏览器（IndexedDB + Service Worker） |

## 文档导航

| 文档 | 说明 |
| --- | --- |
| [部署指南](docs/deployment.md) | Docker Compose 与 pnpm 部署、环境变量、反向代理、定时备份、恢复与升级 |
| [使用指南](docs/usage.md) | 任务组织、快捷键、拖拽排序、重复规则、图片附件、备份与推送 |
| [MCP 接入指南](docs/mcp.md) | Streamable HTTP 端点、权限分级、Codex 配置、连接诊断与工具参数 |
| [变更日志](CHANGELOG.md) | 各版本的新增功能、调整与问题修复记录 |

## 常见问题

<details>
<summary>如何切换账号？</summary>

点击侧栏底部的「切换账号」，或在登录页选择已记住的账号即可快速切换；也可选择登录其他账号。

</details>

<details>
<summary>忘记密码或丢失两步验证设备怎么办？</summary>

可使用已绑定的一次性备用码或通行密钥登录。若忘记密码且无法登录，可通过已保存的恢复密钥在登录页「恢复账户」重设密码；重设后原有登录会话、通行密钥、两步验证凭据与应用连接都会失效。

</details>

<details>
<summary>图片附件有什么限制？如何完整备份与迁移？</summary>

仅保存压缩后的 WebP、PNG 或 JPEG 图片；单张不超过 3 MiB，单个事项最多 20 张，单个账号最多 1000 张且总计不超过 64 MiB。离线添加的图片会在联网并打开应用后自动续传。只有 ZIP 备份包含图片，请在「设置 → 通用 → 数据与清理」导出或导入 ZIP。

</details>

<details>
<summary>iPhone / iPad 如何开启到期提醒推送？</summary>

请先在 Safari 中将站点「添加到主屏幕」，再从主屏幕图标打开 MinTODO，进入「设置 → 通用 → 提醒推送」开启通知。推送投递需要服务器与设备均保持联网，实际送达时间取决于系统推送服务。

</details>

<details>
<summary>删除的事项或列表可以找回吗？</summary>

可以在「设置 → 回收站」中恢复。回收站默认保留 30 天，也可按需调整为 7 天、365 天、永久保留或关闭（关闭后删除将直接永久删除）。

</details>

## 开源许可与致谢

MinTODO 基于 [GNU Affero General Public License v3.0](LICENSE) 开源。

感谢以下开源项目：[Fastify](https://fastify.dev/)（MIT）、[React](https://react.dev/)（MIT）、[Dexie.js](https://dexie.org/)（Apache-2.0）、[shadcn/ui](https://ui.shadcn.com/)（MIT）、[Lucide React](https://lucide.dev/)（ISC）与 [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)（MIT）。
