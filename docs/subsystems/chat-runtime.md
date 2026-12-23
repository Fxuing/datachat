# 聊天运行时：队列、会话、事件与 SSE

一个会话拥有一个 Pi 会话，并且一次只跑一轮。本文覆盖服务端从 `POST /api/conversations/:id/messages` 到持久化运行事件和实时 SSE 流的路径。Prompt/技能内容和 SQL 执行分别在其他参考里。

## 职责与事实来源

| 部分 | 职责 | 源码 |
| --- | --- | --- |
| 入队 | 创建 run、拒绝满队列、返回位置 | [`conversations.ts`](../../apps/server/src/routes/conversations.ts)、[`RuntimeManager`](../../apps/server/src/agent/runtime.ts) |
| 单会话队列 | 串行执行 run、保留 Pi 会话、中止/释放 | [`ConversationRuntime`](../../apps/server/src/agent/runtime.ts) |
| 会话 | 解析模型/资源、构建工具与能力模块、绑定扩展 | [`session.ts`](../../apps/server/src/agent/session.ts)、[`resources.ts`](../../apps/server/src/agent/resources.ts)、[`capabilities.ts`](../../apps/server/src/agent/capabilities.ts)、[`prompt.ts`](../../apps/server/src/agent/prompt.ts)、[`agent/prompts/`](../../agent/prompts/README.md)、[`model-capabilities.ts`](../../apps/server/src/services/model-capabilities.ts) |
| 事件桥 | 把 Pi 事件转换成共享 `RunEvent`、持久化、发布 | [`event-bridge.ts`](../../apps/server/src/agent/event-bridge.ts)、[`event-bus.ts`](../../apps/server/src/agent/event-bus.ts) |
| 视觉截图桥接 | 挂起 `capture_visual`、下发瞬态截图指令、接收浏览器回传 | [`visual-capture-bridge.ts`](../../apps/server/src/agent/visual-capture-bridge.ts)、[`capture-visual.ts`](../../apps/server/src/agent/tools/capture-visual.ts)、[`visual-captures.ts`](../../apps/server/src/routes/visual-captures.ts) |
| 附件解析与存储 | 校验并解析 Word/PDF/文本/图片、按需渲染 PDF 页图、注入本轮上下文与视觉图 | [`attachment-parser.ts`](../../apps/server/src/services/attachment-parser.ts)、[`attachment-store.ts`](../../apps/server/src/services/attachment-store.ts)、[`attachment-context.ts`](../../apps/server/src/agent/attachment-context.ts)、[`attachments.ts` 工具](../../apps/server/src/agent/tools/attachments.ts) |
| 回放 | 按序号读取 `run_events` | [`run-events.ts`](../../apps/server/src/db/repositories/run-events.ts) |
| SSE / 增量轮询 | 先回放再订阅、保活、清理；以及供受限网关降级的增量轮询 `GET /api/runs/:id/events` | [`runs.ts`](../../apps/server/src/routes/runs.ts) |
| Web 消费端 | 重连并合并实时/历史状态 | [`useRunStream.ts`](../../apps/web/src/hooks/useRunStream.ts) |
| 建议追问 | 按需生成并缓存 `runs.suggestions_json` | [`suggestions.ts`](../../apps/server/src/services/suggestions.ts)、[`runs.ts`](../../apps/server/src/routes/runs.ts) |

`runs` 行保存状态/用量/错误；`run_events` 是持久事件日志。`RunEventBus` 只在进程内有效，不是事实来源。

## 运行路径

1. 路由校验会话归属、数据源权限、技能有效性和队列容量，然后创建 `runs` 行并调用 `runtime.enqueue()`。
2. `ConversationRuntime` 发出 `run_queued`，立即返回位置（HTTP 202）。同一会话已有活跃 run 时排队；不同会话可以并行。
3. 第一轮时，`createConversationSession()` 解析模型、物化技能/资源、构建工具上下文并创建 Pi 会话。该会话会保留给后续轮次。
4. 每次 prompt 前，runtime 把 `toolContext.runId` 设为当前 run。这样工具写入的 artifact/审计/事件属于本轮，而不是某个被捕获的旧 run。
5. `EventBridge` 订阅 Pi 事件，把支持的事件映射成 `RunEvent`（对连续 `text_delta` / `thinking_delta` 默认按 80ms / 512 字符短窗口合批），先追加持久化到 `run_events`，再发布到事件总线。
6. SSE 端点（`GET /api/runs/:id/stream`）校验归属，按 `Last-Event-ID`/`after` 回放事件，然后订阅实时事件。保活消息防止代理关闭空闲连接。当代理或移动警务网关不支持长连接 SSE 时，客户端可降级到增量轮询端点 `GET /api/runs/:id/events?after=<seq>&limit=<n>`（支持 `Last-Event-ID` 与 `after`，`limit` 范围 `1..500` 默认 `200`，响应头固定 `Cache-Control: no-store`），返回 `{ runId, status, events, lastSeq, hasMore, done }`；分页拉取完后若 run 已进入终止态且库中缺失 `run_end`、同时 `after <= maxPersistedSeq`，则补发一条合成 `run_end` 并推进 `lastSeq`，避免重复合成。轮询客户端不计入活跃 SSE 视口，`capture_visual` 会按 `NO_ACTIVE_VIEWPORT` 自动降级而不会阻塞队列。
7. 进入终止状态时，runtime 写入 `runs.status`、`endedAt`、用量/错误，并发出最终的 `run_end`；随后释放队列，并可能触发记忆提取。

## 契约

- **每个会话同一时间只有一个活跃 run。** 不要直接调用 `session.prompt()`，也不要为同一会话创建第二个 runtime。
- **`runId` 是每轮 prompt 的状态。** `AgentToolContext` 跨 run 共享；每次 prompt 前更新它，绝不要在工具工厂里捕获一次。
- **所有终止路径都必须发出 `run_end`。** 成功、模型错误、工具错误、中止、超时和 dispose 都需要终止事件；否则 UI 会一直显示流式状态。
- **流式 delta 合批不破坏顺序与完整性。** `EventBridge` 仅合并相邻的同类型 `text_delta` 或 `thinking_delta`（默认 80ms 或 512 字符刷盘，可通过 `deltaFlushMs: 0` 禁用）；在类型切换、任何非 delta 事件（含 `retry`、`tool_start`、`run_end`）持久化前以及 `stop()` 时必须先同步刷盘，保证持久化始终先于实时推送、`seq` 单调且 `run_end` 始终是终止事件。
- **事件必须可序列化、可回放。** 新事件类型要加入 `packages/shared/src/events.ts`，在 `event-bridge.ts` 映射、持久化，并由 `useRunStream`/UI 处理。其中 `create_excel` 工具完成后映射并持久化 `excel` 事件（仅携带 `excelArtifactId`、`filename`、`sheets` 元数据与 `totalRows`）；`create_report` 完成后映射并持久化 `report` 事件（`{ reportId, title }`），并在 `conversation-service.ts` 回放每轮 `reports` 与 `tool.url`；`python_analyze` 与 `run_skill_script` 完成后无论成功或失败都映射并持久化 `code_analysis` 事件（含模式、标题/技能脚本、有界源码与 stdout/stderr、summary、输入/产出 artifactId 与审计状态），产出衍生表或静态图时同步持久化 `result` 与 `image` 事件，并由 `conversation-service.ts` 还原 `codeAnalyses` 供 Trace 展示；语义层扩展在 `before_agent_start` 注入非空 `<semantic_layer>` 时触发 `onSemanticUsed`，由运行时映射并持久化 `semantic_used` 事件（含本轮召回的指标口径、标准表关联与参考 SQL 示例），经 `conversation-service.ts`、`useRunStream.ts` 与前端 SQL 采纳匹配渲染在 Trace 面板（`TurnTrace`）中区分展示「已采纳」与「候选参考」。不要发布只存在于实时的状态。
- **中止是协作式的。** 路由调用 `runtime.abort`；会话被中止，队列项被移除。还在排队（未活跃）的 run 会立即结束。
- **会话来源分离。** `conversations.source_kind` 区分 `'datasource'`（`datasource_id` 必非空）与 `'file'`（`datasource_id` 为空，表元数据存于 `conversation_files` / `conversation_file_tables`，数据存于 `DATA_DIR/files/<conversationId>/data.sqlite`）。文件会话不走数据库范围过滤，技能（`skills.ts`）与 MCP（`mcp.ts`）仅加载全局配置；记忆保存/提取在无数据源时归为全局（且跳过临时的 `fact`）。
- **文件表动态可见。** `db_schema` 在文件会话每次执行时实时读取 `conversation_file_tables`，通过 `POST /api/conversations/:id/files` 追加上传文件后下一轮立即可查询、无需重建会话。删除会话与清理任务会同步删除 `DATA_DIR/files/<conversationId>` 与会话工作区目录。
- **通用文档与图片附件（多模态 + 无视觉降级）。** 任意会话（含无数据源的独立文档会话 `source_kind = 'file'`）均可挂载 `.docx`、`.pdf`、`.md`、`.txt` 及 `.png`/`.jpg`/`.webp` 附件（经 Magic Bytes 校验，原文件、解析块/提取表 `parsed.json` 与图片/PDF 按需渲染页图落盘在 `DATA_DIR/attachments/<attachmentId>/`，SQLite `conversation_attachments` / `run_attachments` 只存元数据）。发送消息可携带 `attachmentIds`，并在 `user_message.attachments` 持久化轻量元数据供刷新回放（公开分享仅投影 `fileName` 与 `fileType`，不暴露下载入口）。运行时由 [`attachment-context.ts`](../../apps/server/src/agent/attachment-context.ts) 按模型 `vision` 能力分发：多模态模型通过 `session.prompt(text, { images })` 自动看图并可用 `inspect_attachment_image` 按需查看插图或扫描页；纯文本模型收到 `<vision_unavailable>` 说明并被硬性要求告知用户未解析的图片/扫描页。大文档通过 `list_attachments` / `read_attachment` / `search_attachment` 渐进读取，提取出的表格也可作为输入传入 `python_analyze`。删除会话与保留清理会同步回收附件目录与 24 小时未绑定草稿。
- **会话资源是快照，能力模块与工具集同源装配。** 技能/MCP/报告/导出/脚本与代码分析工具（含 `export.data` 控制的 `create_excel`、`skill.script.run` 控制的 `run_skill_script` 及 `analysis.code.run` + `CODE_ANALYSIS_ENABLED` 控制的 `python_analyze`）在创建会话时由 [`resolveAgentCapabilities`](../../apps/server/src/agent/capabilities.ts) 统一解析，同时驱动 `buildAgentTools()` 与 [`renderSystemPrompt()`](../../apps/server/src/agent/prompt.ts) 的 **Fail-Closed** 分层提示词拼装（[`core.md`](../../agent/prompts/core.md) + 按能力条件拼入 `agent/prompts/modules/*.md`，保持跨会话同小时前缀稳定以命中 Prompt Cache；普通会话的附件/视觉降级与结构化表格指引则由 [`attachment-context.ts`](../../apps/server/src/agent/attachment-context.ts) 按轮注入）。开放平台会话固定禁用 `export`、`skillScripts` 与 `codeAnalysis`；NL2SQL Benchmark 评测显式关闭可视化、代码分析、导出与报告模块。之后的权限变化影响新请求，但不会改变已有工具集（工具执行期还会再次按数据库权限校验）；契约要求立即生效时，重建会话。
- **会话模型目录共享与自动思考/视觉能力解析。** 生产入口（[`index.ts`](../../apps/server/src/index.ts)）与 HTTP 路由（[`app.ts`](../../apps/server/src/app.ts)）共享同一个 `ModelRuntimeManager`，后台增删改模型服务后通过 `invalidate()` 立即对后续会话生效，无需重启；`ConversationRuntime` 按规范键 `provider::id` 比对活跃会话模型（兼容测试中的裸 `id`），避免多轮对话每轮误判重建会话。模型思考能力（`reasoning` 与 `thinkingLevels`）及视觉多模态能力（`vision`）由 [`model-capabilities.ts`](../../apps/server/src/services/model-capabilities.ts) 按「已保存/管理员覆写 → 上游 `/models` 元数据 → Pi 内置模型目录 → 模型 ID 家族启发式」自动推导（未知模型 `vision` 默认 `false`），由 `syncModelCatalog` 写入 `data/agent/models.json`（含 `thinkingLevelMap` 与 `input: ["text", "image"] | ["text"]`），经 `GET /api/models` 暴露给前端并在 Pi `AgentSession` 内按能力钳制思考等级与多模态看图行为。
- **队列满是对客户端可见的错误。** 路由把 run 标记为失败并返回稳定错误码；不要静默丢弃消息。
- **建议追问独立于 `run_events`。** `GET /api/runs/:id/suggestions` 校验运行归属与 `runScopeVisible` 后，用无工具、关闭思考的独立会话生成最多 3 条追问并缓存到 `runs.suggestions_json`（同 `runId` 并发去重）；仅针对成功的聊天轮次按需触发，不向 `run_events` 追加事件以保持 `run_end` 为终止事件，也不在定时任务或错误/中止轮次额外调用模型。
- **通用视觉截图桥接（瞬态 SSE + 离线/纯文本降级）。** `capture_visual` 仅在启用可视化且 `modelSupportsVision === true` 时注册（[`capabilities.ts`](../../apps/server/src/agent/capabilities.ts)）：`kind = "image"` 静态图直接由服务端读取 PNG 返回；其余受控目标（`artifact`、`mermaid`、`report`、`custom`）通过 [`VisualCaptureBridge`](../../apps/server/src/agent/visual-capture-bridge.ts) 向 `RunEventBus` 发送 `ephemeral: true` 的 `visual_capture_request` 事件（不写入 `run_events` 也不进开放平台 SSE，SSE 重连补发仍在等待的请求），前端捕获后经 `POST /api/runs/:id/visual-captures/:requestId`（校验属主、2 MB 上限与 Magic Bytes，同 `requestId` 先到生效）回传图片。只有 `GET /api/runs/:id/stream` 会计入活跃浏览器客户端；无在线浏览器（定时任务、开放平台、页面已关闭）在宽限窗口后快速返回 `NO_ACTIVE_VIEWPORT` 降级，不阻塞会话队列。

## 失败行为

- Pi 会话创建失败会把 run 标成 `error` 并发出 `run_end`；下一轮会重试创建会话。
- 模型/工具错误记录在 run 上并显示在 trace 中；重试是新的 run，通过 `retry_of_run_id` 关联，不是原地重置。
- SSE 断线是正常的；回放会补上缺口。持久化事件格式错误时跳过，而不是让整个流崩溃。
- runtime 释放会中止活跃会话，并用终止状态清空队列。测试里必须清理定时器/interval。

## 验证

```bash
pnpm exec vitest run apps/server/test/runtime.test.ts \
  apps/server/test/agent-e2e.test.ts \
  apps/server/test/event-bridge.test.ts \
  apps/server/test/runs-sse.test.ts \
  apps/server/test/visual-capture-bridge.test.ts \
  apps/server/test/capture-visual-tool.test.ts \
  apps/server/test/visual-captures-api.test.ts \
  apps/server/test/conversations-api.test.ts
```

修改 SSE 或事件契约时，还要跑 Web 聊天测试，并实际检查一次运行 trace 和刷新后的回放。回放测试必须证明重连后事件不会重复。
