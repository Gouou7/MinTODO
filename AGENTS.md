# AGENTS.md

## 项目概述

MinTODO 是一个轻量级自托管多用户待办 PWA，采用单进程 Node.js（Fastify + 内置 SQLite）与 React 19 / Vite 前端架构，支持离线优先同步、Web Push 提醒以及 Streamable HTTP MCP 接入。

## 仓库结构

- `src/` — React 19 + Tailwind CSS v4 + shadcn/ui 前端代码（主工作区 `src/Workspace.tsx`、详情面板 `src/Details.tsx`、设置页 `src/Settings.tsx`、离线缓存与同步 `src/cache.ts`、通用组件 `src/components/` 与工具库 `src/lib/`）
- `server/` — Fastify 后端服务（入口 `server/main.ts`、`server/app.ts`、SQLite 存储 `server/store.ts`、鉴权 `server/auth.ts`、MCP 端点 `server/mcp.ts`、推送 `server/push.ts`、导出 `server/export.ts`、在线备份 `server/backup.ts`）
- `shared/` — 前后端共享的 Zod Schema、领域模型与命令执行引擎（如 `shared/model.ts`），前端离线队列与服务端写入共用同一套确定性状态机
- `scripts/` — 开发编排（`scripts/dev.mjs`）、PWA 外壳生成（`scripts/shell.mjs`）与 Service Worker 脚本（`scripts/worker.js`）
- `tests/` — `node:test` 测试套件（`tests/*.test.ts`）与 Playwright 浏览器测试（`tests/browser.mjs`）
- `design/` — 设计稿源文件（`design/MinTODO.fig`）
- `deploy/` — 部署与反向代理示例配置（如 `deploy/nginx.conf.example`）
- `dist/` — 前端生产构建产物（由 `pnpm build` 生成，勿手动修改）

## 开发环境与常用命令

环境要求：

- Node.js `>=24.10 <25`
- `pnpm`（仓库锁定 `pnpm@12.29.0`）

常用命令：

```bash
pnpm install       # 安装依赖
pnpm dev           # 启动前后端本地开发服务
pnpm typecheck     # TypeScript 类型检查（tsc --noEmit）
pnpm build         # 类型检查、Vite 打包并生成 PWA 外壳资源
pnpm start         # 直接运行服务端（node server/main.ts）
```

## 测试与验证

修改代码后按改动范围执行对应校验：

```bash
pnpm typecheck
pnpm build
pnpm test          # 串行运行单元测试与服务测试
```

- 涉及浏览器交互或 PWA 外壳的改动，在需要端到端验证时运行 `pnpm test:browser`（会先自动执行 `pnpm build`）。

## 已知坑与隐式约束

- **领域逻辑单源维护**：任务、列表、分区的校验与命令执行（含 `batch`、撤销与重复任务递推）集中在 `shared/model.ts`；新增或调整字段与操作时不要只在 `src/` 或 `server/` 单侧修改。`batch` 单次命令上限为 500 条。
- **默认「事项」分区机制**：列表中未归属分区的任务在数据层为 `sectionId: null`（UI 展示为「事项」）；对其重命名时需在首部创建实体 `Section` 并将同列表下 `sectionId === null` 的任务批量迁入该分区。
- **开发端口与 PWA 验证**：`pnpm dev` 在 `http://localhost:5173` 提供前端热更新调试，服务端（`pnpm start`）监听 `8788` 并默认读写 `data/mintodo.sqlite`；离线缓存、PWA 安装与 Web Push 需通过 `pnpm build` 生成完整资源后验证。
- **数据库迁移与修订裁剪**：服务端启动时在事务中自动执行数据库迁移，旧版本程序会拒绝打开已迁移的新版本数据库；服务端默认保留最近 500 条修订历史（回收站未过期记录额外保留），早于裁剪点的客户端同步自动回退为全量快照。
- **MCP 幂等性与权限边界**：`server/mcp.ts` 按应用令牌权限（只读 / 读写禁止删除 / 完整读写）开放工具；写入重试沿用同一操作 ID，未指定 `id` 时服务端按操作 ID 确定性派生，调整写入工具时需保留该幂等约定。
- **完整构建依赖后处理脚本**：`pnpm build` 会在 `vite build` 后执行 `node scripts/shell.mjs` 生成 PWA 相关静态资源；验证生产构建时不要只运行 `vite build`。
- **串行测试约定**：`pnpm test` 使用 `node --test --test-concurrency=1`，不要并行运行测试文件，以免引发本地文件或 SQLite 资源竞争。

## 其他要求

### CHANGELOG.md

每次对代码进行实质性改动后，在 CHANGELOG.md 的 Unreleased（或“未发布”）区记录变更：

1. **只记录用户可感知的变化**：保留新功能、行为变更、问题修复、破坏性变更与重要性能优化；删除构建配置、CI/CD、日志/调试、重构、测试或纯内部实现细节。
2. **合并同一功能的多次调整**：若 Unreleased 区已存在同一功能或同一问题的记录，直接更新或合并为最终效果，不追加重复或中间过程的条目。
3. **保持简洁与去重**：按变化类型（如 `Added`、`Changed`、`Fixed`、`Removed`，或相应中文）归类，用面向用户/调用方的语言描述最终结果，不贴提交哈希或中间试错过程。