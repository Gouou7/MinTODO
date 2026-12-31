# 部署指南

[返回项目说明](../README.md) · [使用指南](usage.md) · [MCP 接入指南](mcp.md) | [English](deployment.en.md)

本文介绍如何使用 Docker Compose 或 `pnpm` 部署、备份、恢复和升级 MinTODO。命令在仓库根目录执行。

## 部署 MinTODO

生产部署建议使用 **Docker Engine + Docker Compose v2**，并在前置配置 **HTTPS 反向代理**（如 Nginx、Caddy）。

### 1. 配置环境变量并启动

```bash
cp .env.example .env
# 按需编辑 .env 后启动
docker compose up -d
docker compose ps
```

> [!NOTE]
> - 仓库的 [`compose.yaml`](../compose.yaml) 默认拉取 Docker Hub 预构建的多平台镜像 `gouou7/mintodo:latest`（支持 `linux/amd64`、`linux/arm64`，也可固定为具体版本标签）；如需从当前源码本地构建镜像，见[从源码本地构建镜像](#从源码本地构建镜像)。
> - 服务发布到宿主机的 `127.0.0.1`，端口由 `.env` 中的 `HOST_PORT` 指定，默认为 `8788`。可通过 `curl http://127.0.0.1:8788/api/health` 检查服务状态，使用自定义端口时替换命令中的 `8788`。

完整配置示例见[中文版](../.env.example)和[英文版](../.env.en.example)。下表列出常用环境变量。

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST_PORT` | `8788` | Compose 发布到宿主机 `127.0.0.1` 的端口 |
| `PUID` / `PGID` | `1000` / `1000` | 容器进程的数字 UID / GID，可与宿主机账号匹配 |
| `VAPID_SUBJECT` | `mailto:admin@example.com` | Web Push 推送服务的管理员联系邮箱，需保留 `mailto:` 前缀；使用推送提醒时请填写真实邮箱，避免被推送服务商拒收 |
| `ALLOW_REGISTRATION` | `false` | 是否开放公开注册。管理员可在「设置 → 管理员设置 → 新增用户」生成激活码 |
| `TOTP_ENCRYPTION_KEY` | 空 | 两步验证种子的服务端加密密钥。启用两步验证前，用 `openssl rand -hex 32` 生成 64 位十六进制字符串并填入 |
| `LOG_LEVEL` | `info` | 日志级别：`trace`、`debug`、`info`、`warn`、`error`、`fatal`、`silent`；排查问题时可临时设为 `debug` |
| `LOG_FORMAT` | `pretty` | 日志格式：`pretty` 输出单行可读文本（终端下带颜色）；`json` 输出结构化日志，便于 Loki、ELK 等采集 |

> [!TIP]
> 使用 `docker compose logs -f mintodo` 查看日志。每个 API 请求输出一行（方法、路径、状态码、耗时、用户 ID、客户端 IP 及失败原因），并带有请求 ID；该 ID 会通过 `X-Request-Id` 响应头返回，反向代理传入合法的 `X-Request-Id` 时沿用其值，便于串联代理与应用日志。URL 中的令牌等敏感参数会自动脱敏。

如需与宿主机账号匹配，在 `.env` 中分别填入 `id -u` 和 `id -g` 的输出。保留原有命名卷并更改运行身份时，先停止主服务和已启用的备份服务，再调整数据卷的所有权。全新部署使用自定义身份时，也应在首次启动前执行这一步。以下示例使用 `1001:1001`，请替换为实际配置值。命令需要镜像已通过 `docker compose build` 或 `docker compose pull` 准备好。

```bash
docker compose run --rm --no-deps --user root mintodo chown -R 1001:1001 /data
docker compose up -d
```

### 2. 配置 HTTPS 反向代理

参考 [`deploy/nginx.conf.example`](../deploy/nginx.conf.example) 将独立域名（或子域名）的**根路径**全部反向代理至宿主机的 `127.0.0.1:8788`（包含 `/api` 与 `/mcp`），并注意：

- 如果设置了 `HOST_PORT`，将反向代理配置中的所有上游端口改为该值。
- 保留原始 `Host` 头（例如 Nginx 的 `proxy_set_header Host $http_host;`）并清空客户端伪造的 `X-Forwarded-Host`
- 将 `X-Forwarded-Proto` 设置为 `https`（例如 `proxy_set_header X-Forwarded-Proto $scheme;`）
- 为实时同步 SSE 端点 `/api/events` 关闭代理缓冲（`proxy_buffering off;`）并延长读超时
- 若代理限制请求体大小，将 `/api/account/import-zip` 的上限设为 96 MiB。示例配置已为备份导入单独设置上限。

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

## 从源码本地构建镜像

如需从当前源码本地构建镜像而不是拉取 Docker Hub 预构建镜像，请在 [`compose.yaml`](../compose.yaml) 中注释掉 `image: gouou7/mintodo:latest`，取消注释 `build: .`，然后执行：

```bash
docker compose up --build -d
```

若同时启用了定时备份，也请在 `compose.backup.yaml` 中同步切换为 `build: .`，并执行 `docker compose -f compose.yaml -f compose.backup.yaml up --build -d`。

## 本地运行（pnpm）

如需在不使用 Docker 的环境中直接运行，需要安装 Node.js `>=24.10 <25`（24 LTS）与 `pnpm`：

```bash
pnpm install
pnpm build
pnpm start
```

启动后访问 `http://localhost:8788`。生产环境部署时仍建议前置 HTTPS 反向代理，并按上文说明配置环境变量（如 `TOTP_ENCRYPTION_KEY`、`VAPID_SUBJECT`）。

## 备份、恢复与升级

数据库、会话、推送密钥与投递记录均持久化在 `mintodo-data` 卷中。服务端默认保留最近 500 条修订历史用于增量同步与去重，并额外保留回收站内未过期的记录。客户端的同步游标早于裁剪点时会改用全量快照。

### 手动在线备份

在线备份通过 SQLite 备份 API 生成一致快照并校验完整性（目标文件需尚未存在）：

```bash
docker compose exec mintodo node server/backup.ts /tmp/mintodo-backup.sqlite
docker compose cp mintodo:/tmp/mintodo-backup.sqlite ./mintodo-backup.sqlite
```

### 可选定时备份

默认部署只运行 MinTODO。需要定时备份时，将下面的配置保存为仓库根目录下的 `compose.backup.yaml`，与 `compose.yaml` 一起使用。

```yaml
services:
  backup:
    image: gouou7/mintodo:latest
    # build: .
    user: "${PUID:-1000}:${PGID:-1000}"
    init: true
    restart: unless-stopped
    depends_on:
      mintodo:
        condition: service_healthy
    environment:
      DB_PATH: /data/mintodo.sqlite
      BACKUP_KEEP: ${BACKUP_KEEP:-14}
      BACKUP_INTERVAL_SECONDS: ${BACKUP_INTERVAL_SECONDS:-86400}
      LOG_LEVEL: ${LOG_LEVEL:-info}
      LOG_FORMAT: ${LOG_FORMAT:-pretty}
    volumes:
      - mintodo-data:/data:ro
      - mintodo-backups:/backups
    command:
      - sh
      - -c
      - |
        while true; do
          file="/backups/mintodo-$$(date -u +%Y%m%dT%H%M%SZ).sqlite"
          if node server/backup.ts "$$file"; then
            ls -1t /backups/mintodo-*.sqlite | tail -n +$$((BACKUP_KEEP + 1)) | xargs -r rm -f
          fi
          sleep "$$BACKUP_INTERVAL_SECONDS"
        done
volumes:
  mintodo-backups:
```

默认使用 Docker Hub 预构建镜像，若主服务已切换为本地源码构建，也将备份服务的 `image` 注释并取消注释 `build: .`。首次启用时，先准备好镜像和备份卷，再启动备份服务。使用预构建镜像执行下面的命令；本地构建时将第一条命令中的 `pull` 换成 `build`。如果设置了自定义运行身份，请将 `1000:1000` 替换为实际的 UID 和 GID。变更已有备份容器的身份时，应先停止备份服务，并对备份卷执行相同的权限调整。

```bash
docker compose -f compose.yaml -f compose.backup.yaml pull
docker compose -f compose.yaml -f compose.backup.yaml run --rm --no-deps --user root backup chown -R 1000:1000 /backups
docker compose -f compose.yaml -f compose.backup.yaml up -d
docker compose -f compose.yaml -f compose.backup.yaml logs backup
```

备份容器等待主服务健康后启动，启动时立即尝试备份。备份存入 `mintodo-backups` 卷，日志出现 `backup completed` 表示备份已通过完整性校验。已启用备份的部署沿用原 Compose 项目名即可复用备份卷。

| 可在 `.env` 中设置 | 默认值 | 说明 |
| --- | --- | --- |
| `BACKUP_KEEP` | `14` | 成功备份后保留的最新快照份数，使用正整数 |
| `BACKUP_INTERVAL_SECONDS` | `86400` | 每次备份尝试结束后等待的秒数，使用正整数 |

用 `docker compose -f compose.yaml -f compose.backup.yaml exec backup ls -1t /backups` 查看快照。将下面的 `文件名` 替换为选中的快照名称，再复制到宿主机。

```bash
docker compose -f compose.yaml -f compose.backup.yaml cp 'backup:/backups/文件名' ./mintodo-backup.sqlite
```

### 从备份恢复

恢复前先停止服务并保留原卷，再通过空的新数据卷导入备份，避免原库 WAL 文件干扰。以下示例使用独立的 Compose 项目名创建新卷。若配置了自定义 UID/GID，在导入前执行上文的数据卷权限调整命令，并加上 `-p mintodo-restored` 使用同一个新卷。

```bash
docker compose stop mintodo
docker compose -p mintodo-restored pull
docker compose -p mintodo-restored run --rm --no-deps -T mintodo sh -c 'cat > /data/mintodo.sqlite' < mintodo-backup.sqlite
docker compose -p mintodo-restored up -d
```

### 版本升级

升级前建议先制作备份，再拉取最新镜像并启动容器。程序启动时会在事务中自动执行数据库迁移，旧版本程序会拒绝打开已迁移的新版本数据库。

```bash
docker compose pull
docker compose up -d
```

若使用本地源码构建，请改用 `docker compose up --build -d`。已启用定时备份时，升级命令也应带上 `-f compose.yaml -f compose.backup.yaml`，以便同步更新备份容器。
