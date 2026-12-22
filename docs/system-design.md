# DataChat 系统 UI/UX 设计规范（System Design）

本文档是 DataChat Web 前端（`apps/web`）的唯一视觉与交互规范事实来源，所有新增页面、弹窗、抽屉、表单与组件改动均须遵循。源码基准：[`index.css`](../apps/web/src/index.css)、[`tailwind.config.ts`](../apps/web/tailwind.config.ts)、[`components/ui/`](../apps/web/src/components/ui/)。

---

## 1. 设计原则与视觉基调

- **扁平工作台卡片美学**：以 `1px` 语义边框（`border-line`）和轻柔阴影（`shadow-card`）界定层次，避免花哨渐变、厚重投影和多余装饰。
- **语义化主题优先**：所有背景、文字、边框、品牌和状态色一律使用语义 Token，自动兼容明暗双主题（`.dark` 类切换）与报告打印模式（`@media print` 强制亮色纸面）。
- **一致性与克制**：优先复用 `apps/web/src/components/ui/` 原语，不在业务页面内拼凑第二套视觉风格、表单控件或弹层布局。
- **清晰的状态与防误操作**：加载、空态、错误、提交中、成功反馈明确可见；危险操作统一二次确认；不可逆或高风险操作给出清楚的影响范围说明。

---

## 2. 色彩与语义 Token 体系

所有颜色通过 CSS 变量（RGB 三元组，支持 Tailwind `/ <alpha-value>` 透明度修饰符）定义于 `apps/web/src/index.css`，并在 `apps/web/tailwind.config.ts` 中映射。

| 用途 | Tailwind Token | 亮色值（RGB） | 暗色值（RGB） | 说明 |
| --- | --- | --- | --- | --- |
| 应用画布背景 | `bg-canvas` | `250 250 249` | `10 10 13` | 页面底层工作区背景 |
| 卡片 / 面板 / 弹层表面 | `bg-surface` | `255 255 255` | `18 18 22` | 侧栏、顶栏、卡片、Dialog、Sheet |
| 次级填充 / Hover 底色 | `bg-subtle` | `244 244 245` | `27 27 33` | 悬停态、标签底色、代码块底色 |
| 主文字 | `text-ink` | `24 24 27` | `245 245 246` | 标题、正文主信息 |
| 次级文字 | `text-inksoft` | `63 63 70` | `214 214 219` | 表单标签、正文辅信息、导航默认文字 |
| 弱化文字 | `text-muted` | `113 113 122` | `158 158 168` | 提示语、时间戳、图标默认色 |
| 常规边框 | `border-line` | `228 228 231` | `42 42 50` | 分割线、卡片与输入框边框 |
| 强调边框 | `border-linestrong` | `212 212 216` | `68 68 78` | Hover 边框、滚动条滑块 |
| 聚焦环 | `ring-ring` | `79 70 229` | `129 140 248` | `:focus-visible` 与输入框聚焦态 |
| 品牌主色 | `bg-brand` / `text-brand` | `79 70 229` | `99 102 241` | 主按钮、激活态指示、关键图标 |
| 品牌悬停 | `bg-brandhover` | `67 56 202` | `129 140 248` | 主按钮 hover |
| 品牌浅底 | `bg-brandsoft` | `238 242 255` | `30 27 75` | 导航选中项、轻度高亮区域 |
| 品牌按钮文字 | `text-brandink` | `255 255 255` | `255 255 255` | `bg-brand` 上的文字 |
| 品牌文本 | `text-brandtext` | `67 56 202` | `165 180 252` | 浅底/透明底上的品牌色文字 |
| 成功 / 浅底 | `success` / `successsoft` | `21 128 61` / `240 253 244` | `74 222 128` / `5 46 22` | 已解决、完成、通过 |
| 警告 / 浅底 | `warning` / `warningsoft` | `180 83 9` / `255 251 235` | `251 191 36` / `69 26 3` | 待处理、提醒、注意 |
| 危险 / 浅底 | `danger` / `dangersoft` | `185 28 28` / `254 242 242` | `248 113 113` / `69 10 10` | 错误、删除、未读数字徽标 |

**规则：**
- 禁止在业务组件中硬编码十六进制色值（如 `#333`、`#fff`、`bg-gray-100`、`text-red-500`）替代语义 Token（代码预览黑底等极少数固定介质例外）。
- 状态提示条统一使用 `bg-dangersoft` / `bg-warningsoft` / `bg-successsoft` 配对应文字色与 `border-<status>/20~30`。

---

## 3. 字体、字号与间距网格

### 字体栈
- **无衬线（`font-sans`）**：`"Inter", "SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`
- **等宽（`font-mono`）**：`"ui-monospace", "SFMono-Regular", "JetBrains Mono", "Menlo", "Monaco", "Consolas", "Liberation Mono", monospace`
- 数值计数、统计卡片、表格数字一律添加 `tabular-nums`，避免跳动。

### 字号阶梯
- 页面标题：`text-base font-semibold text-ink`（管理后台 / 详情头部）或 `text-sm font-semibold text-ink`（紧凑顶栏 `h-14`）。
- 弹窗 / 抽屉标题：`DialogTitle`（`text-sm font-semibold text-ink`）、`SheetTitle`（`text-base font-semibold text-ink`）。
- 正文 / 表单控件：`text-sm`（14px）或高密度工作台列表 `text-[13px]`。
- 辅助说明 / 表单错误 / 列表元信息：`text-xs`（12px）。
- 徽标 / 时间戳 / 小节标签：`text-[11px]` 或 `section-label`（`text-[10px] font-semibold uppercase tracking-[0.14em] text-muted`）。

### 间距基准
- 遵循 Tailwind `4px` 网格。
- 顶栏高度：桌面 `h-14`（56px），移动端精简无顶栏壳层 `h-12`（48px）。
- 侧栏宽度：桌面 `w-60`（240px），移动端抽屉 `w-64`（256px）。
- 弹窗 / 抽屉水平内边距：**统一 `px-5`（20px）**，保证 Header / Body / Footer 三段严格左对齐。
- 弹窗 / 抽屉垂直内边距：Header `py-3.5`（抽屉 `py-4`），Body `py-4`（16px），Footer `py-3`（12px）。
- 表单字段组间距：字段内 Label 与控件 `space-y-1.5`（6px），字段与字段之间 `space-y-3` 或 `space-y-4`。

---

## 4. 圆角与阴影层级

| 元素 | 圆角 | 阴影 |
| --- | --- | --- |
| 工作台卡片（`.panel`） | `rounded-card`（`0.75rem` / 12px） | `shadow-card` |
| 弹窗（`DialogContent`）、浮层（`PopoverContent`） | `rounded-xl`（12px） | `shadow-pop` |
| 按钮、输入框、下拉框、内嵌提示条 | `rounded-lg`（8px） | `shadow-sm`（仅表单控件/主按钮） |
| 菜单项、小标签、徽章 | `rounded-md` 或 `rounded-lg` | 无 |
| 状态胶囊、未读红点/数字徽标、头像 | `rounded-full` | 无 |

---

## 5. 页面布局与滚动链

- **外层壳层**：用户侧统一使用 `AppShell`，管理后台统一使用 `AdminShell`。
- **滚动链（强制）**：根容器固定高度，`main` 为 `flex min-h-0 flex-1 flex-col overflow-hidden`，所有可滚动的内容区域必须在 flex 子项上显式标注 `min-h-0 flex-1 overflow-y-auto`。禁止新增嵌套的 `h-screen` 滚动容器。
- **主从分栏**：列表栏桌面固定 `md:w-80 md:shrink-0 border-r border-line bg-surface`，详情栏 `flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas`。移动端依据是否选中详情 ID 互斥切换显示（`hidden md:flex`），并提供「返回列表」入口。

---

## 6. 弹窗（Dialog）与抽屉（Sheet）强制规范

> [!IMPORTANT]
> **`DialogContent` 和 `SheetContent` 默认无内边距（`p-0`）**，这是为了让 `Header` 的 `border-b` 和 `Footer` 的 `border-t` 横跨容器满宽。**严禁**在 `DialogContent` / `SheetContent` 下直接放置未设置 padding 的表单、段落、列表或图片容器——否则内容会紧贴弹窗边缘！

### 必须遵循的三段式结构

所有弹窗与抽屉一律按如下三段结构编写：

```tsx
<Dialog open={open} onOpenChange={setOpen}>
  <DialogContent className="max-w-lg">
    <DialogHeader>
      <DialogTitle>标题</DialogTitle>
      <DialogDescription>简短说明文字（可选）</DialogDescription>
    </DialogHeader>

    <DialogBody className="space-y-4">
      {/* 表单字段、文本、列表或图片；自动具备 px-5 py-4 与 overflow-y-auto */}
    </DialogBody>

    <DialogFooter>
      <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
        取消
      </Button>
      <Button size="sm" onClick={handleSubmit}>
        确定
      </Button>
    </DialogFooter>
  </DialogContent>
</Dialog>
```

**表单提交弹窗（含 `<form>` 包裹 Body + Footer）：**
给 `<form>` 添加 `className="flex min-h-0 flex-1 flex-col overflow-hidden"`，确保 `DialogBody` 在视口较矮时仍能内部滚动、Header 与 Footer 始终固定可见。

**抽屉（`Sheet`）同理：**
使用 `SheetHeader` + `SheetBody` + `SheetFooter`（`SheetHeader` 已自带 `px-5 py-4 pr-10`，`SheetBody` 自带 `min-h-0 flex-1 overflow-y-auto px-5 py-4`，`SheetFooter` 自带 `px-5 py-3 border-t border-line`）。

### 关闭按钮防重叠
- `DialogHeader` 与 `SheetHeader` 已内置 `pr-10`（40px）为右上角 `X` 关闭按钮预留空间。业务代码中禁止用 `px-4` 等类覆盖掉右侧 `pr-10`。

### 弹窗宽度阶梯
| 场景 | 宽度 |
| --- | --- |
| 简洁确认框（`ConfirmDialog`） | `max-w-sm`（384px） |
| 单列短表单（修改密码、重命名、分享） | `max-w-md`（448px） |
| 标准表单（提交反馈、新建部门、新建任务） | `max-w-lg`（512px） / `max-w-xl`（576px） |
| 复杂表单、SQL 编辑、预览（附件、金标） | `max-w-2xl`（672px） / `max-w-3xl`（768px） |
| 大图预览、诊断助手、全屏图表 | `max-w-4xl` ~ `max-w-5xl` |

### 例外情况
- 仅在完全自定义全屏画布（如全屏图表 `ChartCard`、全屏 `MermaidDiagram`）或无 Header/Footer 的极简卡片（明确传 `p-5`）时，才可省略 `DialogBody`。但即使自定义，也不得出现内容贴边的情况。

---

## 7. 组件原语与禁用清单

所有表单、弹层、提示必须复用以下原语：

- **基础原语（`apps/web/src/components/ui/`）**：`Button`（变体：`primary` / `secondary` / `outline` / `ghost` / `danger`）、`Input`、`Textarea`、`Select`、`SearchableSelect`、`DatePicker`、`TimePicker`、`Dialog`（含 `DialogBody`）、`Sheet`（含 `SheetBody` / `SheetFooter`）、`Popover`、`Tooltip`、`Toast`、`PageSpinner` / `Spinner`。
- **业务原语**：`ConfirmDialog`、`DepartmentMultiSelect`、`ResultTable`、`ResultDetailDialog`、`Composer`、Markdown 解析器。

**明确禁止：**
- 裸原生 `<select>`、`<textarea>`、文本/数字 `<input>`、`<input type="date|time|datetime-local">`（仅隐藏的 `<input type="file" />` 和简单 `checkbox`/`radio` 例外）。
- 浏览器原生 `window.confirm` / `window.alert` / `window.prompt`（统一用 `ConfirmDialog` 或 `Toast`）。
- 原生 `title` 属性提示（纯图标按钮必须带 `aria-label` + 共享 `Tooltip`）。
- 给 `Button` 传不存在的 `variant="default"` 或 `asChild`（下载链接样式使用 `<a>` 并对齐按钮类）。

---

## 8. 交互体验（UX）与状态规范

- **五态完整**：数据视图明确区分加载态（`PageSpinner` 或简洁居中文字）、空态（说明原因 + 主操作引导）、错误态（展示 `describeApiError` 文案 + 重试按钮）、提交中（按钮禁用并显示「保存中… / 提交中…」）、成功反馈（`toast.success(...)` 或高亮切换）。
- **未读徽标**：侧栏菜单数字徽标靠右对齐（`ml-auto`），使用 `bg-danger text-canvas rounded-full text-[10px] font-semibold`；超过 `99` 显示 `99+`；必须携带可读 `aria-label`（如 `3 条未读回复`）。
- **列表筛选**：服务端筛选条件必须进入 React Query key；切换筛选时将分页 `offset` 重置为 `0`；搜索框使用 `instr(lower(...))` 保持字面量语义。
- **危险操作**：删除/清空等不可逆操作统一走 `ConfirmDialog`（`variant="danger"`），说明影响范围与是否同步清理关联数据/文件。
- **键盘与无障碍**：可交互元素保留 `focus-visible:ring-2 focus-visible:ring-ring/60`；表单错误使用 `role="alert"`；按钮/图标使用语义 `aria-label` 与 `aria-current="page"`。

### 微交互与防误触规范

- **级联菜单安全三角区（Safe Triangle）**：多级/级联 hover 展开菜单必须优先使用内置安全三角区的组件库原语（如 Radix UI 子菜单、Floating UI `safePolygon`）。若自研 hover 展开二级浮层，必须实现安全三角区（以当前指针点连向子菜单近侧上下顶点构成缓冲三角），确保斜向移入子菜单时不误切换、垂直浏览父级项时**零延迟**响应；禁止用一刀切的长 `setTimeout` 延迟掩盖问题。
- **浮层透明桥接区（Hover Bridge）**：触发器与悬浮卡片/菜单之间存在间隙（`4–8px`）时，需提供透明桥接区或极短退出宽限（`~100ms`），避免光标穿过空隙时浮层闪退。
- **Tooltip 组内预热（Skip Delay）**：应用根部挂载统一 `TooltipProvider`（`delayDuration={350}`、`skipDelayDuration={300}`），首次悬停克制防滑过闪烁，相邻图标之间零延迟平滑切换。
- **中文输入法合成态保护（IME Guard）**：所有监听 `Enter` / `Ctrl+Enter` 触发发送、提交或选中的输入框，必须校验 `!event.nativeEvent.isComposing`，防止中文拼音选词敲回车直接误触发。
- **表单弹窗未保存与提交中防误关（Dirty & Pending Guard）**：弹窗内存在未保存用户输入时，点击遮罩、按 `Esc` 或点取消必须经过 `ConfirmDialog` 二次确认后再清空关闭；提交 `pending` 期间锁定关闭，避免丢稿或重复提交。
- **快捷键闭环与焦点管理**：打开表单弹窗自动聚焦主输入项，关闭后焦点回到触发元素；多行回复/编辑框统一支持 `Ctrl/Cmd + Enter` 提交；`Esc` 仅关闭当前最顶层弹层。
- **短时加载防闪烁与布局零跳动（Zero Layout Shift）**：`<150ms` 内可完成的请求避免闪现 Spinner；动态数字、统计计数、表格数值统一 `tabular-nums`；按钮文字切换与 hover 显隐操作保持行高/宽度稳定；图片与附件缩略图固定容器尺寸与 `object-cover`。
- **智能滚底（Smart Sticky Scroll）**：流式对话与消息时间线在用户位于底部时自动跟随；用户主动上滚翻看历史时立即停止强制拉回底部，改为浮出「回到底部 / 有新消息」轻提示按钮。

---

## 9. 前端变更 UI/UX 自查清单

提交前逐项核对：
- [ ] **弹窗 / 抽屉**是否使用 `DialogHeader` + `DialogBody` + `DialogFooter`（或 `Sheet*`），正文四周有足够留白（`px-5 py-4`），且长标题不会遮挡右上角关闭按钮（`pr-10`）？
- [ ] **长表单弹窗**是否由 `<form className="flex min-h-0 flex-1 flex-col overflow-hidden">` 包裹，矮屏下 Header/Footer 固定且 Body 可滚动？
- [ ] **颜色**是否全部使用语义 Token（`bg-canvas`/`bg-surface`/`text-ink`/`border-line` 等），明暗双主题下可读性良好？
- [ ] **控件**是否全部复用 `components/ui/` 原语，无裸原生 `<select>`/`<textarea>`/文本 `<input>`、`window.confirm`、原生 `title`？
- [ ] **滚动链**是否保持 `min-h-0 flex-1 overflow-y-auto`，无嵌套 `h-screen`？
- [ ] **微交互与防误触**：键盘提交是否带 `!event.nativeEvent.isComposing` 保护？多行回复/编辑是否支持 `Ctrl/Cmd + Enter`？表单弹窗是否有未保存/提交中防误关？hover 级联菜单是否具备安全三角区？
- [ ] **状态与无障碍**：加载/空/错/提交中/成功反馈齐全，纯图标按钮有 `aria-label` 与 `Tooltip`，错误提示有 `role="alert"`？
