# AGENTS.md

## 项目概述

MinTODO 是一个轻量级自托管多用户待办 PWA，采用单进程 Node.js（Fastify + 内置 SQLite）与 React 19 / Vite 前端架构，支持离线优先同步、Web Push 提醒以及 Streamable HTTP MCP 接入。

项目介绍与使用、部署、MCP 参数说明分别见 [README.md](README.md)、[docs/deployment.md](docs/deployment.md)、[docs/usage.md](docs/usage.md) 与 [docs/mcp.md](docs/mcp.md)，本文件仅维护面向代码修改与验证的约束。

## 仓库结构

- `src/` — React 19 + Tailwind CSS v4 + shadcn/ui 前端代码（主工作区 `src/Workspace.tsx`、详情面板 `src/Details.tsx`、设置页 `src/Settings.tsx`、登录与恢复 `src/Auth.tsx`、离线缓存与同步 `src/cache.ts`、图片附件缓存与离线队列 `src/attachment-cache.ts`、通用组件 `src/components/` 与工具库 `src/lib/`）
- `server/` — Fastify 后端服务（入口 `server/main.ts`、`server/app.ts`、SQLite 存储 `server/store.ts`、鉴权与安全 `server/auth.ts` / `server/auth-security.ts` / `server/auth-secrets.ts`、图片附件 `server/attachments.ts`、MCP 端点 `server/mcp.ts` 与 `server/mcp/`、推送 `server/push.ts`、导出 `server/export.ts`、在线备份 `server/backup.ts` / `server/backup-zip.ts`、日志 `server/log.ts` 与版本解析 `server/version.ts`）
- `shared/` — 前后端共享的 Zod Schema、领域模型与命令执行引擎（`shared/model.ts`、`shared/preferences.ts`、`shared/attachments.ts`、`shared/backup.ts`、`shared/security.ts`、`shared/completions.ts`），前端离线队列与服务端写入共用同一套确定性状态机
- `scripts/` — 开发编排（`scripts/dev.mjs`）、PWA 外壳生成（`scripts/shell.mjs`）、Service Worker 脚本（`scripts/worker.js`）与 MCP 只读诊断脚本（`scripts/mcp-check.mjs`）
- `public/` — PWA 清单与平台图标资源（含无背景图标 `public/icon_freeform.svg`）
- `docs/` — 面向使用者的中英文专题文档（`docs/deployment.md` / `docs/deployment.en.md`、`docs/usage.md` / `docs/usage.en.md`、`docs/mcp.md` / `docs/mcp.en.md`）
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
pnpm backup        # 在线生成一致 SQLite 快照（node server/backup.ts）
pnpm mcp:check     # 运行 MCP 端点只读连接诊断（需 MINTODO_MCP_URL / MINTODO_TOKEN）
```

## 测试与验证

修改代码后按改动范围执行对应校验：

```bash
pnpm typecheck
pnpm build
pnpm test          # 串行运行单元测试与服务测试
```

- 涉及浏览器交互或 PWA 外壳的改动，在需要端到端验证时运行 `pnpm test:browser`（会先自动执行 `pnpm build`）。
- 修改 `compose.yaml` 或 `Dockerfile` 时，若本机已安装 Docker，须运行 `docker compose config` 校验配置。

## 已知坑与隐式约束

- **领域逻辑单源维护**：任务、列表、分区的校验与命令执行（含 `batch`、撤销与重复任务递推）集中在 `shared/model.ts`；新增或调整字段与操作时不要只在 `src/` 或 `server/` 单侧修改。`batch` 单次命令上限为 500 条。
- **默认「事项」分区机制**：每个列表（含收件箱）在创建与旧库迁移时都会拥有名为「事项」的实体 `Section`；创建未指定分区的任务或跨列表移动任务时，会在 `shared/model.ts` 中自动归入目标列表的首个实体分区。
- **同步协议版本校验**：`shared/model.ts` 中的 `SYNC_PROTOCOL` 与 `MIN_SYNC_PROTOCOL` 用于校验 PWA 与服务端的同步兼容性（前端通过 `X-MinTODO-Protocol` 请求头发送，服务端对同步/变更/偏好/回收站接口低于最低版本时返回 `426`）。仅当修改了 `shared/model.ts`、`shared/preferences.ts` 或同步接口导致旧版缓存 PWA 无法安全读写（如收紧必填/枚举约束、变更实体语义或迁移不向后兼容）时才递增两者；纯 UI、样式、构建或向后兼容调整不要递增，以免拦截仍可正常同步的离线客户端。
- **开发端口与 PWA 验证**：`pnpm dev` 在 `http://localhost:5173` 提供前端热更新调试，服务端（`pnpm start`）监听 `8788` 并默认读写 `data/mintodo.sqlite`；离线缓存、PWA 安装与 Web Push 需通过 `pnpm build` 生成完整资源后验证。
- **数据库迁移与修订裁剪**：服务端启动时在事务中自动执行数据库迁移，旧版本程序会拒绝打开已迁移的新版本数据库；服务端默认保留最近 500 条修订历史（回收站未过期记录额外保留），早于裁剪点的客户端同步自动回退为全量快照。
- **MCP 幂等性与权限边界**：`server/mcp.ts` 与 `server/mcp/` 按应用令牌权限（只读 / 读写禁止删除 / 完整读写）开放工具；写入重试沿用同一操作 ID，未指定 `id` 时服务端按操作 ID 确定性派生，调整写入工具时需保留该幂等约定。
- **完整构建依赖后处理脚本**：`pnpm build` 会在 `vite build` 后执行 `node scripts/shell.mjs` 生成 PWA 相关静态资源（`dist/sw.js` 与 `dist/VERSION`）；验证生产构建时不要只运行 `vite build`。
- **串行测试约定**：`pnpm test` 使用 `node --test --test-concurrency=1`，不要并行运行测试文件，以免引发本地文件或 SQLite 资源竞争。
- **日志约定**：服务端统一使用 `server/log.ts` 的 pino 实例（Fastify 通过 `loggerInstance` 共用），不要使用 `console.*`；模块日志带 `module` 字段，错误用 `{ err }` 传入以保留堆栈，不要记录密码、令牌、恢复密钥或任务内容。框架自带请求日志已关闭，由 `logRequest` 每请求输出一行；`hijack()` 的路由（SSE、MCP）不会触发 `onResponse`，需自行记录。`server/main.ts` 须先加载 `.env` 再动态导入 `log.ts`。测试中 `createApp(file, false)` 不输出日志。
- **移动端触控手势仲裁与防冲突**：全页面右滑返回由 `src/lib/useSwipeBack.ts` 统一接管（覆盖移动端列表、详情、子详情、窄屏独立页面层 `.settings-column` 与平板详情抽屉），在 iOS 上通过非 passive 的 `touchstart` 在左缘 `30px` 内调用 `preventDefault()` 拦截系统原生边缘返回（并对未滑动的左缘轻触在 `touchend` 补发点击，防止吞掉返回按钮/勾选框点击），结合 `useWorkspaceHistory` 栈深度校验与 `popstate` 监听防止双重动画与重复返回；不要在已存在任务行上恢复左右滑操作，也不要将窄屏设置页计入阻断返回手势的弹窗状态。触屏长按菜单与拖拽由 `src/lib/useWorkspaceDrag.ts` 的二阶段状态机统一协调（`WorkspaceActionMenu` 保持 `modal={false}`，`drag.canDrag` 仅拦截 `dialogOpen` 而不拦截上下文菜单，`useSwipeBack` 仅在 `drag.holdingMenu()` / `drag.dragging()` 时阻断而非整个 `holdingTouch()` 期间）。行内草稿框 `.draft-row` 切换层级会触发 `<input>` 跨树重挂载，触屏缩进/提升须用 `flushSync` 同步恢复焦点并由 `relocatingDraftRef` 屏蔽 `blurDraft`，避免移动端软键盘收起或误提交。
- **危险操作二次确认**：前端所有危险或不可逆操作（如删除任务/列表/分区/智能列表/用户、回收站永久删除、清理历史事项、覆盖导入、退出登录、撤销应用令牌等）均须经二次确认后才可执行，统一复用 `src/components/Common.tsx` 中的 `DangerConfirmContent` 配合 `AlertDialog`（或等效确认弹窗），不得点击危险按钮后直接触发破坏性请求。
- **全局统一自定义滚动条**：前端所有可滚动容器（主工作区、侧栏、详情面板、设置页、上下文菜单、弹窗内容区、选择器列表等）均须统一复用 `src/components/ScrollArea.tsx`（基于 `@base-ui/react/scroll-area`），不得在组件或样式中裸写 `overflow-y: auto` / `overflow: auto` 暴露浏览器原生滚动条（`textarea` 等原生表单控件除外）；菜单、弹窗等限高容器需将 `max-height` 与 `overflow-y: auto` 置于 `ScrollArea` 的 `viewportProps` 上，外层容器使用 `overflow: hidden` 保持圆角裁切。
- **附件存储与配额单源约束**：图片格式、单张 3 MiB、单事项 20 张、单账号 1000 张 / 64 MiB 及 ZIP 96 MiB 上限集中定义在 `shared/attachments.ts`；前端在独立 IndexedDB 库 `mintodo-attachments`（`src/attachment-cache.ts`）维护缓存与离线上传/删除队列；调整附件能力时须同步兼顾 `server/attachments.ts`、`server/backup-zip.ts` 与 MCP `read_task_image`。
- **版本号解析顺序**：`server/version.ts` 在 Git 仓库内优先从 `vMAJOR.MINOR.PATCH` 标签与 `HEAD` 提交哈希派生版本号，无 `.git` 时依次回退 `APP_VERSION`、`dist/VERSION` 与 `package.json`；不要仅修改 `package.json` 的 `version` 以期变更运行期版本。
- **界面文案与多语言映射**：前端默认以简体中文为键，由 `src/lib/i18n.ts` 与 `src/lib/translations.ts` 映射繁体中文与英文；新增或修改面向用户的 UI 文案时须同步维护 `src/lib/translations.ts`。

## 其他要求

### 按钮高度与样式

- 复用 `src/components/ui/button.tsx` 的 `Button`。同一操作组使用相同的 `size`。设置卡片、普通表单弹窗和登录安全操作使用 `size="small"`，最小高度由 `src/style.css` 中的 `--button-small-height` 统一控制，当前为 32px。共享 `Modal` 的标题栏关闭按钮使用同样边长的方形按钮。
- **高亮**使用默认的 `variant="default"`，以主题强调色突出组内主要操作，如保存、生成激活码。
- **普通**使用 `variant="secondary"`，以中性色实底显示次要操作，如复制、下载、编辑。
- **Ghost** 使用 `variant="ghost"`，默认背景透明，用于取消、关闭、跳过等退出或低优先级操作。
- 带文字的操作按钮用 Lucide 图标，放在文字前并标记 `data-icon="inline-start"`。取消和关闭统一使用 `X`，纯图标按钮提供 `aria-label`。危险确认使用 `DangerConfirmContent` 的专用样式。

### 环境变量示例

新增、删除或调整环境变量、默认值或注释时，同步维护中文 `.env.example` 和英文 `.env.en.example`。两份示例的分组、变量顺序、示例值、注释状态和说明语义须一致，并按服务端和 Compose 的实际行为核对默认值。

### CHANGELOG.md

每次对代码进行实质性改动后，在 CHANGELOG.md 的 Unreleased（或“未发布”）区记录变更：

1. **只记录用户可感知的变化**：保留新功能、行为变更、问题修复、破坏性变更与重要性能优化；删除构建配置、CI/CD、日志/调试、重构、测试或纯内部实现细节。
2. **合并同一功能的多次调整**：若 Unreleased 区已存在同一功能或同一问题的记录，直接更新或合并为最终效果，不追加重复或中间过程的条目。
3. **保持简洁与去重**：按变化类型（如 `Added`、`Changed`、`Fixed`、`Removed`，或相应中文）归类，用面向用户/调用方的语言描述最终结果，不贴提交哈希或中间试错过程。

### 文档同步

- 调整部署方式、MCP 接口或用户可见交互时，须同步更新中英文双语文档（`README.md` 与 `README.en.md`，以及 `docs/*.md` 与对应 `docs/*.en.md`），保持结构、默认值、命令与链接一致。
- `AGENTS.md` 仅维护中文版本；所有面向使用者的中英文文档均不得链接 `AGENTS.md`。
