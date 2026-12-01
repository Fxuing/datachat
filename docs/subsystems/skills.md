# 技能管理与渐进式加载

DataChat 的技能（Skill）以**多文件技能包**形式存储：主文档 `SKILL.md` 位于 `skills` 表，附带文件（如 `references/`、`examples/`、`templates/` 与 `scripts/`）位于 `skill_files` 表。运行时按会话物化到磁盘，由模型通过只读沙箱按需渐进式读取；经管理员按 `sha256` 审核通过的 Python（`.py`）脚本可在独立无网的 Sidecar 沙箱中执行受控的数据后处理。

## 职责与事实来源

| 部分 | 职责 | 源码 |
| --- | --- | --- |
| 存储模型 | `skills`（主文档与作用域）+ `skill_files`（附带文件 BLOB、级联删除、`approved_sha256` 审核锁定） | [`schema.ts`](../../apps/server/src/db/schema.ts)、[`0028_skill_files.sql`](../../apps/server/drizzle/0028_skill_files.sql)、[`0029_skill_script_approval.sql`](../../apps/server/drizzle/0029_skill_script_approval.sql) |
| 技能包解析 | 解析 `.zip` / `.skill` 压缩包、过滤系统垃圾条目、路径安全校验 | [`skill-archive.ts`](../../apps/server/src/agent/skill-archive.ts) |
| 运行时物化与装配 | 作用域合并、渐进式文件索引、按会话写盘、内置技能导入 | [`skills.ts`](../../apps/server/src/agent/skills.ts)、[`resources.ts`](../../apps/server/src/agent/resources.ts) |
| 沙箱读取 | 将内置 `read` 工具限制在会话技能目录内（`realpath` 校验） | [`sandbox-read.ts`](../../apps/server/src/agent/tools/sandbox-read.ts) |
| 沙箱脚本执行 | `run_skill_script` 工具（权限重查、输入/输出 artifact 校验、范围继承、审计）与 `ScriptSandboxRunner` 客户端 | [`run-skill-script.ts`](../../apps/server/src/agent/tools/run-skill-script.ts)、[`skill-sandbox.ts`](../../apps/server/src/agent/skill-sandbox.ts)、[`apps/sandbox/`](../../apps/sandbox/server.py) |
| 管理接口 | CRUD、`.zip`/`.skill` 预检与提交导入、附带文本文件读写删、脚本 `sha256` 审核/撤销、内置 seed | [`admin-skills.ts`](../../apps/server/src/routes/admin-skills.ts) |
| 会话技能接口 | 查询全局或数据源生效的技能列表、显式 `/skill` 指令拼接 | [`skills.ts`（路由）](../../apps/server/src/routes/skills.ts)、[`conversations.ts`](../../apps/server/src/routes/conversations.ts) |
| 管理前端 | 技能列表、导入抽屉（预检/冲突覆盖）、多文件编辑器与脚本审核确认 | [`SkillsPage.tsx`](../../apps/web/src/pages/admin/SkillsPage.tsx)、[`SkillImportSheet.tsx`](../../apps/web/src/components/admin/SkillImportSheet.tsx)、[`SkillEditor.tsx`](../../apps/web/src/components/admin/SkillEditor.tsx) |

`skills` 与 `skill_files` 是唯一事实来源；`DATA_DIR/skills/<conversationId>/` 只是按会话重建的运行时物化目录。

## 主要运行路径

1. **压缩包导入（预检 → 提交）**：
   - `POST /api/admin/skills/import/preview` 读取 `.zip` / `.skill`，经 [`parseSkillArchive`](../../apps/server/src/agent/skill-archive.ts) 校验后返回提取的名称/描述、文件清单、脚本/二进制提醒以及同名冲突列表。
   - `POST /api/admin/skills/import` 在解析后按 `scope`、`datasourceId`、`replace` 写入或事务替换 `skills` 与 `skill_files`（替换时先删旧 `skill_files` 再写入新包全部文件；所有导入文件默认处于未审核状态）。
2. **附带文件在线编辑与脚本审核**：
   - `GET/PUT/DELETE /api/admin/skills/:id/files` 管理单个附带文件；`PUT` 仅接受合法相对路径（拒绝 `SKILL.md`、路径穿越、大小写冲突）与 256 KB 以内的 UTF-8 文本，且每次修改都会清空 `approved_sha256`/`approved_by`/`approved_at` 自动撤销执行授权。
   - `POST /api/admin/skills/:id/files/approve` 要求传入客户端审阅到的 `sha256`（不一致返回 `409 SHA256_MISMATCH`），仅允许批准 `scripts/*.py` UTF-8 文本文件；`POST /api/admin/skills/:id/files/revoke` 撤销授权。
3. **内置技能初始化**：
   - `POST /api/admin/skills/seed` 调用 [`seedSkills`](../../apps/server/src/agent/skills.ts)，按名称幂等导入 `agent/skills/<dir>/` 下的 `SKILL.md` 及非符号链接附带文件（已有同名技能会跳过，数据源覆盖同样保持不动）。
4. **会话物化与渐进式加载**：
   - `listApplicableSkills` 先加载 `global`，再以同 `name` 的 `datasource` 技能覆盖（文件会话 `datasourceId` 为 `null`，只加载全局技能），同时收集 `approved_sha256 === sha256` 的已审核脚本列表。
   - `materializeSkills` 清空并重建 `DATA_DIR/skills/<conversationId>/<dirName>/`，写入规范化 `SKILL.md` 及全部 `skill_files`；只有具备 `skill.script.run` 且服务端开启沙箱时，已审核脚本才会标注可通过 `run_skill_script` 执行，其余脚本始终标为只读。
   - 显式 `/skill` 调用经 [`composeSkillInstruction`](../../apps/server/src/agent/skills.ts) 将正文与附带文件索引（如有）注入本轮 prompt。
5. **受控脚本执行（`run_skill_script`）**：
   - 仅当 `SKILL_SCRIPTS_ENABLED=true`、`SKILL_SANDBOX_URL` 已配置且会话具备 `skill.use` + `skill.script.run` 时注册该工具（开放平台会话固定禁用 `skillScripts`）。
   - 执行期依次校验：全局开关 → 实时重读数据库权限 → 技能可见性 → `scripts/*.py` 路径与 `approved_sha256 === sha256` → 每个输入 `artifactId` 的归属/会话/类型（`result`）与 `artifactRunVisible` → 流式导出 `inputs/manifest.json`（含各输入 `truncated` 标记）+ `inputs/<alias>.jsonl`（行/字节受配额限制）；若任一输入来自被截断的查询结果（`truncated: true`），`python_analyze` 与 `run_skill_script` 返回给模型的文本中会附带 `truncatedInputs` 与 `warnings`，提示严禁基于截断样本计算全量总计。
   - 在受控数据源会话中，本轮首次产出前会校验输入 run 的 `scope_snapshot` 并继承写入当前 `runs.scope_snapshot`（无输入则按当前用户有效部门写入，无部门拒绝）。
   - `datachat-sandbox`（`deploy/Dockerfile.sandbox`、`docker-compose.yml` `sandbox` profile）以固定非冲突 UID `10001`、`network_mode: none`、`read_only: true`、`cap_drop: [ALL]`、`pids_limit: 128`、`mem_limit: 1g`、空白名单环境（限制 OpenBLAS/OMP/MKL/loky 单线程）、POSIX `RLIMIT_CPU`/`RLIMIT_FSIZE`/`RLIMIT_NOFILE`（进程/内存隔离交由容器 cgroup 控制，避免宿主机全局 UID 维度的 `RLIMIT_NPROC` 或虚拟地址 `RLIMIT_AS` 误杀线程）、单容器串行锁及每次任务前后全量清空 `/tmp/jobs` 的方式隔离运行 Python（同时服务于独立开关 `CODE_ANALYSIS_ENABLED` + `analysis.code.run` 门禁的 `python_analyze` 工具；镜像预装 `numpy`/`pandas`/`scipy`/`statsmodels`/`scikit-learn`/`matplotlib` 与中文字体，`MPLBACKEND=Agg`）；支持 `AbortSignal` 断开即强杀进程组。
   - 沙箱产出的 `output/summary.json` 直接返回模型，`output/result.jsonl` 写入 `ArtifactStore` 生成当前会话的标准 `result` artifact 供图表/Excel/报告/结果卡片消费，`output/charts/*.png` 经 PNG 魔数与大小校验后生成 `image` artifact，并通过 `EventBridge` 持久化 `code_analysis`、`result` 与 `image` 事件（失败/超时同样落库并在聊天 Trace 展示）。

## 重要约束与失败行为

- **默认安全关闭（Fail-Closed）**：`SKILL_SCRIPTS_ENABLED` 默认 `false`，`skill.script.run` 不在 `DEFAULT_MEMBER_PERMISSIONS` 中，且未审核/被修改/非 `.py` 脚本一律禁止执行。
- **大小与数量上限**：
  - 压缩包上传上限 5 MB（`SKILL_MAX_UPLOAD_BYTES`），解压总上限 10 MB（`SKILL_MAX_EXTRACTED_BYTES`），单文件上限 2 MB（`SKILL_MAX_SINGLE_FILE_BYTES`），附带文件上限 100 个（`SKILL_MAX_FILES`）。
  - `SKILL.md` 上限 20,000 字符；在线单文件编辑上限 256 KB（`SKILL_MAX_TEXT_EDIT_BYTES`）。
  - 脚本执行默认超时 15s（上限 60s）、输入/输出上限 50,000 行 / 20 MB、输入数据集最多 5 个、`params` 与 `summary.json` 上限 16 KB、`stdout`/`stderr` 截断 16 KB。
- **压缩包安全校验**：拒绝路径穿越（`..`）、绝对路径、Windows 盘符、控制字符、符号链接、`.git/` 与大小写冲突路径；在剥离单个顶层目录前先过滤 `__MACOSX/`、`.DS_Store`、`Thumbs.db`、`._*`。
- **审计脱敏**：`skill_change` 与 `skill_script_run` 审计记录仅写入技能名、脚本路径、`sha256`、输入/输出 `artifactId`、耗时与退出码等元数据，绝不写入 `SKILL.md`、脚本源码或结果行数据。
- **失败行为**：压缩包格式错误、缺失 `SKILL.md` 或超限均直接拒绝并保留库内原有数据；同范围同名技能未传 `replace=true` 时返回 `409 SKILL_ALREADY_EXISTS`；脚本未审核、权限缺失、输入跨用户/越权或沙箱异常均返回明确错误码并写 `rejected` / `error` / `timeout` 审计。

## 验证

```bash
pnpm exec vitest run \
  apps/server/test/db.test.ts \
  apps/server/test/skill-archive.test.ts \
  apps/server/test/skills.test.ts \
  apps/server/test/admin-skills.test.ts \
  apps/server/test/skill-sandbox.test.ts \
  apps/server/test/run-skill-script-tool.test.ts \
  apps/server/test/agent-permissions.test.ts
pnpm --filter @datachat/web test -- SkillsPage.test.tsx
```
