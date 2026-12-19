# 聊天界面：消息、分段、结果与滚动

聊天页渲染一个会话，消费实时 run 流，并把助手 Markdown 转成文本、图表、报告、artifact 和行内结果链接。服务端队列/事件见 [聊天运行时](chat-runtime.md)。

## 职责与事实来源

| 部分 | 职责 | 源码 |
| --- | --- | --- |
| 页面状态 | 会话/消息/run 查询、输入框、活跃流 | [`ChatPage.tsx`](../../apps/web/src/pages/ChatPage.tsx) |
| 流 | 重连、回放、按序号合并事件、取消/清理 | [`useRunStream.ts`](../../apps/web/src/hooks/useRunStream.ts) |
| 消息列表 | 排序、滚动锚定、流式尾部、“有新内容” | [`MessageList.tsx`](../../apps/web/src/components/chat/MessageList.tsx)、[`message-scroll.ts`](../../apps/web/src/lib/message-scroll.ts) |
| 单条消息 | Markdown、分段、执行过程、用量、操作、部门范围提示 | [`MessageItem.tsx`](../../apps/web/src/components/chat/MessageItem.tsx) |
| 解析器 | 切分 markdown/artifact/chart/result/excel/report 段 | [`report-markdown.ts`](../../apps/web/src/lib/report-markdown.ts) |
| 数据表格 | 预览、加载更多、导出、SQL 详情 | [`ResultTable.tsx`](../../apps/web/src/components/chat/ResultTable.tsx)、[`ResultDetailDialog.tsx`](../../apps/web/src/components/chat/ResultDetailDialog.tsx) |
| 代码分析过程 | `TurnTrace` 中 `python_analyze` / `run_skill_script` 折叠卡片（代码、输出、衍生表与缩略图） | [`TurnTrace.tsx`](../../apps/web/src/components/chat/TurnTrace.tsx)、[`CodeAnalysisCard.tsx`](../../apps/web/src/components/chat/CodeAnalysisCard.tsx) |
| 统计图片 | Python 沙箱 PNG 静态图渲染、放大灯箱与下载 | [`ImageCard.tsx`](../../apps/web/src/components/chat/ImageCard.tsx) |
| 数据目录 | 对话内表结构、业务指标与表关联抽屉 | [`DataCatalogDrawer.tsx`](../../apps/web/src/components/chat/DataCatalogDrawer.tsx) |
| 行内结果 | 链接 + 详情弹窗 | [`ResultLink.tsx`](../../apps/web/src/components/chat/ResultLink.tsx) |
| Excel 卡片 | 多 Sheet `.xlsx` 一键下载与分表预览 | [`ExcelCard.tsx`](../../apps/web/src/components/chat/ExcelCard.tsx) |
| 报告卡片 | 对话内一键离线/离屏导出 Word/HTML/Markdown 与详情跳转 | [`ReportCard.tsx`](../../apps/web/src/components/chat/ReportCard.tsx)、[`report-offscreen-export.ts`](../../apps/web/src/lib/report-offscreen-export.ts) |
| 会话导出 | 顶栏导出离线 HTML（图表 PNG、结果预览表、Mermaid、SQL 与可展开完整报告）或 Markdown | [`conversation-html-export.ts`](../../apps/web/src/lib/conversation-html-export.ts)、[`conversation-export.ts`](../../apps/web/src/lib/conversation-export.ts) |
| 图表 | 渲染校验后的图表 spec、前端免重跑切图/排序与明细表 | [`ChartCard.tsx`](../../apps/web/src/components/chat/ChartCard.tsx)、[`chart-option.ts`](../../apps/web/src/lib/chart-option.ts) |
| 通用视觉截图 | 活卡片优先截图与隐藏离屏舞台渲染调度（支持扩展卡片/WebGL） | [`VisualCaptureHost.tsx`](../../apps/web/src/components/chat/VisualCaptureHost.tsx)、[`visual-capture/`](../../apps/web/src/lib/visual-capture/index.ts) |
| 报告 | 报告 artifact 卡片/链接 | [`ReportPage.tsx`](../../apps/web/src/pages/ReportPage.tsx) |
| 建议追问 | 输入框上方的追问胶囊、点击直发与按轮次隐藏 | [`SuggestedQuestions.tsx`](../../apps/web/src/components/chat/SuggestedQuestions.tsx) |
| 对话附件与预览 | 输入框 `+` / 拖拽 / 粘贴上传、无视觉告警与一键切模型、附件预览与会话附件抽屉 | [`Composer.tsx`](../../apps/web/src/components/chat/Composer.tsx)、[`AttachmentPreviewDialog.tsx`](../../apps/web/src/components/chat/AttachmentPreviewDialog.tsx)、[`ConversationAttachmentsDialog.tsx`](../../apps/web/src/components/chat/ConversationAttachmentsDialog.tsx) |
| 语音输入（ASR） | 麦克风录音、16 kHz 单声道 WAV 转换与 OpenAI 兼容 `/audio/transcriptions` 转写回填 | [`VoiceInputButton.tsx`](../../apps/web/src/components/chat/VoiceInputButton.tsx)、[`audio-recorder.ts`](../../apps/web/src/lib/audio-recorder.ts)、[`AsrSettingsSection.tsx`](../../apps/web/src/components/admin/AsrSettingsSection.tsx)、[`routes/asr.ts`](../../apps/server/src/routes/asr.ts) |

React Query 是服务端状态缓存；使用 `lib/query.ts` 的 `queryKeys` 和 `lib/api.ts` 的 `apiRequest`。能用 query/mutation 解决时，不要在 effect 里发请求。

## 运行路径

1. `ChatPage` 加载会话和消息历史。服务端从 `runs`/`run_events` 组装消息；活跃 run 会带上可回放事件，供刷新后恢复。
2. 发送消息会入队一个 run（202），设置活跃 run id，并让 `useRunStream` 打开 SSE。输入框在终止前保持禁用。
3. 事件按 `seq` 合并：text/thinking 增量追加到流式轮次；工具事件变成 trace 行；artifact/chart/report 挂到 run 上；`run_end` 收尾状态/用量/错误。
4. 刷新/重连时，hook 从最后看到的序号之后回放，避免持久事件和实时事件重复。断线会显示重连 UI；run 仍在服务端继续。
5. 完成后使该轮失效/重新拉取；持久化消息替换本地流式表示。除非用户本来贴在底部，MessageList 会保持阅读锚点。

## 消息分段契约

助手文本由 `parseChatMarkdown` 切成：

- `markdown`——正文、表格、Mermaid、普通代码块；
- `artifact`——`[[artifact:<id>]]`，渲染成结果/报告卡片；
- `chart`——`[[chart:<id>]]`，从图表 artifact 就地渲染；本轮未在正文中引用的图表会在回答末尾作为兜底独立展示，但若该图表已被本轮成功的 `create_report` 调用纳入报告（由 `reportArtifactIdsFromTools` 收集），则不再兜底追加，避免报告链接下方出现孤儿图表；
- `image`——`[[image:<id>]]` 或 `[[image:<id>|标题]]`，从 `kind = "image"` 的 Python 沙箱 PNG 统计图 artifact 原位渲染（[`ImageCard.tsx`](../../apps/web/src/components/chat/ImageCard.tsx)，聊天与报告均支持，流式输出半截标记隐藏；本轮未在正文中引用且未纳入 `create_report` 的静态图同样会在末尾兜底展示，离线 HTML 导出内嵌 PNG base64、Word `.docx` 内嵌图片）；
- `result`——`[[result:<id>]]` 或 `[[result:<id>|简短标题]]`，聊天专用的结果行内芯片入口。`MessageList` 会汇总会话内全部结果（跨轮次与历史 `artifacts` 中未带预览行的 `result` 记录；点开且暂无预览行时由 `ResultLink` 按需拉取首页 `/api/artifacts/:id/rows`），使后续追问轮引用历史 `artifactId` 时可正常展示而非报错。连续的 `result` 分段（中间仅有空白或换行）会经 `groupChatSegments` 合并成 `result_group` 横向换行排列（`flex-wrap`）；单条消息包含至少两个 `result` 且未显式提供 `|标题` 时，`ResultLinkGroup` 会按结果前两个列名（超出两列后缀 `等`）自动生成区分标题，组内同名再追加 `#1`、`#2`。
- `excel`——`[[excel:<id>]]`，聊天专用的多 Sheet Excel 工作簿下载卡片（[`ExcelCard.tsx`](../../apps/web/src/components/chat/ExcelCard.tsx)），展示文件名、工作表芯片与总行数、受 `export.data` 门禁控制的「下载 Excel」按钮及点击各 Sheet 芯片按需预览弹窗；若本轮调用 `create_excel` 但正文未显式写出 `[[excel:<id>]]`，在轮次结束后兜底渲染独立卡片；会话导出 Markdown 渲染为 `> [Excel 文件] <filename>.xlsx`，开放平台与会话公开分享会剥离该占位符。
- `report`——`[[report:<id>]]`，聊天专用的分析报告卡片（[`ReportCard.tsx`](../../apps/web/src/components/chat/ReportCard.tsx)），展示报告标题、一键「导出 Word（`.docx`）」按钮及下拉格式选择（HTML / Markdown）和「查看详情」入口；点击导出由 [`report-offscreen-export.ts`](../../apps/web/src/lib/report-offscreen-export.ts) 在浏览器离屏组装同构 `<article>` 并强制浅色重绘 ECharts（`renderChartOptionToPng`）与 Mermaid，复用 `buildReportExportHtml`/`buildReportExportDocx` 原地下载；本轮 `create_report` 成功但正文未写 `[[report:<id>]]` 时自动兜底展示独立报告卡片（同时兼容历史消息里仅含 `tool.url` 的旧记录）；会话导出 Markdown 渲染为 `> [分析报告] <title>`，开放平台与会话公开分享会剥离该占位符。

`parseReportMarkdown` 故意把 `[[result:...]]`、`[[excel:...]]` 与 `[[report:...]]` 当普通文本（报告使用 artifact）。新增标记或分段时：

1. 扩展解析器和类型。
2. 更新 `MessageItem` 和 `MessageList` 的流式分支；如果报告/分享可能收到该标记，同步更新 `parseReportMarkdown` 行为。
3. 处理不完整/未知 id，不能崩溃：回退为可见文本或受控的“不可用”卡片。
4. 确保被引用的 artifact 不会再渲染成独立卡片。
5. 加解析器测试、每个消费端一个渲染测试，以及一个流式测试。

Mermaid 代码块由 `MermaidDiagram`（[`MermaidDiagram.tsx`](../../apps/web/src/components/markdown/MermaidDiagram.tsx)）在聊天、报告和公开分享中渲染；保留源码回退和严格安全级别，并支持点击图表或右上角「全屏」按钮打开大图弹窗进行缩放（25%–400%、适应窗口、Ctrl/⌘ + 滚轮与快捷键）和拖拽平移。

## 布局与交互契约

- 消息区域是滚动所有者。输入框不在其中 sticky；它在下方，不能遮住最后一行。桌面端左侧导航栏支持一键收起/展开并持久化到 `localStorage`（`datachat:sidebar-collapsed`）；窄屏下左侧栏收起为左抽屉（`Sheet`），通过顶栏菜单按钮打开，避免挤压对话与后台表格。所有工作区主页面（对话、数据看板、报告中心、报告详情、定时任务、我的记忆）统一使用 `ConversationSidebar` 与含「报告中心」（`/reports`）的导航栏，操作反馈通过全局 `ToastProvider`（[`toast.tsx`](../../apps/web/src/components/ui/toast.tsx)）轻提示展示。
- 对话页顶栏的数据源徽标与新对话空态的「查看表结构与指标」入口支持打开 [`DataCatalogDrawer.tsx`](../../apps/web/src/components/chat/DataCatalogDrawer.tsx)，展示当前用户数据权限范围内的表/列结构、业务指标口径及标准表关联，并支持点击表或指标将提问草稿回填 `Composer`；新对话空态优先展示来自 `GET /api/datasources/:id/catalog` 的动态推荐提问（精选 SQL 示例与启用指标），未配置时回退至默认示例。
- `ChartCard` 支持在前端直接切换图表视图（柱状/折线/面积/单系列非负饼图/散点与可排序明细表）及数值排序（默认/降序/升序），不重跑模型或数据库查询；聊天、流式、报告与公开分享共享同一组件。直角坐标系图表统一使用 ECharts 6 `outerBounds`（`containLabel: false`、`outerBoundsContain: "all"`、`outerBoundsClampWidth`/`outerBoundsClampHeight` 上限），并将横轴标题居中置于底部（`nameLocation: "middle"`）、关闭 `onZero` 悬浮、对超长横轴刻度做显示截断（`formatter`/`ellipsis`，保留完整原始值供 Tooltip 与下钻使用）与防重叠隐藏（`hideOverlap: true`），确保横轴刻度与标题在窄屏卡片、报告及离屏 PNG 导出时均完整落入可视区域。对话页内空闲状态下，点击图表数据点或明细表行会自动在 `Composer` 中回填并聚焦下钻追问草稿（全屏视图点击时先退出全屏），供用户直接发送或微调后再追问。对话中的持久化图表还支持点击「固定」通过 [`PinToDashboardDialog.tsx`](../../apps/web/src/components/chat/PinToDashboardDialog.tsx) 沉淀到个人数据看板（[`DashboardsPage.tsx`](../../apps/web/src/pages/DashboardsPage.tsx)）；看板支持经 `runGuardedQuery` 手动或按 Cron 定时自动刷新（始终以所有者当前权限与数据范围执行）、查看并经 `guardSql` 校验后编辑卡片 SQL（保存后自动脱离原 artifact 以免自愈覆盖），以及生成只读公开分享链接（`/s/:token`，不暴露 SQL 且受行级数据权限门禁约束）；文件图表作为静态快照展示。
- 历史用户提问支持行内「编辑并重新提问」（保留原技能标签，经 `handleSend` 发送新一轮）；聊天顶栏「导出」弹窗提供两种格式：「导出为离线 HTML」（零脚本自包含 `.html`，内嵌浅色 ECharts PNG、可折叠结果预览表、Mermaid SVG、默认折叠的执行 SQL 与可原位展开的完整分析报告）与「导出为 Markdown」（清洗行内标记并附 SQL 块）。
- 左侧会话栏的「新建对话」直接进入 `/chat` 空态，支持在「数据库分析」（默认）与「Excel / CSV 文件」之间切换：数据库模式在发送首条消息时携带数据源、模型与思考等级创建会话；文件模式通过 [`FileUploadPanel.tsx`](../../apps/web/src/components/chat/FileUploadPanel.tsx) 上传最多 5 个（单文件 ≤ 20 MB）`.xlsx`/`.csv` 文件并调用 `POST /api/files/preview` 展示推断结构、3 行样例与表头行调整（当检测到多级合并表头、小计合计、多区域拼接或未缓存公式等复杂结构时展示「复杂报表」徽标与说明），无需预设数据库数据源即可开始提问。任意会话与 `/chat` 空态均支持通过 [`Composer.tsx`](../../apps/web/src/components/chat/Composer.tsx) 左下角 `+` 按钮、全区文件拖拽遮罩或粘贴截图上传 Word（`.docx`）、PDF（`.pdf`）、Markdown/文本与图片附件（空态拖入 `.xlsx`/`.csv` 自动切换至 Excel/CSV 模式；无数据源直接发文档/图片附件时自动创建独立文档会话）；当待发附件包含图片或 PDF 扫描页而当前模型无视觉能力（`vision !== true`）时，输入框上方会给出明确警告与一键切换视觉模型入口。[`ModelPicker.tsx`](../../apps/web/src/components/chat/ModelPicker.tsx) 展示视觉能力标识并按所选模型返回的 `thinkingLevels` 动态展示可用思考档位（仅支持 `off` 时隐藏档位按钮并提示「当前模型不支持思考档位」，触发按钮不显示 `· 关闭`），并在切换模型时自动将不兼容的 `thinkingLevel` 钳制到目标模型支持的最接近档位。
- 活跃的文件分析会话在顶栏展示 `Excel / CSV · N 张表` 按钮（打开 [`FileTablesDialog.tsx`](../../apps/web/src/components/chat/FileTablesDialog.tsx) 查看导入文件、列类型、样例，支持空闲时追加文件进行多表 `JOIN`，并支持通过 `POST /api/file-datasets/from-conversation/:conversationId` 保存为个人可复用轻量数据集）；包含文档/图片附件的会话在顶栏展示 `文档附件 · N 个` 或 `附件 · N 个` 按钮打开 [`ConversationAttachmentsDialog.tsx`](../../apps/web/src/components/chat/ConversationAttachmentsDialog.tsx)，用户消息气泡与待发芯片支持点击打开 [`AttachmentPreviewDialog.tsx`](../../apps/web/src/components/chat/AttachmentPreviewDialog.tsx) 查看大纲、文本节选、页图与下载原件；在新对话「Excel / CSV 文件」模式下可直接选用已保存的数据集（`POST /api/conversations/from-dataset`）克隆到新会话独立分析。侧边栏对文件会话直接显示 `Excel / CSV` 标识，不发额外请求。
- 左侧会话列表支持 `before` 游标分页（「加载更多」）与防抖关键词搜索。
- 助手轮次底部支持一键复制回答、单次点击直接点赞（再点撤销）与弹窗填写差评原因；代码块复制走共享剪贴板兼容封装；外部 Markdown 链接以新标签页打开。
- 流式期间：只有用户本来在底部/接近底部时才贴底。用户上翻时冻结并显示“有新内容”；点击回到底部。切换会话恢复每个会话保存的位置，同时重置 `Composer` 草稿与失败重发状态。
- 顶栏右侧状态指示器真实反映当前流状态（「生成中…」「重连中…」「模型异常」），空闲时不显示占位提示。
- 长表格横向滚动；每个 flex/grid 祖先都要有 `min-w-0`/`overflow-x-auto`。不要只靠 `truncate` 把表格压小。
- 结果预览有界；“加载更多”追加分页，导出流式发送完整 artifact；生成报告进行中禁用按钮防连点。初次渲染卡片时绝不拉取全部行。
- 流式文本可能包含半个 `[[artifact:`/`[[chart:`/`[[image:`/`[[result:`/`[[excel:`/`[[report:` 标记；在完整前隐藏，不要显示原始语法。
- **执行过程（Trace）透明化**：`python_analyze` 与 `run_skill_script` 在 [`TurnTrace.tsx`](../../apps/web/src/components/chat/TurnTrace.tsx) 中通过 [`CodeAnalysisCard.tsx`](../../apps/web/src/components/chat/CodeAnalysisCard.tsx) 展示，包含模式（Python / 技能脚本）、状态与耗时、执行代码（带复制按钮）、输入数据集计数、`summary` 摘要、`stdout`/`stderr` 输出、内嵌衍生结果表及图表预览；已被 Trace 消费的衍生 `resultArtifactId` 不会在回答下方重复生成孤儿结果卡片。
- 未知 `excel` id 在历史消息中显示「Excel 文件不可用」，未知 `report` id 在卡片拉取失败时显示「报告不可用」，二者在流式输出期间均保持隐藏直至结束。
- **语音输入（ASR）**：管理员在「设置 → 语音识别」（`/admin/settings?section=asr`）或通过环境变量 `ASR_BASE_URL` / `ASR_MODEL`（默认 `qwen3-asr-1.7b`）/ `ASR_API_KEY`（可选，适配无鉴权 vLLM 部署）/ `ASR_LANGUAGE` / `ASR_PROMPT` / `ASR_HOTKEY`（默认 `alt+v`，设为空或 `off` 可禁用）/ `ASR_MODE`（`chunked` 默认分片预览 | `batch` 整段转写 | `realtime` WebSocket `/v1/realtime`，兼容旧 `ASR_STREAMING`）配置语音转写服务；密钥使用 `encryptSecret` 加密存储于 `settings` 表（`asrApiKeyCipher`），`GET /api/asr/config` 仅向登录用户返回 `{ enabled, model, hotkey, mode, streaming, maxDurationSeconds, maxSizeBytes }`，不暴露服务端地址或密钥；连接测试精简展示匹配状态与总数（未匹配时优先展示 ASR 候选模型标签，点击即填入，完整列表默认折叠），在 `realtime` 模式下还会额外探测上游 `/v1/realtime` 的 `session.created` WebSocket 握手。启用且具备 `chat.use` 权限时，`Composer` 工具栏显示麦克风按钮，并支持按管理员配置的快捷键（默认 `Alt + V`，macOS 显示为 `Option + V`，可录制自定义组合键或禁用）按住说话、松开结束转写（仅对聊天输入框或非输入焦点生效，`Esc` 取消，短按 `< 250ms` 自动忽略）；录音态展示基于 `AnalyserNode` 实时音量的 SVG 声波动画与纯图标取消/停止按钮。`chunked` 模式下前端通过 `AudioContext` 持续采集 PCM 并在说话期间每隔 ~1.8s 或静音停顿时切片为 16 kHz 单声道 WAV 经 `POST /api/asr/transcribe`（≤ 15 MB、限流 60 次/分钟）实时上屏预览与定稿；`realtime` 模式下前端将 16 kHz PCM16 base64 帧经认证与同源校验后的服务端 WebSocket 代理 [`asr-realtime.ts`](../../apps/server/src/routes/asr-realtime.ts)（`/api/asr/realtime`，已在 Vite 开发代理与 [`nginx.conf`](../../deploy/nginx.conf) 配置 `Upgrade`）实时转发至上游 `/v1/realtime` 并逐字回传增量文本（取消时恢复录音前草稿）；`batch` 模式则仅在停止录音后单次转写（PCM 不可用时回退 `MediaRecorder` 原容器）；录音或转写中禁用发送并在取消/卸载时立即释放麦克风轨道与 `AudioContext`。
- 使用共享 `Button`/`Dialog`/`Sheet`/`ConfirmDialog` 原语，不在业务操作中调用原生 `window.confirm`；原生 `title` 只通过 `Tooltip` 组件使用；纯图标按钮要有可访问名称。
- **建议追问栏**：位于 `Composer` 正上方（胶囊标签样式），仅在当前存在 `chat.use` 权限、流与重试已结束、无待回答 `QuestionCard` 且最后一条消息为成功轮次（`status === "ok"`）时显示。若 `latestMessage.suggestions === null` 且模型已配置，前端通过 `GET /api/runs/:id/suggestions` 按需懒加载一次并依赖服务端缓存（`runs.suggestions_json`）；点击任意建议会立即发起追问，点击隐藏按轮次收起（下一轮新回复出现时重新展示）。
- **通用视觉截图舞台（活卡片优先 + 离屏 React 兜底）**：流式执行期间可见聊天流因 `chartsReady === false` 尚未挂载本轮卡片，[`VisualCaptureHost.tsx`](../../apps/web/src/components/chat/VisualCaptureHost.tsx) 在收到瞬态 `visual_capture_request` 时先查找已通过 `useVisualCaptureTarget` 注册且可见的活卡片 DOM（支持 `waitUntilReady` 与 `snapshotCanvases` 替换 WebGL `<canvas>`），未挂载时按 target/kind 从 [`registerVisualRenderer`](../../apps/web/src/lib/visual-capture/registry.ts) 解析对应离屏渲染器（内置 `artifact:chart`、`artifact:image`、`mermaid`、`report`；Mapbox 等扩展卡片只需注册对应渲染器与可选 WebGL 快照钩子）在屏幕外容器（`left: -99999px`，绝不使用 `display: none`）临时挂载、经 `modern-screenshot` 截图并上传后立即卸载，并在 `run_end` 时清理待处理队列。

## 失败行为

- SSE 401/404：停止重连并显示错误；不要空转。
- 网络断开：退避重试，从最后序号回放，保留部分轮次。
- 未知 artifact/result id：显示不可用状态，不要留空白卡片。
- run 失败：保留 trace，显示错误和重试/换模型操作；重试通过 `retry_of_run_id` 替换失败轮次。
- 部门过滤：`message.scope` 存在且非空时，在回答上方显示数据范围提示；没有 `scope` 的历史轮次不显示，不要用当前部门反推。
- 图表/报告 JSON 损坏：显示错误/回退；一个坏 artifact 不能让消息列表崩溃。

## 验证

```bash
pnpm --filter @datachat/web exec vitest run \
  src/lib/report-markdown.test.ts \
  src/lib/run-events.test.ts \
  src/lib/visual-capture/registry.test.ts \
  src/components/chat/VisualCaptureHost.test.tsx \
  src/components/chat/MessageItem.test.tsx \
  src/components/chat/MessageList.test.tsx \
  src/components/chat/ConversationSidebar.test.tsx \
  src/components/chat/SuggestedQuestions.test.tsx \
  src/pages/ChatPage.test.tsx
pnpm --filter @datachat/web typecheck
```

视觉改动要在桌面和窄宽度下检查，并覆盖长表格、流式过程中和刷新后。分段改动需要流式半标记测试。
