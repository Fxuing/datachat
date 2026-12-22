# 用户反馈

独立的「意见反馈 / 用户反馈」多轮工单模块。所有登录用户可提交问题、建议或咨询，附带截图与文件并与管理员多轮跟进；具备 `admin.feedback` 权限的管理员在后台统一处理、回复与流转状态。

## 职责与事实来源

| 部分 | 职责 | 源码 |
| --- | --- | --- |
| 共享契约与常量 | 分类/状态枚举与文案、长度与附件安全上限、扩展名白名单 | [`feedback.ts`](../../packages/shared/src/feedback.ts) |
| 权限清单 | 新增系统权限 `admin.feedback`（用户反馈） | [`permissions.ts`](../../packages/shared/src/permissions.ts) |
| 数据库表结构 | `user_feedback`、`user_feedback_messages`、`user_feedback_attachments` | [`schema.ts`](../../apps/server/src/db/schema.ts)、[`0033_user_feedback.sql`](../../apps/server/drizzle/0033_user_feedback.sql) |
| 附件校验与存储 | 文件名净化、白名单扩展名、魔数/ZIP/UTF-8 校验、防路径穿越落盘 | [`feedback-attachments.ts`](../../apps/server/src/services/feedback-attachments.ts) |
| 仓储层 | 工单创建、归属过滤查询、多轮回复、未读计数、配额与级联删除 | [`feedback.ts`](../../apps/server/src/db/repositories/feedback.ts) |
| 用户侧 API | `/api/feedback*`（`app.authenticate`）与未读聚合接口 `/api/feedback/unread` | [`routes/feedback.ts`](../../apps/server/src/routes/feedback.ts) |
| 管理侧 API | `/api/admin/feedback*`（`requirePermission("admin.feedback")`） | [`routes/admin-feedback.ts`](../../apps/server/src/routes/admin-feedback.ts) |
| 前端组件与页面 | 侧栏未读徽标、用户页面 `/feedback`、后台页面 `/admin/feedback`、文件选择与会话时间线 | [`AppShell.tsx`](../../apps/web/src/components/AppShell.tsx)、[`AdminShell.tsx`](../../apps/web/src/components/admin/AdminShell.tsx)、[`FeedbackPage.tsx`](../../apps/web/src/pages/FeedbackPage.tsx)、[`FeedbackAdminPage.tsx`](../../apps/web/src/pages/admin/FeedbackAdminPage.tsx) |

## 主要运行路径

1. **未读徽标**：`AppShell` 与 `AdminShell` 共享 React Query key `["feedback-unread"]`，每 30 秒拉取 `GET /api/feedback/unread`。普通用户返回 `{ unreadReplies }`；具备 `admin.feedback` 的用户额外返回 `adminUnread`。侧栏「意见反馈」显示 `unreadReplies`，「用户反馈」显示 `adminUnread`。
2. **用户提交与追问**：
   - `POST /api/feedback`（限流 10 次/分钟）与 `POST /api/feedback/:id/messages`（限流 20 次/分钟）均同时接受 `application/json` 和 `multipart/form-data`。
   - 先校验字段、单工单附件数（≤ 20）与用户配额（≤ 200 MB），再逐个校验文件内容并落盘到 `<dataDir>/feedback-attachments/<uuid>/file.<storageExt>`；数据库事务失败时回滚已写入磁盘的文件。
3. **管理员处理**：
   - `GET /api/admin/feedback` 返回分页列表与按状态统计（`open` / `inProgress` / `resolved` / `closed` / `unread`）。
   - `POST /api/admin/feedback/:id/messages`（限流 60 次/分钟）支持附带附件与可选目标状态，写入管理员回复并推进 `lastAdminReplyAt`（保证大于 `userLastReadAt`，从而触发用户侧未读徽标）。
   - `PATCH /api/admin/feedback/:id` 更新状态；`DELETE /api/admin/feedback/:id` 级联删除数据库记录并清理对应磁盘附件目录。
4. **附件读取**：`GET /api/feedback/attachments/:attachmentId`（SQL join 校验 `user_id`）与 `GET /api/admin/feedback/attachments/:attachmentId` 统一附带 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'none'; sandbox`、`Cache-Control: private, max-age=3600`。仅通过校验的图片在未传 `?download=1` 时以 `inline` 响应，其余所有文件强制 `attachment`。

## 状态转换

工单状态为 `open`（待处理）→ `in_progress`（处理中）→ `resolved`（已解决）→ `closed`（已关闭）：

- 用户新建反馈时固定为 `open`。
- 管理员回复且未显式指定目标状态时，若原状态为 `open`，自动推进为 `in_progress`。
- 用户在 `resolved` 状态下发送补充留言时，自动重新打开为 `open`。
- `closed` 状态下拒绝用户继续补充留言（`409 FEEDBACK_CLOSED`），管理员仍可修改状态或回复。

## 约束与失败行为

- **权限与隔离**：用户侧所有工单与附件查询均在 SQL 中带 `userId` 作用域；跨用户访问一律返回 `404 NOT_FOUND`。管理侧路由强制 `requirePermission("admin.feedback")`，普通用户返回 `403 PERMISSION_DENIED`。
- **防恶意上传**：不信任客户端提供的 `Content-Type`；仅允许白名单扩展名（`.png`/`.jpg`/`.jpeg`/`.webp`/`.gif`/`.pdf`/`.txt`/`.log`/`.md`/`.csv`/`.json`/`.docx`/`.xlsx`），明确拒绝 `.svg`/`.html`/`.htm`/`.js`/`.exe`/`.sh`/`.bat`/`.zip` 等。服务端核验图片/PDF 魔数、Office OOXML 结构与解压上限（≤ 1000 条目、≤ 30 MB）、文本无 NUL 字节且严格 UTF-8（`.json` 额外要求可解析）。单文件 ≤ 10 MB、单次 ≤ 5 个且总大小 ≤ 25 MB、单工单 ≤ 20 个、单用户累计 ≤ 200 MB。
- **失败码**：空文件 `400 EMPTY_FILE`、不支持类型 `400 UNSUPPORTED_FILE_TYPE`、内容签名不符 `400 INVALID_FILE_CONTENT`、数量超限 `400 TOO_MANY_FILES`、已关闭追问 `409 FEEDBACK_CLOSED`、单文件/总大小超限 `413 FILE_TOO_LARGE`/`TOTAL_SIZE_TOO_LARGE`、配额超限 `413 QUOTA_EXCEEDED`、磁盘附件缺失 `410 ATTACHMENT_GONE`。

## 验证

```bash
pnpm exec vitest run apps/server/test/db.test.ts apps/server/test/feedback.test.ts
pnpm --filter @datachat/web test -- AppShell.test.tsx AdminShell.test.tsx FeedbackPage.test.tsx FeedbackAdminPage.test.tsx
```
