# MinTODO

MinTODO 是自托管的多用户待办 PWA。可以用列表、分区和多级子事项整理任务，在已记住的设备上离线编辑，再通过 HTTP MCP 让 Agent 读取和更新同一份待办。

## Docker 部署

需要 Docker Compose、域名和 HTTPS 反向代理。`VAPID_SUBJECT` 填写负责推送服务的联系邮箱，保留 `mailto:` 前缀；`ALLOW_REGISTRATION` 控制是否开放公开注册，默认 `false`（关闭时由管理员在「设置 → 管理员设置」生成激活码添加新用户）。

```bash
cp .env.example .env
# 编辑 .env 后启动
docker compose up --build -d
docker compose ps
```

将该域名的全部请求反向代理至主机的 `127.0.0.1:8788`，保留请求的 `Host` 并将 `X-Forwarded-Proto` 设置为 `https`。首次访问创建管理员并保存恢复密钥。关闭公开注册时，在「设置 → 管理员设置」为其他用户指定用户名生成激活码，也可管理（禁用、启用或删除）已有用户。用户可在登录页点击「注册」或「忘记密码」，已记住的多个账号可在工作区侧栏底部或登录页快速切换。账号、设备和应用令牌独立于 MintNotes。任务、备份及浏览器缓存包含可读内容，请将数据卷与记住的设备交由可信用户管理。

## 使用

- 点击顶部「新建事项」或列表中的空白处添加事项。在具体列表中，点击「新建分区」可创建分区。输入标题后按回车连续添加，也可粘贴多行文本。输入「明天下午3点 开组会 #科研」会显示可取消的日期、时间和标签识别结果。用顶部搜索栏查找当前视图的事项，或按 `Ctrl+K`（macOS 用 `⌘K`）打开命令面板。
- 手动排序时，直接拖动任务行即可跨层级排序，触屏上先长按。松开到任务中央会将拖动的事项放为它的子项，插入线表示松开后的顺序和层级。自建列表和分区也可以直接拖动排序。
- 工作区、设置和弹窗中的滚动条会随鼠标或触控切换。普通滚动时滑块的宽度和颜色保持不变。鼠标点击轨道会向点击方向平滑翻一页，开启「减少动态效果」时直接到达该位置。键盘可聚焦滑块后使用方向键和翻页键，触控长列表可拖动滑块快滚。「设置 → 通用 → 滚动条」可选择自适应、始终显示或系统原生。
- 子事项默认展开，手动折叠后会同步到同账号的其他设备。任务完成后留在原位，切换视图或重新打开后隐藏。未完成的父项仍显示全部子项。「设置 → 通用 → 显示已完成任务」可显示历史任务。
- 单个事项勾选后直接显示对号。父项的进度圆按已完成叶子数计算，勾选可完成整组，再点一次重开全部。可从操作提示撤销勾选，也可按 `Ctrl+Z`（macOS 用 `⌘Z`）。
- 「今天」包括逾期事项。「计划」按截止日期分组。打开「显示已完成任务」后，「今天」额外列出当天完成的事项。全天日期保留原日历日期，有具体时间的事项按查看设备的时区归入对应日期。
- 每日、每周和每月重复均按原计划递推一期。完成后保留本次记录，下一期子树重新开始。每条分支可设置一条重复规则。父项仍在进行时，下一期留在父项下，旧一期移到列表的已完成事项；父项已整组完成时，下一期从同一分区的顶层开始。
- 在浏览器菜单中安装 PWA。iPhone 或 iPad 先添加到主屏幕，再打开「设置 → 设备与通知 → 开启通知」。服务器与设备需要联网才能投递，具体显示时间取决于系统推送服务。地点用于记录地址。
- 离线编辑保存在当前账号的 IndexedDB，恢复网络后自动同步。不同字段的变更自动合并，冲突时可查看两个版本并选择。切换账号后，待同步操作保留在原账号内。
- 右键（触屏上长按）列表标题、画布空白处、分区标题或侧栏列表项可排序、展开或折叠子事项、重命名/删除以及从模板新建。右键（触屏上长按）事项可编辑、改期、移动或保存为模板。键盘可用 `Shift+F10` 或菜单键。侧栏「智能列表」旁的「＋」用于新建，专注模式在命令面板中切换。到「设置 → 回收站」可恢复 30 天内删除的记录。

## Agent 接入

在「设置 → 应用连接」创建「只读」「读写（禁止删除）」或「完整读写」令牌，复制一次性显示的完整值。在支持 Streamable HTTP 的 MCP 客户端中配置下列参数。

| 参数   | 值                                 |
| ------ | ---------------------------------- |
| 地址   | `https://todo.example.com/mcp`     |
| 传输   | Streamable HTTP                    |
| 请求头 | `Authorization: Bearer <应用令牌>` |

只读连接提供 `lists`、`search_tasks`、`get_subtree`、`agenda`、`changes_since`、`list_tags`、`list_templates`、`list_trash`，以及 `mintodo://today`、`mintodo://lists` 资源和规划/拆解提示词。读写（禁止删除）连接另外提供 `change_item`（不含删除）、`batch_items`、`create_from_template`、`save_template`、`restore_trash` 和非删除类的 `undo_operation`。完整读写连接额外开放删除、`delete_template` 与完整 `undo_operation`。写入重试请沿用同一个操作 ID（未指定 `id` 时服务端会按操作 ID 确定性派生，避免重复创建）。应用连接会记录最近使用时间，并可在设置中单独撤销。

## 备份、恢复与升级

数据库、会话、推送密钥及投递记录均持久化在 `mintodo-data` 卷中。在线备份通过 SQLite 备份 API 生成一致快照并检查完整性，目标文件需尚未存在。以下命令将备份复制到主机。

```bash
docker compose exec mintodo node server/backup.ts /tmp/mintodo-backup.sqlite
docker compose cp mintodo:/tmp/mintodo-backup.sqlite ./mintodo-backup.sqlite
```

如需定时自动备份并轮换保留（默认每 24 小时一次、保留最近 14 份至 `mintodo-backups` 卷），可启用内置的 `backup` profile：

```bash
docker compose --profile backup up --build -d
```

服务端默认保留最近 500 条修订历史用于增量同步与去重（回收站内未过期删除记录会额外保留）；早于已裁剪版本的增量同步会自动回退为全量快照。

恢复前停止服务并保留原卷。使用空的新数据卷，通过同一 Compose 服务将备份放入该卷，之后再启动。这可以避免原数据库的 WAL 文件干扰恢复。以下示例使用另一个 Compose 项目名称创建独立卷。

```bash
docker compose stop mintodo
docker compose -p mintodo-restored build
docker compose -p mintodo-restored run --rm --no-deps -T mintodo sh -c 'cat > /data/mintodo.sqlite' < mintodo-backup.sqlite
docker compose -p mintodo-restored up --build -d
```

升级前制作备份，再运行 `docker compose up --build -d`。程序启动时在事务中应用数据库迁移，较旧的程序会拒绝打开更新版本的数据库。

## 本地运行

使用 Node.js 24.10 或更新的 24.x 版本。

```bash
npm ci
npm run build
npm start
```

打开 [本地 MinTODO](http://localhost:8788)。默认数据库为 `data/mintodo.sqlite`。前端开发可用 `npm run dev`，在 [开发页面](http://localhost:5173) 调试。离线缓存、安装和推送使用生产构建验证。
