# 部署、配置与运维指南

本文档汇总 DataChat 的环境变量说明、Docker Compose 部署、模型服务与冒烟校验、权限与治理功能配置、备份恢复及 NL2SQL 金标集评估。

---

## 环境变量

根目录 `.env.example` 用于本地开发，`deploy/env.example` 用于 Docker Compose 部署。

`APP_SECRET` 必须至少 32 个字符，可用 `openssl rand -hex 32` 生成。

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `APP_SECRET` | 是 | 会话签名与敏感配置加密密钥，≥ 32 字符 |
| `ADMIN_PASSWORD` | 首次启动必填 | ≥ 8 位管理员初始密码；仅在空库首次 bootstrap 时生效 |
| `ADMIN_USERNAME` | 否 | 首个管理员用户名，默认 `admin` |
| `PORT` | 否 | 后端服务端口，默认 `8080` |
| `WEB_PORT` | 否 | 前端端口，默认 `5173`；Docker 下同时作为对外映射端口 |
| `DATA_DIR` | 否 | 数据目录，默认 `./data`（SQLite、artifact、上传文件、agent 认证缓存） |
| `LOG_LEVEL` | 否 | 日志级别，默认 `info` |
| `SILICONFLOW_API_KEY` | 否 | 默认模型密钥；缺失时可启动但 `/api/models` 返回 `configured:false` |
| `SILICONFLOW_BASE_URL` | 否 | 默认 `https://api.siliconflow.cn/v1` |
| `APP_ORIGIN` | 否 | 浏览器访问的完整 origin（含端口，多个用逗号分隔）；不匹配会被 CSRF 拒绝 |
| `COOKIE_SECURE` | 否 | 会话 Cookie 是否带 `Secure`；留空时按 `APP_ORIGIN` 自动判断（`http`→`false`，`https`→`true`） |
| `TRUST_PROXY` | 否 | 位于 nginx / 反向代理后设为 `true`，用于读取 `X-Forwarded-*` |
| `QUERY_PREVIEW_ROWS` | 否 | 结果预览行数上限，默认 `200` |
| `QUERY_MAX_ROWS` | 否 | 单次查询最大保留行数，默认 `100000` |
| `QUERY_TIMEOUT_MS` | 否 | 单次查询超时（ms），默认 `30000` |
| `RETENTION_SWEEP_HOURS` | 否 | 定时清理检查间隔（小时），默认 `0`（关闭） |
| `DATASOURCE_PLUGINS` | 否 | 逗号分隔的数据源驱动插件模块名或 ESM 文件路径白名单（详见 [插件开发指南](datasource-plugin-guide.md)） |
| `DATASOURCE_PLUGINS_STRICT` | 否 | 设为 `true` 时，任一配置的数据源插件加载失败会直接阻止服务启动，默认 `false` |
| `ALLOW_PLUGIN_UPLOAD` | 否 | 是否允许管理员在「管理 → 数据源 → 驱动插件」界面离线上传驱动包，默认 `true`（高安全环境可设 `false`） |
| `APP_TITLE` | 否 | 自定义应用标题（留空默认 `DataChat`），运行时生效，无需重新构建镜像 |
| `APP_SUBTITLE` | 否 | 自定义侧边栏副标题（留空默认 `数据工作台`） |
| `APP_ICON` | 否 | 自定义品牌图标，支持 `http(s)://` URL、站点相对路径（如 `/custom/logo.svg`）或服务端容器/本地图片文件路径（如 `/data/branding/logo.png`，支持 `.svg`/`.png`/`.jpg`/`.webp`/`.ico`/`.gif`，≤ 5 MB）；留空默认 `/logo.svg` |
| `APP_FAVICON` | 否 | 自定义浏览器标签页图标，规则同 `APP_ICON`；留空时若已配 `APP_ICON` 则自动复用，均未配时默认 `/favicon.svg` |
| `WATERMARK_ENABLED` | 否 | 是否启用全局页面水印（`true`/`false`/`1`/`0`），默认 `false`，运行时生效 |
| `WATERMARK_TEXT` | 否 | 水印主文案（1–120 字符，支持 `\n` 分行，最多 3 行）；留空时默认复用 `APP_TITLE`（默认 `DataChat`） |
| `WATERMARK_SHOW_USER` | 否 | 水印是否附带当前登录用户信息（`显示名 (用户名)`），默认 `true`（未登录页面不显示） |
| `WATERMARK_SHOW_TIME` | 否 | 水印是否附带本地日期（`YYYY-MM-DD`），默认 `false` |
| `WATERMARK_OPACITY` | 否 | 水印透明度（`0.02`–`0.5`），默认 `0.08` |
| `WATERMARK_FONT_SIZE` | 否 | 水印主文字号（整数 `10`–`48` px），默认 `14` |
| `WATERMARK_ANGLE` | 否 | 水印旋转角度（整数 `-90`–`90` 度），默认 `-24` |
| `WATERMARK_GAP_X` | 否 | 水印水平平铺间距（整数 `80`–`600` px），默认 `220` |
| `WATERMARK_GAP_Y` | 否 | 水印垂直平铺间距（整数 `60`–`600` px），默认 `150` |
| `BILI_NATIVE_PI` | 否 | 设为 `0` 可关闭内置 `billion-context` 上下文压缩插件 |
| `COMPOSE_PROFILES` | 否 | 设为 `sandbox` 时，执行 `docker compose up -d` 会一并启动无网 Python 沙盒容器（等价于传 `--profile sandbox`） |
| `CODE_ANALYSIS_ENABLED` | 否 | 是否允许对话在隔离沙盒内执行即席 Python 代码分析（`python_analyze`），默认 `false` |
| `SKILL_SCRIPTS_ENABLED` | 否 | 是否允许执行已审核的技能 Python 脚本（`run_skill_script`），默认 `false` |
| `SKILL_SANDBOX_URL` | 否 | 沙盒服务地址（Docker Compose 默认通过共享卷 `unix:///run/datachat-sandbox/sandbox.sock` 连接；本地联调可用 `http://127.0.0.1:8090`） |
| `SKILL_SANDBOX_TOKEN` | 否 | 沙盒 HTTP Bearer 鉴权密钥（Compose Unix Socket 无网模式下可留空） |

---

## Docker Compose 部署

单机默认部署由 `server`（Node + Pi SDK + SQLite）、`web`（PC 端 nginx 托管 SPA 并反代 `/api`）和 `mobile`（移动端 H5 nginx 托管 SPA 并反代 `/api`）组成；如需启用 Python 代码分析或技能脚本执行，可按需开启 `sandbox` profile（无网络隔离容器）：

```bash
cp deploy/env.example .env
# 必填：APP_SECRET（>=32 字符）、ADMIN_PASSWORD（>=8 字符）
# 生产环境务必设置 APP_ORIGIN 为实际访问地址（包含端口）
docker compose up -d --build

# 如需同时启用隔离 Python 沙盒，先在 .env 设置：
#   CODE_ANALYSIS_ENABLED=true（按需还可加 SKILL_SCRIPTS_ENABLED=true）
#   以及 COMPOSE_PROFILES=sandbox（或启动时传入 --profile sandbox）
docker compose --profile sandbox up -d --build
```

### 自动发布多架构镜像（GHCR 与 Docker Hub）

仓库已内置两条镜像发布 workflow，支持 `linux/amd64` + `linux/arm64` 双架构增量分层发布：

- **服务端生产依赖基础镜像（[`docker-base.yml`](../.github/workflows/docker-base.yml) + [`deploy/Dockerfile.base`](../deploy/Dockerfile.base)）**：仅包含 `@datachat/server` 生产依赖（剔除前端与开发测试依赖，使用 `COPY --chown=node:node` 避免 OverlayFS 双倍拷贝），按 [`deploy/base-hash.sh`](../deploy/base-hash.sh) 生成内容哈希标签 `datachat-server-base:deps-<hash>`。仅在 `pnpm-lock.yaml`、`package.json` 或 `Dockerfile.base` 变更时自动重建。
- **应用镜像（[`docker.yml`](../.github/workflows/docker.yml) + [`deploy/Dockerfile`](../deploy/Dockerfile) + [`deploy/Dockerfile.sandbox`](../deploy/Dockerfile.sandbox)）**：推送版本标签（如 `git tag v0.2.0 && git push origin v0.2.0`）或在 GitHub Actions 手动运行 **Docker Images** workflow 时，`prepare-base` 作业会自动复用（或在缺失时补建）对应 `deps-<hash>` 基础镜像，并并行构建发布 `datachat-server`、`datachat-web`、`datachat-mobile` 与 `datachat-sandbox`；业务代码变更时 `datachat-server` 只叠加约 2–5 MB 的编译产物层，线上 `docker compose pull` 自动复用底层依赖缓存。
- **GitHub Container Registry（GHCR，零配置默认开启）**：自动推送至 `ghcr.io/<owner>/datachat-server-base`、`ghcr.io/<owner>/datachat-server`、`ghcr.io/<owner>/datachat-web`、`ghcr.io/<owner>/datachat-mobile` 与 `ghcr.io/<owner>/datachat-sandbox`。
- **Docker Hub（可选双推）**：在 GitHub 仓库的 `Settings → Secrets and variables → Actions` 中添加两个 Secret：
  - `DOCKERHUB_USERNAME`：你的 Docker Hub 用户名
  - `DOCKERHUB_TOKEN`：在 Docker Hub 账号安全页创建的 Access Token（Read & Write 权限）
  配置完成后，同一套 workflow 会自动同时推送到 `docker.io/<DOCKERHUB_USERNAME>/datachat-server-base`、`datachat-server`、`datachat-web`、`datachat-mobile` 与 `datachat-sandbox`。
- **本地源码构建**：执行 `docker compose up -d --build` 无需配置外部基础镜像，`SERVER_BASE_IMAGE` 默认回退到 `deploy/Dockerfile` 内的本地 `runtime-base` 阶段；如启用 `sandbox` profile，同时构建 `deploy/Dockerfile.sandbox`。

### 使用离线/预构建镜像

```bash
# 构建机导出（如需沙盒一并加上 datachat-sandbox:<tag>）
docker save datachat-server:<tag> datachat-web:<tag> datachat-mobile:<tag> datachat-sandbox:<tag> | gzip -1 > datachat-images-<tag>.tar.gz

# 目标服务器加载并启动
docker load -i datachat-images-<tag>.tar.gz
mkdir -p /opt/datachat && cd /opt/datachat
cp /path/to/docker-compose.yml .
cp /path/to/deploy/env.example .env
# 编辑 .env 中的 DATACHAT_VERSION=<tag>、APP_SECRET、ADMIN_PASSWORD、APP_ORIGIN、WEB_PORT、MOBILE_PORT（APK/跨域 H5 按需设置 CORS_ORIGINS）
docker compose up -d
```

部署要点：

- 数据（SQLite、artifact、skills、Pi 会话、上传文件 SQLite）保存在命名卷 `datachat-data`（容器内 `/data`）。**请务必挂载在宿主机本地盘或块存储云盘上，切勿挂载 NFS / EFS / SMB 等网络共享文件系统**，否则 SQLite WAL 文件锁可能失效并引发库损坏。
- 长期生产运行建议配置 `RETENTION_SWEEP_HOURS`（例如 `24`）配合「管理 → 运维」的数据保留天数，定期清理过期会话与审计日志并做好 `ops:backup` 定时备份。
- `deploy/nginx.conf` 已为 SSE 关闭缓冲并设置 3600s 读超时，`client_max_body_size` 为 `25m`（适配单文件 ≤ 20 MB 上传）。
- 通过 IP + HTTP 访问时，`APP_ORIGIN` 必须包含完整协议、IP 与端口（如 `http://192.168.1.10:5173`）。

---

## 模型服务与冒烟脚本

管理员可在「设置 → 模型服务」配置多个 OpenAI-compatible 或 Anthropic Messages provider、测试 `/models`、编辑上下文窗口并设置默认模型；系统会自动同步启用模型至 `DATA_DIR/agent/models.json`。

新增模型前建议运行手动冒烟脚本确认 function calling 与服务健康：

```bash
node scripts/smoke-agent.mjs    # 校验白名单模型的 db_query tool calling 能力（无 Key 时跳过）
node scripts/smoke-server.mjs   # 需先 pnpm -r build；校验 /api/health 与 /api/models
```

---

## 功能管理与治理

### 角色、权限与行级数据范围

- **RBAC**：包含 8 个功能权限（`chat.use`、`skill.use`、`skill.script.run`、`analysis.code.run`、`mcp.use`、`report.create`、`share.create`、`export.data`）和 9 个系统管理权限。
- **部门与行级权限**：管理员在「管理 → 部门」维护部门树与部门数据源授权，在数据源配置「行级权限」表策略；查询在 SQL 守卫后、执行前改写为派生表过滤，未分类表或缺失映射默认拒绝，历史结果按执行时的部门快照鉴权。详见 [部门与行级数据权限](subsystems/data-scope.md)。

### Excel / CSV 临时文件分析

- 支持在「新建对话」切换「Excel / CSV 文件」模式，拖拽上传 `.xlsx` / `.csv`（单文件 ≤ 20 MB、单次 ≤ 5 个文件、单会话 ≤ 10 张表、总行数 ≤ 20 万行）。
- 自动识别 UTF-8 BOM / GB18030、合并单元格、公式值与表头行并支持手动调整表头行；会话内支持继续追加文件进行多表 `JOIN`。
- 每个文件会话拥有独立的 `DATA_DIR/files/<conversationId>/data.sqlite`，查询在只读子进程中执行，不污染主库与业务库。

### 技能（Skills）与 MCP

- **Skills**：「管理 → 技能管理」维护全局或数据源级 Markdown 技能，支持“恢复内置技能”；保存后在**下一次新建会话**物化生效。
- **MCP**：「管理 → MCP 服务器」支持 `stdio` 与 `http` 传输；`env` / `headers` 加密存储，支持 15s 超时连接测试，保存后在**下一次新建会话**生效。

### 用户记忆、定时任务与站内信

- **用户记忆**：支持对话中 `memory_save` 与运行后异步提取，按用户严格隔离，不进入报告与公开分享；管理员可在系统设置全局启停。详见 [记忆](subsystems/memory.md)。
- **定时任务**：具备 `chat.use` + `report.create` 权限的用户可在「定时任务」配置 5 段 Cron 与 IANA 时区，到期在隐藏会话执行并生成报告、发送站内信通知（连续失败 3 次自动停用）。详见 [定时任务](subsystems/scheduled-tasks.md)。

---

## 运维、备份与保留策略

- **运行指标与数据保留**：「管理 → 运维」（`/admin/ops`）查看 7/30/90 天运行指标，并可配置会话与审计保留天数（支持先预览再清理，自动跳过活跃运行与未过期分享）。
- **备份与恢复**：
  ```bash
  pnpm ops:backup
  pnpm ops:restore --from <backup-dir> --yes
  ```
  备份包含 SQLite、artifact、Pi 会话、技能与 agent 配置（不含 `.env`）；恢复时必须使用原 `APP_SECRET`，否则无法解密数据源密码与外部密钥。

---

## NL2SQL 金标集评估

`evals/nl2sql/` 内置电商 MySQL / PostgreSQL 固定测试集（15 条用例），通过真实 Agent 链路执行并逐值比对结果集：

```bash
# 默认启动 Testcontainers（需要 Docker）
pnpm eval:nl2sql

# 指向已有测试库或本地网关
EVAL_BASE_URL='http://127.0.0.1:3425/v1' EVAL_API_KEY='local' pnpm eval:nl2sql -- --dialect both --threshold 0.8
```

常用参数：`--dialect mysql|postgres|both`、`--case <id>`、`--model <id>`、`--repeat <n>`、`--threshold 0.8`、`--timeout 120`、`--output <dir>`。
