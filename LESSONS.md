# 教训

这里记录 DataChat 真实发生过的回归和险情。改代码前，先找与当前区域匹配的规则。bug 上线或评审中发现后新增一条：写清“本可提前发现它的规则”，不要只写症状。

## Prompt 与技能

**改了内置技能源文件，不会更新已有数据库。**
`seedSkills` 只在该名称不存在时导入 `agent/skills/<name>/SKILL.md`
（[skills.ts](apps/server/src/agent/skills.ts)）；已有记录会被跳过，数据源覆盖也一样。改源文件只影响新安装。
规则：已有部署要通过 `/admin/skills`、迁移或带版本的同步来更新；在这些动作执行前，不要说“内置技能已改”。

**新增在旁边的一个能力，可能让原来的 prompt 规则变成假话。**
prompt 原来写“只有 `[[chart:<id>]]` 能把图表放进正文”；加入 Mermaid 代码块后，这句话就误导了。修复把数据图表（`make_chart`）和结构示意图（Mermaid）分开，并重新检查了改动附近所有“只有/始终”表述（[system.md](agent/prompts/system.md)，提交 `91485e0`、`43b5773`）。
规则：新增一种渲染通道或占位符时，先在 prompt 里搜绝对化表述并合并语义，不要只在后面追加一段。

**一个行内占位符有四个消费端，不是一个。**
聊天专用的 `[[result:<id>]]` 必须由聊天文本、流式文本、报告和公开分享共同解析；报告保持字面量，聊天负责解析
（[report-markdown.ts](apps/web/src/lib/report-markdown.ts)、
[MessageItem.tsx](apps/web/src/components/chat/MessageItem.tsx)、
[MessageList.tsx](apps/web/src/components/chat/MessageList.tsx)）。漏掉一个就会显示原始语法或丢内容。
规则：解析器和所有消费端一起改；补一个“流式收到半个标记”的测试。

**技能文件存在，不代表它已经在 prompt 里。**
技能只有在具备 `skill.use` 时才按会话从数据库物化，模型再用沙箱 `read` 工具读取。显式 `/skill` 还会通过 `composeSkillInstruction` 注入正文。
规则：排查模型行为前，先确认权限、物化目录和显式注入路径（[resources.ts](apps/server/src/agent/resources.ts)、
[skills.ts](apps/server/src/agent/skills.ts)）。

## 测试与验证

**根目录的测试命令不是完整测试集。**
`pnpm test` 只跑 `apps/*/test` 和 `packages/**/test`；Web 测试在 `apps/web/src/**/*.test.tsx`。根目录全绿时，Web 仍可能是坏的。
规则：用 `pnpm verify`，或单独跑 Web 命令
（[vitest.config.ts](vitest.config.ts)、[Web vitest 配置](apps/web/vitest.config.ts)）。

**新增表或索引后，`db.test.ts` 不知道就不算完成。**
`APP_TABLES` 和 `INTEGRITY_INDEXES` 是 schema 守卫，不是文档。迁移后不更新它们，守卫仍会基于不完整的图景通过
（[db.test.ts](apps/server/test/db.test.ts)）。
规则：两处列表都更新；行为变化时再加一个升级/幂等用例。

**前端 mutation 回调收到的是 `(variables, context)`。**
React Query v5 会传第二个参数；只断言一个参数的测试会失败，更糟的是漏掉真实的调用形状。记忆页测试不得不写成
`toHaveBeenCalledWith(false, expect.anything())`。
规则：断言你关心的变量，同时允许 context 参数。

## 运行时与数据

**结果是文件，不是行。**
`db_query` 把行流式写入 artifact（JSONL + 元数据）；SQLite 只存 artifact 记录，不存完整结果。把几千行塞进 SQLite、`run_events` 或 prompt，会破坏分页、导出和分享投影
（[artifacts.ts](apps/server/src/services/artifacts.ts)）。
规则：数据路径以 artifact 为先；行数据通过结果弹窗/表格展示。

**SSE 有两条路径。**
实时事件走 `RunEventBus`；断线重连按 `seq` 回放 `run_events`。只发布不持久化的事件刷新后消失；只持久化不发布的事件会让已打开页面卡住
（[event-bridge.ts](apps/server/src/agent/event-bridge.ts)、
[runs.ts](apps/server/src/routes/runs.ts)）。
规则：追加 + 发布 + 回放 + 消费，所有终止路径都以 `run_end` 结束。

**`runId` 是执行状态，不是构造参数。**
工具上下文在会话的多个 run 之间共享；runtime 在每次 prompt 前更新 `toolContext.runId`，这样 artifact 和审计行才属于当前 run
（[runtime.ts](apps/server/src/agent/runtime.ts)）。
规则：不要在工具工厂里捕获一次 `runId` 然后跨 prompt 复用。

**权限按请求重读，但会话资源是快照。**
`resolveUserAccess` 每个 HTTP 请求都会执行，排队/定时任务也会重查数据库。但技能/MCP/报告工具是在创建会话时装配进去的；撤销角色不会重写已经打开的会话。
规则：尽量在执行时再校验；如果权限变更必须立即生效，重建会话/runtime，不要假设旧工具集会变。

## 部署与界面

**Vercel Fastify 服务在 `buildCommand` 里产出 `dist/` 会劫持入口并丢失 ESM 上下文。**
`@vercel/backends` 执行 `buildCommand` 后若检测到 `apps/server/dist/`，会忽略自身的 `rolldown` `.mjs` 打包与 `entrypoint: "src/index.ts"`，改按 `app` → `index` 顺序选中 `dist/app.js` 并直接把 `dist/` 扁平打进 `/var/task/`（无 `"type": "module"` 的 `package.json`，也破坏 `REPO_ROOT` 相对路径与 `agent/` 资产），导致运行时立即抛出 `SyntaxError: Cannot use import statement outside a module`（[vercel.json](vercel.json)）。
规则：Vercel Fastify 服务的 `buildCommand` 只编译上游 workspace 依赖包（不执行 `@datachat/server build`），由 `@vercel/backends` 将 `src/index.ts` 打成 `.mjs`；并在 `services.server.functions["src/index.ts"].includeFiles` 显式声明运行时非 JS 资产（`apps/server/drizzle/**`、`agent/**`）。此外，在 `VERCEL=1` 下不可顶层 `await app.listen(...)`（会因 `@vercel/node` stub `http.Server.prototype.listen` 而初始化超时），应改用 `await app.ready()` 并通过 `export default handler(req, res)` 转发至 `app.server.emit("request", req, res)`，且相对 `DATA_DIR` 必须解析到 `os.tmpdir()` 下。

**`APP_ORIGIN` 必须包含公开端口。**
CSRF/cookie 校验比较浏览器 origin；少了 `:9528`（或部署端口）就会拒绝登录。`COOKIE_SECURE` 默认跟随 origin 协议，除非显式覆盖。HTTP + IP 部署直到 `21cc5d5` 修正推导后才恢复登录。
规则：用真实公开 URL 测试，不要只测 `localhost`；compose/env 示例保持一致。

**容器内不要对子进程设置低 `RLIMIT_NPROC` 或 `RLIMIT_AS`。**
Linux 内核的 `RLIMIT_NPROC` 按宿主机全局数字 UID 统计，容易与宿主机或其他容器（如系统 UID `999`）撞车；`RLIMIT_AS` 则按虚拟地址空间计数，`numpy`/`OpenBLAS`/`matplotlib` 预留虚拟映射或新建线程时会直接触发 `RuntimeError: can't start new thread`（且 Windows 无 `resource` 模块，本地单测覆盖不到）
（[runner_exec.py](apps/sandbox/runner_exec.py)、[Dockerfile.sandbox](deploy/Dockerfile.sandbox)）。
规则：容器环境下进程数与物理内存上限交给 Docker cgroup（`pids_limit`、`mem_limit`），并给容器用户固定高位 UID（如 `10001`），不要在进程内设 `RLIMIT_NPROC` 或收紧 `RLIMIT_AS`。

**对已加载页做过滤，不等于对会话列表做过滤。**
侧栏只加载 30 行；只过滤这个数组会隐藏用户本应看到的会话。列表 API 现在接收 `q`，仓储用 `instr(lower(...))`，让 `%`/`_` 保持字面量
（[conversations.ts](apps/server/src/db/repositories/conversations.ts)）。
规则：列表筛选要同时进入 query key 和服务端查询，不能只放在组件 state 里。

**空筛选框失焦后，不应该留下一个死输入框。**
把“新建对话”换成筛选输入框后，只有“空且失焦时恢复主操作、有内容时保持展开”才好用。这是状态机细节，不是样式细节
（[ConversationSidebar.tsx](apps/web/src/components/chat/ConversationSidebar.tsx)）。
规则：明确 open/empty/querying/closed 状态，并测试 blur、Escape 和清除。

**混用原生表单控件会撕裂视觉并卡住后续扩展。**
部分页面直接写了原生 `<select>`、`<textarea>` 或 `<input type="date|time">`，导致跨浏览器外观不一致，且无法平滑加上搜索筛选等功能（审计页用户筛选与日期、定时任务弹窗、开放平台管理页均曾出现同类问题）。
规则：前端一律优先复用 [components/ui](apps/web/src/components/ui) 原语（通用能力先沉淀进 `components/ui/` 再复用），评审时检索裸原生标签，发现即替换。

**弹窗正文直接放在 `DialogContent` 下会丢失四周留白。**
`DialogContent` / `SheetContent` 为了让 `Header`（`border-b`）与 `Footer`（`border-t`）横跨满宽而刻意不设 padding，但此前缺乏 `DialogBody` / `SheetBody` 原语，导致多个弹窗（反馈提交弹窗、图片预览弹窗、删除记忆弹窗、定时任务历史弹窗等）直接写了无 padding 的 `<div>`/`<p>`，内容紧贴弹窗边框。
规则：新建或修改任何弹窗/抽屉时，必须使用 `DialogHeader` + `DialogBody` + `DialogFooter`（或 `SheetHeader` + `SheetBody` + `SheetFooter`），遵循 [系统 UI/UX 设计规范](docs/system-design.md)。`DialogHeader`/`SheetHeader` 内置 `pr-10` 避让右上角关闭按钮；长表单由 `<form className="flex min-h-0 flex-1 flex-col overflow-hidden">` 包裹。

## 改动纪律

**一个修复要覆盖所有同类位置。**
同一个占位符会在聊天/报告/分享中解析；同一个权限门禁在 HTTP 和工具上都需要；同一套模型解析被会话、定时任务和记忆提取共用。只改一个调用点，其他位置就会埋雷
（[架构参考](docs/subsystems/README.md)）。
规则：用谓词/解析器/门禁的名称全局搜索，在同一个 commit 改完所有调用方。

**提交前拿文件清单对照目标。**
push 前先读 `git show --stat HEAD`。如果出现本次目标之外的文件，或工作树是旧的，先停下来 rebase，不要顺手推不相关的改动。
规则：一个 commit 只做一个目标；在正文写明跑了什么验证。
