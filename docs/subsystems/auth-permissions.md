# 认证与权限

认证使用签名 cookie；授权在每个请求上从 SQLite 重新解析。浏览器永远不是权限的事实来源。

## 职责与事实来源

| 部分 | 职责 | 源码 |
| --- | --- | --- |
| 会话 cookie / Bearer | 签名/校验 `dc_session` 或 `Authorization: Bearer` 会话 JWT；过期/续期 | [`jwt.ts`](../../apps/server/src/auth/jwt.ts) |
| 登录 | 校验密码、签发 cookie 或 Bearer token（`X-Auth-Mode: bearer`）、限流、自助改密 | [`routes/auth.ts`](../../apps/server/src/routes/auth.ts)、[`password.ts`](../../apps/server/src/auth/password.ts) |
| 守卫 | `authenticate`（含 `extractBearerToken` 与 `token_version` 校验）、`requirePermission`、`requireAdmin` | [`guard.ts`](../../apps/server/src/auth/guard.ts) |
| 访问解析 | 部门授权（向下继承）+ 个人特例直授取并集；admin 绕过 | [`access.ts`](../../apps/server/src/auth/access.ts) |
| 权限清单 | 共享权限字符串/标签 | [`permissions.ts`](../../packages/shared/src/permissions.ts) |
| 角色/用户/部门管理 | 角色（纯功能权限）、用户创建/导入/密码重置、数据源统一授权、用户部门 | [`routes/admin-roles.ts`](../../apps/server/src/routes/admin-roles.ts)、[`admin-users.ts`](../../apps/server/src/routes/admin-users.ts)、[`user-import.ts`](../../apps/server/src/services/user-import.ts)、[`admin-departments.ts`](../../apps/server/src/routes/admin-departments.ts) |
| 公开分享 | 匿名 token + 只读投影 | [`shares.ts`](../../apps/server/src/services/shares.ts) |

`users.role = "admin"` 是系统管理员标志。权限与数据正交：自定义角色只授予**功能权限**（多角色叠加，无角色用户回退到内置成员预设），不再授予数据源访问权（`role_datasource_grants` 已在迁移 0016 移除）。数据源访问权是**部门授权（沿部门树向下继承）与个人特例直授（`datasource_grants`）的并集**，在数据源管理页的「授权」弹窗中统一配置（`GET/PUT /api/admin/datasources/:id/grants`）；部门页只读展示可访问数据源。`resolveUserAccess` 同时返回 `departmentIds`（所属部门子树并集，admin 为 null），供行级数据权限使用；数据边界见 [部门与行级数据权限](data-scope.md)。

## 请求路径

1. `authenticate` 优先从 `Authorization: Bearer <token>` 读取令牌（`extractBearerToken`），未携带 Bearer 头时才读取 `dc_session` cookie；若携带了 Bearer 头但校验失败，**不会回退到 cookie**。随后校验签名并**从 SQLite 重新读取用户**。即使用户已被禁用/删除、或 `token_version` 已因改密/管理员重置而递增，即使 JWT 仍在有效期内，也会被立即拒绝（`401 AUTH_REQUIRED`）。
2. 设置 `request.user` 和 `request.access`；`resolveUserAccess` 计算权限和允许的数据源 id。不信任 token 里的角色/状态。
3. 密码生命周期与批量导入：
   - 用户自助修改密码（`POST /api/auth/password`）：校验当前密码后更新 `password_hash` 并递增 `token_version`，同时签发新会话 JWT（cookie 模式刷新 `dc_session`；Bearer 模式或 `X-Auth-Mode: bearer` 不设置 cookie，改为带 `Cache-Control: no-store` 返回 `{ ok: true, accessToken, expiresIn }`），当前设备保持登录、其他设备旧会话立即失效；当前密码错误返回 `400 INVALID_PASSWORD`（不返回 401 以避免误登出）。
   - 管理员重置密码（`POST /api/admin/users/:id/reset-password` 及 `PATCH /api/admin/users/:id` 携带新密码）：递增目标用户的 `token_version` 令其全部在线会话立即失效；专用重置端点支持自动生成随机密码并在响应中一次性返回明文（严禁写入审计日志）。
   - 管理员批量导入模板（`GET /api/admin/users/import-template`）：需要 `admin.users`，返回 `Cache-Control: no-store` 的动态 `.xlsx` 模板，在 `buildUserImportTemplate` 中根据数据库实时角色与启用部门预置 2 行示例数据、Excel 下拉序列（系统角色：`普通用户`/`系统管理员`，功能角色与部门支持分号 `;` 多选）及 `选项参考`/`填写说明` 工作表；操作者既非管理员也无 `admin.departments` 权限时不暴露部门列表且省略部门列。
   - 管理员批量导入（`POST /api/admin/users/import`）：支持 `.csv` / `.xlsx`（单次 ≤ 200 行、文件 ≤ 2 MB），在 `user-import.ts` 中解析用户名、显示名称、初始密码、系统角色（兼容 `普通用户`/`系统管理员`/`user`/`admin`）、功能角色与部门编码（同时兼容原始编码/名称与模板下拉格式 `编码 - 部门路径`，仅管理员或具备 `admin.departments` 权限时允许分配部门），已存在用户名按跳过处理、非法行记入失败明细。
3. `requirePermission(permission)` 先调用 `authenticate`，再检查 `request.access.permissions`；失败返回 `403 PERMISSION_DENIED`，并带上缺失的权限。
4. 路由/服务检查资源归属和数据源授权。访问其他用户的资源返回 `404`，不是 `403`（不泄露资源是否存在）。
5. Agent 工具从会话上下文中拿 `userId`/`datasourceId`，不从模型参数里拿，并在查询前重新检查权限。排队中或定时运行的 run 在执行时重新解析权限。

## 权限模型

- 功能权限包括聊天、技能、受控技能脚本执行（`skill.script.run`）、Python 代码分析（`analysis.code.run`）、MCP、报告、分享、导出和管理区域。见 `packages/shared/src/permissions.ts`；新增权限要同步更新 `ALL_PERMISSIONS`、角色预设、路由/工具门禁、管理界面和测试。其中 `skill.script.run` 与 `analysis.code.run` 均不在 `DEFAULT_MEMBER_PERMISSIONS` 中（内置 `role_member` 与无角色回退用户默认不授予），且开放平台会话固定禁用。
- 数据源授权与功能权限分离：用户既需要 `chat.use`（或对应功能权限），也需要该数据源的访问权。
- 部门不是角色：部门只决定数据边界，不授予功能权限。部门授权只授予数据源访问权；表级与行级策略在查询路径中单独解析。
- Admin 绕过依据是 `admin` 标志，不是角色名。管理员可以管理用户、角色、部门、数据源、设置和审计；但不会自动读取其他用户的记忆内容。行级数据权限同样对管理员放行。
- `admin.departments` 控制部门管理 API 与 `/admin/departments` 页面；它不改变任何数据可见范围。
- 公开分享不是绕过其他 API 登录的通道。它只解析分享 token，返回受过期/撤销约束的只读投影（支持会话、报告与个人数据看板；看板分享仅返回图表渲染 spec 与刷新时间，绝不暴露 SQL 或数据源凭据）。如果目标会话、报告或看板中任一卡片引用了启用行级数据权限的数据源，创建与访问都会直接拒绝（`403`/`410 SHARE_DISABLED_BY_SCOPE`），且启用数据权限时自动撤销已有分享。
- `GET /api/public/branding`（及本地图标托管 `/api/public/branding/icon`、`/api/public/branding/favicon`）是免登录的只读品牌配置端点，用于登录页、主界面和公开分享页读取运行时环境变量 `APP_TITLE` / `APP_SUBTITLE` / `APP_ICON` / `APP_FAVICON` 与 `WATERMARK_*`；它仅输出 `{ title, subtitle, iconUrl, faviconUrl, watermark }` 和配置的图片字节，绝不接受用户输入路径，也不暴露用户身份、宿主机路径或任何密钥。

## CSRF、cookie、Bearer 与 CORS 部署

- `POST /api/auth/login` 默认签发 HttpOnly `dc_session` cookie 且**不会**在响应体暴露 `accessToken`。移动端/跨域客户端显式携带 `X-Auth-Mode: bearer` 请求头时，改为不设置 cookie、设置 `Cache-Control: no-store`，并在响应体返回 `{ user, accessToken, expiresIn }`（同款 HS256 签名会话 JWT，共享 `token_version` 校验与 SQLite 实时回查）。
- 浏览器写操作要求配置的 `APP_ORIGIN`（包含公开端口）；origin 不匹配会在进入路由前被拒绝。开放平台路由 `/api/open/*` 仅使用 `Authorization: Bearer` / `X-API-Key` 认证而不读取会话 cookie，因此豁免该 cookie CSRF 检查；管理端 `/api/admin/open-platform/*` 仍受会话 cookie、CSRF 和 `admin.open_platform` 权限约束。见 [开放平台](open-platform.md)。
- 未携带 `dc_session` cookie 且携带 `Authorization: Bearer` 的写请求豁免 cookie CSRF 检查；未携带 `dc_session` cookie、携带 `X-Auth-Mode: bearer` 且来源在 `CORS_ORIGINS` 白名单内（或无 Origin/Referer）的 `POST /api/auth/login` 同样豁免。携带 cookie 或来自未列白名单的请求仍执行原有同源 CSRF 校验。
- `CORS_ORIGINS` 配置逗号分隔的跨域移动端/H5 白名单来源（如 `https://localhost,capacitor://localhost`，[`app.ts`](../../apps/server/src/app.ts) 中 `normalizeCorsOrigin` 显式支持 `http:`、`https:`、`capacitor:` 与 `ionic:` 协议，避免 Node `URL.origin` 对非标准协议返回 `"null"`）。仅命中白名单时返回 `Access-Control-Allow-Origin` 与 `Vary: Origin`（不启用 `Allow-Credentials`），并对 `OPTIONS` 预检直接返回 `204`。
- `COOKIE_SECURE` 可以显式设置，也可以从 `APP_ORIGIN` 协议推导。HTTP + IP 部署需要 `Secure=false`；HTTPS 需要 `Secure=true`。
- `TRUST_PROXY` 只用于可信反向代理；不要盲目开启。
- 会话 cookie 默认 HttpOnly/SameSite；绝不要暴露给 JS。

## 失败行为

- cookie 缺失/过期/无效：`401 AUTH_REQUIRED`；API 不要返回重定向。
- 已认证但缺少权限：`403 PERMISSION_DENIED`，并带 `permission`。
- 资源不属于当前用户：`404 NOT_FOUND`。
- 数据源被撤销/禁用：工具/查询返回权限错误；不要回退到其他数据源。
- 部门相关失败：无部门、缺映射、未分类表等返回稳定的 `DATA_SCOPE_*` 错误码，并在建立连接前拒绝；完整列表见 [部门与行级数据权限](data-scope.md#失败行为)。
- 管理员删除正在使用的角色：`409`；删除用户后，下一次请求重读用户会使其会话失效，并清理其拥有的资源。

## 验证

```bash
pnpm exec vitest run apps/server/test/auth.test.ts \
  apps/server/test/auth-me.test.ts \
  apps/server/test/rbac-routes.test.ts \
  apps/server/test/rbac-schema.test.ts \
  apps/server/test/admin-roles.test.ts \
  apps/server/test/admin-users.test.ts \
  apps/server/test/admin-users-roles.test.ts \
  apps/server/test/shares.test.ts
```

权限改动至少需要一个跨用户拒绝测试和一个 admin 绕过测试。新增公开路由必须给出明确理由，并用测试证明它不会暴露什么。
