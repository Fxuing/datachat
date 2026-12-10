# DataChat 系统提示词索引

本目录存放 DataChat 对话 Agent 的分层系统提示词模板，由 [`apps/server/src/agent/prompt.ts`](../../apps/server/src/agent/prompt.ts) 在创建会话时按 [`capabilities.ts`](../../apps/server/src/agent/capabilities.ts) 计算的能力开关进行 **Fail-Closed** 条件拼装。

## 文件职责

| 层级 | 文件 | 载入条件 | 职责说明 |
| --- | --- | --- | --- |
| L1 | [`core.md`](core.md) | 始终载入 | 助手身份、意图判断、核心查库流程、简体中文回答基线（含可选技能 `read` 提示槽位） |
| L2 | [`modules/visualization.md`](modules/visualization.md) | `capabilities.visualization`（默认 `true`，Benchmark 关闭） | 正文可视化与占位符路由总表（`[[result:]]`、`[[chart:]]`、可选 `[[image:]]`、Mermaid、禁止方位词） |
| L2 | [`modules/python-analysis.md`](modules/python-analysis.md) | `capabilities.codeAnalysis` | `python_analyze` 与 SQL 的分工边界、截断样本禁算全量、`[[image:]]` 与复杂 Excel 原件清洗 |
| L2 | [`modules/excel-export.md`](modules/excel-export.md) | `capabilities.excelExport` | `create_excel` 数据准备与 `[[excel:]]` 一键下载卡片 |
| L2 | [`modules/report.md`](modules/report.md) | `capabilities.reports` | `create_report`、报告正文专用 `[[artifact:]]` 与复用 `[[report:]]` |
| L2 | [`modules/attachments.md`](modules/attachments.md) | `capabilities.documentOnly` | 纯文档/图片附件会话的附件读取与视觉降级主流程 |
| L2 | [`modules/dialect-sqlite.md`](modules/dialect-sqlite.md) | `datasourceType === "sqlite"` | 上传文件临时 SQLite 库的引号、时间文本、数值清洗与复杂报表提示 |

## 拼装顺序

`renderSystemPrompt()` 严格按以下顺序拼装，保证跨会话同小时前缀稳定以命中 Prompt Cache：

1. `core.md`
2. `modules/visualization.md`（开启可视化时）
3. `modules/python-analysis.md`（开启代码分析沙箱时）
4. `modules/excel-export.md`（开启 Excel 导出时）
5. `modules/report.md`（开启报告生成时）
6. `modules/attachments.md`（纯附件会话时；普通会话的附件规则按轮由 `attachment-context.ts` 动态注入）
7. `modules/dialect-sqlite.md` 或驱动自带的 `dialectGuidance`
8. `HARD_RULES`（8 条硬性规则）
9. `extraInstructions`（开放平台等场景补充说明，不可覆盖硬性规则）
10. 小时级 UTC 时间戳（`当前时间：YYYY-MM-DDTHH:00Z`）

## 维护红线

- **通道对比集中维护**：所有“哪些内容进正文、用哪种占位符”的对比与约束必须集中在 [`modules/visualization.md`](modules/visualization.md)（参考 `LESSONS.md`），避免在多个模块里写互相矛盾的“只有/始终”绝对化表述。
- **能力与工具同源**：模块显隐与 `buildAgentTools()` 共用 `resolveAgentCapabilities()`，禁止只开提示词不开工具或只开工具不给边界。
- **保持工具细节下沉**：单工具参数格式与沙箱环境变量细节留在各工具 `description`/`parameters` 中，系统提示词只写分工边界与输出协议。
