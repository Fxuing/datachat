import type { GuideArticle } from "./types";

export const USER_GUIDE_ARTICLES: GuideArticle[] = [
  {
    slug: "overview",
    categoryId: "getting-started",
    icon: "compass",
    title: "平台概览与使用路径",
    summary: "快速了解 DataChat 的核心工作台模块，以及不同分析场景该如何选择入口。",
    audience: "全体成员",
    prerequisites: ["已登录系统账号", "管理员已至少配置好模型服务（数据库分析还需至少 1 个授权数据源）"],
    entryPath: "左侧边栏导航 → 对话 / 数据看板 / 报告中心 / 定时任务 / 我的记忆",
    keywords: ["概览", "介绍", "入口", "数据库分析", "文件分析", "看板", "报告", "定时任务"],
    primaryAction: { label: "进入对话工作台", to: "/chat" },
    secondaryActions: [
      { label: "查看第一次问数", to: "/guide/first-query" },
      { label: "查看文件分析", to: "/guide/excel-csv-analysis" },
      { label: "Python 高阶分析", to: "/guide/python-analysis" },
    ],
    steps: [
      {
        title: "明确当前要分析的数据来源",
        path: "对话页 → 新建对话 → 模式切换（数据库分析 / Excel · CSV 文件）",
        detail:
          "日常查询企业业务库（MySQL / PostgreSQL）请选择「数据库分析」；手头有临时导出的表格想快速清洗统计，则切换到「Excel / CSV 文件」模式直接上传。",
        highlights: [
          "数据库分析：受管理员授权与部门行级权限保护，适合查实时经营数据。",
          "文件分析：无需建库审批，支持多 Sheet、调整表头行并保存为可复用数据集。",
        ],
        to: "/chat",
        linkLabel: "打开对话页",
      },
      {
        title: "在对话中完成探索、追问与下钻",
        path: "对话区 → 查看 SQL / 查看数据 / 点击图表数据点",
        detail:
          "每次提问都会生成可核验的只读 SQL、交互式图表与分页结果表。你可以沿着结论继续追问，或点击图表某个系列/类目一键带入下钻问题。",
      },
      {
        title: "将一次性结果沉淀为长期资产",
        path: "图表右上角「固定」 / 结果卡片「生成报告」 / 侧边栏「定时任务」",
        detail:
          "高频跟踪指标可固定到「数据看板」按周期刷新；完整复盘可沉淀到「报告中心」导出或分享；每周固定汇报可交给「定时任务」自动生成并通知。",
      },
    ],
    fields: [
      { name: "对话分析（/chat）", description: "面向探索式问数、临时表分析与多轮追问", note: "需要 chat.use 权限" },
      { name: "高级分析与可视化", description: "Python 科学计算（pandas/numpy/scipy/scikit-learn/matplotlib）、ECharts 交互图、Mermaid 与多 Sheet Excel", note: "代码分析需 analysis.code.run" },
      { name: "数据看板（/dashboards）", description: "聚合多个已验证的指标图表，支持一键/定时重跑最新数据", note: "绑定可重跑 SQL 的图表" },
      { name: "报告中心（/reports）", description: "集中管理对话/定时生成的分析报告与外部分享链接", note: "支持 HTML / Word / MD 导出" },
      { name: "定时任务（/scheduled）", description: "按每天、每周或 Cron 周期自动问数并产出报告", note: "需要 chat.use 与 report.create" },
      { name: "我的记忆（/memory）", description: "记录个人口径、固定指令与偏好，后续对话自动召回", note: "支持全局与按数据源隔离" },
    ],
    callouts: [
      {
        tone: "tip",
        title: "建议从数据目录开始",
        body: "初次接触一个新数据源时，先点「查看表结构与指标」，看一遍管理员配置好的业务指标和精选问法，往往比盲猜字段快得多。",
      },
    ],
    faqs: [
      {
        question: "普通成员能看到哪些页面？",
        answer: "成员默认可使用对话分析、数据看板、报告中心、定时任务、我的记忆与本帮助中心；「管理设置」仅管理员可见，且具体创建报告、导出、分享、技能等能力受角色权限控制。",
      },
      {
        question: "没有数据源还能使用平台吗？",
        answer: "可以。即使尚未授权数据库数据源，只要系统已配置可用模型，你依然可以在新建对话切换到「Excel / CSV 文件」模式分析本地表格，或上传 Word/PDF/图片附件问答。",
      },
    ],
  },
  {
    slug: "first-query",
    categoryId: "getting-started",
    icon: "sparkles",
    title: "第一次对话问数与数据目录",
    summary: "如何选择数据源、查看表结构与业务指标、写出高命中率的自然语言提问并利用建议追问。",
    audience: "具备对话权限的成员",
    prerequisites: ["管理员已配置模型服务并为你授权至少 1 个可用数据源"],
    entryPath: "对话页（/chat）→ 新建对话 → 数据库分析",
    keywords: ["问数", "提问", "数据源", "数据目录", "指标", "精选问法", "建议追问", "quickstart"],
    primaryAction: { label: "立即开始对话问数", to: "/chat", state: { chatMode: "datasource" } },
    steps: [
      {
        title: "选择目标数据源并检查就绪状态",
        path: "新建对话中心卡片 → 数据源下拉框",
        detail:
          "在「数据库分析」标签下选中你要查询的业务库。若页面提示「尚未配置模型服务」或列表为空，说明需要先联系管理员完成模型或数据源授权。",
      },
      {
        title: "打开「查看表结构与指标」摸底口径",
        path: "数据源标签右侧 → 查看表结构与指标（或对话顶栏数据源胶囊）",
        detail:
          "右侧抽屉会展示当前库的数据表、字段注释、管理员定义的标准指标与精选问法。点击任意精选问法即可直接填入输入框，避免字段名拼写或口径理解偏差。",
      },
      {
        title: "用「时间 + 维度 + 指标 + 呈现形式」提问",
        path: "底部输入框（支持 Enter 发送，Shift+Enter 换行）",
        detail:
          "发送问题后，界面会实时展示执行进度与工具调用步骤；回答完成后，输入框上方常会给出「建议追问」胶囊，点击即可沿当前上下文继续深挖。",
        highlights: [
          "写清时间范围：如“最近 30 天”“2026 年第一季度”“上个月”。",
          "写清分组与排序：如“按大区和门店分组，取成交额前 10”。",
          "写清图表诉求：如“画出按天折线图”“用柱状图对比占比”。",
        ],
      },
    ],
    callouts: [
      {
        tone: "tip",
        title: "不确定库里有什么数据时怎么问？",
        body: "直接先问“这个数据源主要有哪些表和核心指标？”，让助手先做一次结构摸底，再围绕具体表提业务问题。",
      },
      {
        tone: "warning",
        title: "单个会话绑定一个主数据源",
        body: "一旦在某个数据源下发起了第一条消息，该会话会锁定该数据源以保证上下文一致；需要查另一个库时，点击左侧「新建对话」即可。",
      },
    ],
    examples: [
      {
        label: "1. 摸底库表与核心字段",
        prompt: "先帮我了解当前数据源主要有哪些业务表、核心字段和关联关系。",
        chatMode: "datasource",
      },
      {
        label: "2. 趋势统计与图表展示",
        prompt: "统计最近 30 天每天的订单数和成交金额，按天画出折线图并总结波动原因。",
        chatMode: "datasource",
      },
      {
        label: "3. 排名拆解与占比分析",
        prompt: "按区域统计本季度销售额前 10 的门店及占比，给出柱状图和重点结论。",
        chatMode: "datasource",
      },
    ],
    faqs: [
      {
        question: "为什么输入框提示“当前角色没有对话权限”？",
        answer: "你的角色未包含 chat.use 权限。请联系管理员在「权限管理 → 角色」中勾选对话权限，或为你调整所属角色。",
      },
      {
        question: "为什么结果表里没有我预期的全部数据？",
        answer: "先查看聊天顶栏是否有「范围：xxx」标记——如果有，说明当前账号受部门行级数据权限限制；若无范围标记，也可能是单次查询触发了全局最大行数上限。",
      },
    ],
  },
  {
    slug: "results-charts",
    categoryId: "getting-started",
    icon: "table",
    title: "查看 SQL、全量结果表与图表下钻",
    summary: "核对模型生成的只读 SQL、分页查看完整查询结果、下载明细以及通过图表点击和反馈提升准确率。",
    audience: "全体对话用户",
    prerequisites: ["已完成至少一次产生查询结果或图表的对话"],
    entryPath: "对话消息体 → 结果卡片 / 图表卡片 / 执行轨迹",
    keywords: ["SQL", "结果表", "查看数据", "导出 CSV", "导出 Excel", "图表下钻", "点赞", "纠错", "反馈"],
    primaryAction: { label: "去对话页查看历史结果", to: "/chat" },
    secondaryActions: [
      { label: "ECharts 图表交互", to: "/guide/echarts-charts" },
      { label: "Python 高阶分析", to: "/guide/python-analysis" },
      { label: "多 Sheet Excel", to: "/guide/multi-sheet-excel" },
    ],
    steps: [
      {
        title: "核对 SQL 与查询状态",
        path: "消息上方执行过程 / 结果卡片 → 查看 SQL",
        detail:
          "每次数据库查询都会记录实际执行的只读 SQL 语句与返回行数。如果结果超过预览上限，卡片会提示已截断或引导打开全量结果弹窗。",
      },
      {
        title: "打开「查看数据」分页浏览与导出明细",
        path: "结果卡片 → 查看数据 / 下载 CSV / 下载 Excel",
        detail:
          "点击「查看数据」可在弹窗中按页浏览完整结果集（不把成千上万行直接塞满页面）；拥有导出权限（export.data）的成员可将完整结果导出为 CSV 或 Excel。",
      },
      {
        title: "图表交互、点击下钻与语义反馈",
        path: "图表卡片 → 点击数据点 / 右上角操作栏 / 消息底部反馈",
        detail:
          "点击折线图、柱状图或饼图中的任意数据点，输入框会自动预填带对应维度的下钻追问；同时你可以使用消息底部的赞/踩或纠错入口，帮助管理员将准确 SQL 沉淀为 Few-Shot 示例。",
        highlights: [
          "图表卡片右上角支持放大查看、导出图片以及「固定」到数据看板。",
          "结果卡片支持一键「生成报告」，直接将当前结果与结论转入报告中心。",
        ],
      },
    ],
    fields: [
      { name: "查看数据", description: "分页加载完整查询结果（基于服务端 artifact 文件流式读取）", note: "所有可见用户可用" },
      { name: "下载 CSV / Excel", description: "导出当前查询的完整结果集文件并写入审计日志", note: "需要 export.data 权限" },
      { name: "生成报告", description: "以当前查询结果为基础创建一篇可编辑的报告", note: "需要 report.create 权限" },
      { name: "固定", description: "将图表及其底层 SQL 固定到指定数据看板", note: "仅支持具备 SQL 的图表" },
    ],
    callouts: [
      {
        tone: "tip",
        title: "点击图表数据点不会立刻乱发请求",
        body: "点击图表数据点只会把下钻提示语填入底部输入框，你可以补充筛选条件后再按 Enter 发送。",
      },
    ],
    faqs: [
      {
        question: "为什么「下载 CSV / Excel」按钮是禁用的？",
        answer: "导出数据需要角色具备 export.data 权限。如业务需要下载明细，请联系管理员为你所在角色开启该权限。",
      },
      {
        question: "导出文件里的行数为什么和页面预览不一样？",
        answer: "消息正文中的结果预览仅展示前几十行以便快速阅读，而「查看数据」弹窗和 CSV/Excel 下载读取的是受控行数上限内的完整结果集。",
      },
    ],
  },
  {
    slug: "excel-csv-analysis",
    categoryId: "files",
    icon: "spreadsheet",
    title: "Excel / CSV 表格分析与表头调整",
    summary: "上传本地 .xlsx 或 .csv 文件，自动识别 Sheet 并转换成可交互 SQL 数据表进行清洗与统计。",
    audience: "具备对话权限的成员",
    prerequisites: ["准备好待分析的 .xlsx 或 .csv 文件", "具备 chat.use 权限"],
    entryPath: "对话页（/chat）→ 新建对话 → Excel / CSV 文件",
    keywords: ["Excel", "CSV", "xlsx", "表头", "多 Sheet", "上传表格", "文件分析"],
    primaryAction: { label: "去上传表格分析", to: "/chat", state: { chatMode: "file" } },
    steps: [
      {
        title: "切换到「Excel / CSV 文件」模式并上传",
        path: "新建对话中心卡片 → 点击「Excel / CSV 文件」标签 → 选择或拖入文件",
        detail:
          "支持单次上传一个或多个 Excel（.xlsx）或 CSV（.csv）文件，系统会解析每个工作表（Sheet）的列名、行数与样本行，并生成临时分析表。",
      },
      {
        title: "核对预览并按需调整表头行号",
        path: "文件预览面板 → 表头行选择器",
        detail:
          "很多业务导出表前 1~3 行是标题栏、合并单元格或导出时间说明，导致第 1 行不是真正列名。在预览面板修改对应文件的表头行号后，系统会立刻重新解析列名。",
      },
      {
        title: "确认解析就绪后直接提问",
        path: "底部输入框 → 输入统计或校验问题",
        detail:
          "预览面板显示解析完成后，即可像查数据库一样提问（支持分组汇总、去重、多 Sheet 关联对比与画图）。",
      },
    ],
    callouts: [
      {
        tone: "warning",
        title: "表格分析与普通附件入口的区别",
        body: "如果在「数据库分析」或普通对话里用回形针上传 .xlsx/.csv，系统会自动引导切换或提醒你在新建对话的「Excel / CSV 文件」模式开启结构化表格会话。",
      },
    ],
    examples: [
      {
        label: "1. 数据质量核查与基础汇总",
        prompt: "先检查已上传表格的列名、行数、缺失值和异常值，再按核心分类做汇总统计。",
        chatMode: "file",
      },
      {
        label: "2. 多表 / 多 Sheet 对账分析",
        prompt: "对比上传的多张表格，按关键编码关联后找出差异明细并汇总原因。",
        chatMode: "file",
      },
    ],
    faqs: [
      {
        question: "上传后发现列名变成了 Unnamed 或业务标题，怎么办？",
        answer: "在文件预览面板里把该文件的「表头行」调整到真正包含列名的那一行（例如第 2 行或第 3 行），系统会自动重新预览并重命名字段。",
      },
      {
        question: "文件分析会话里的图表也能固定到看板吗？",
        answer: "文件分析使用的是该会话的临时表，与长期在线数据库不同，适合在对话中直接产出结果与报告导出；长期监控建议使用业务库数据源。",
      },
    ],
  },
  {
    slug: "file-datasets",
    categoryId: "files",
    icon: "database",
    title: "保存与复用数据集、追加多表",
    summary: "在已开启的文件会话中继续追加新表格，或将常用静态基础表保存为「我的数据集」长期复用。",
    audience: "具备对话权限的成员",
    prerequisites: ["已创建一个「Excel / CSV 文件」分析会话"],
    entryPath: "文件会话顶栏「文件表」弹窗 / 新建对话「Excel / CSV 文件」模式",
    keywords: ["数据集", "追加文件", "多表", "复用", "文件表", "saveDataset"],
    primaryAction: { label: "打开文件分析模式", to: "/chat", state: { chatMode: "file" } },
    steps: [
      {
        title: "在现有文件会话中查看与追加新表",
        path: "文件会话顶栏 → 点击文件表胶囊 → 追加文件",
        detail:
          "分析中途如果又拿到一份补充明细表（比如商品映射表或上月流水），无需重开对话，直接在文件表管理弹窗点击追加上传，新表会加入同一分析环境供关联查询。",
      },
      {
        title: "保存为「我的数据集」",
        path: "文件表管理弹窗 → 输入数据集名称 → 保存为数据集",
        detail:
          "把清洗好表头的一组常用参考表（如门店台账、区域编码表）保存为数据集后，后续随时可以从数据集列表中复用，不必每次重新上传与调表头。",
      },
      {
        title: "基于已有数据集快速新建会话",
        path: "新建对话 → Excel / CSV 文件 → 从「已保存数据集」选择",
        detail:
          "选中已有数据集后可直接开始提问，系统会为你克隆一套独立分析环境，互不干扰。",
      },
    ],
    callouts: [
      {
        tone: "tip",
        title: "数据集仅当前创建人可用",
        body: "你保存的文件数据集遵循个人归属隔离，其他成员无法看到或读取你的私有数据集。",
      },
    ],
    faqs: [
      {
        question: "对数据集发起新会话后，再追加文件会改掉原数据集吗？",
        answer: "不会。基于数据集新建的会话会克隆独立的会话表副本，后续在会话内追加文件只影响当前会话。",
      },
      {
        question: "AI 正在回复时能追加文件或保存数据集吗？",
        answer: "运行过程中会暂时锁定追加操作，等待当前回答结束后即可正常追加文件或保存数据集。",
      },
    ],
  },
  {
    slug: "attachments",
    categoryId: "files",
    icon: "paperclip",
    title: "Word / PDF / 文本与图片附件问答",
    summary: "在任意对话中附上口径文档、需求说明或数据截图，让助手结合附件内容完成解释或查数。",
    audience: "具备对话权限的成员",
    prerequisites: ["具备 chat.use 权限", "识别图片或扫描版 PDF 需选用支持视觉（Vision）的模型"],
    entryPath: "对话输入框左下角「上传附件」按钮 / 直接拖拽或粘贴文件",
    keywords: ["附件", "PDF", "Word", "docx", "txt", "md", "图片", "截图", "视觉模型", "扫描件"],
    primaryAction: { label: "前往对话页", to: "/chat" },
    steps: [
      {
        title: "上传或粘贴非表格类附件",
        path: "输入框工具栏 → 回形针图标（或直接拖入/Ctrl+V 粘贴截图）",
        detail:
          "支持 .docx、.pdf、.txt、.md 以及 .png、.jpg、.jpeg、.webp 格式；单次最多可附带 5 个附件，点击已上传附件标签可预览内容或移除。",
      },
      {
        title: "检查视觉能力提示并按需切换模型",
        path: "输入框上方黄色提示条 → 切换视觉模型",
        detail:
          "如果你上传了图片或包含扫描页的 PDF，而当前选中的模型不支持视觉理解，输入框上方会出现提示条，点击「切换视觉模型」即可一键切到支持视觉的模型。",
      },
      {
        title: "结合附件与数据库一起提问",
        path: "输入框发送问题 / 顶栏「附件」弹窗管理已上传文件",
        detail:
          "你可以让助手“按附件里的指标定义文档去查数据库”，也可以直接基于纯附件创建一个文档问答会话。",
      },
    ],
    fields: [
      { name: "支持文档格式", description: "Word（.docx）、PDF（.pdf）、纯文本（.txt / .md）", note: "自动提取文本结构与页码" },
      { name: "支持图片格式", description: "PNG、JPG/JPEG、WebP", note: "需要当前模型开启 vision 能力" },
      { name: "单次上传数量", description: "最多 5 个非表格附件", note: "超出部分会自动忽略并提示" },
    ],
    callouts: [
      {
        tone: "warning",
        title: "扫描版 PDF 没切视觉模型会丢内容",
        body: "纯图片扫描件没有可提取文本层；若看到「当前模型不支持视觉」警示却未切换模型，图片页内容将无法被模型解析。",
      },
    ],
    faqs: [
      {
        question: "没有视觉模型选项怎么办？",
        answer: "模型列表由管理员在「设置 → 模型服务」维护。如果没有带视觉能力的模型，请联系管理员补充多模态模型并启用视觉标记。",
      },
      {
        question: "在已有会话里能继续补充或删除附件吗？",
        answer: "可以。点击会话顶栏的「附件 · N 个」胶囊打开管理弹窗，支持预览、继续添加或删除已有附件。",
      },
    ],
  },
  {
    slug: "dashboards",
    categoryId: "workflows",
    icon: "dashboard",
    title: "数据看板：固定图表与定时刷新",
    summary: "将对话中验证好的图表固定为长期监控看板，支持卡片排序、SQL 微调、手动与自动定时刷新。",
    audience: "全体登录成员",
    prerequisites: ["已有通过数据库查询生成且带 SQL 的图表卡片"],
    entryPath: "图表卡片右上角「固定」 / 左侧边栏「数据看板（/dashboards）」",
    keywords: ["看板", "dashboard", "固定", "刷新", "自动刷新", "卡片", "cron", "排序"],
    primaryAction: { label: "打开数据看板", to: "/dashboards" },
    steps: [
      {
        title: "从对话图表固定到看板",
        path: "对话图表卡片右上角 → 点击「固定」→ 选择已有看板或新建看板",
        detail:
          "固定操作会保存当前图表的展示配置与底层查询 SQL，你也可以在保存时修改卡片标题。",
      },
      {
        title: "管理卡片顺序、宽窄与 SQL",
        path: "数据看板页（/dashboards）→ 卡片操作栏",
        detail:
          "进入看板详情后，支持左右调整卡片顺序、切换列宽布局、编辑卡片名称或底层 SQL，以及单独刷新某张卡片。",
      },
      {
        title: "配置定时自动刷新与分享",
        path: "看板顶栏 → 定时刷新设置 / 分享按钮",
        detail:
          "可选择预设周期（关闭、每小时、每 6 小时、每天 08:00、工作日 09:00）或自定义 Cron 与时区；若具备分享权限，还可生成只读看板分享链接。",
      },
    ],
    fields: [
      { name: "全部刷新", description: "按创建人当前权限并发重新执行看板内所有卡片查询", note: "同步更新最近刷新时间" },
      { name: "定时刷新预设", description: "关闭 / 每小时 / 每 6 小时 / 每天 08:00 / 工作日 09:00", note: "默认 Asia/Shanghai 时区" },
      { name: "卡片编辑", description: "支持修改卡片标题、图表说明与查询 SQL", note: "仍受只读 SQL 守卫校验" },
    ],
    callouts: [
      {
        tone: "tip",
        title: "定时刷新失败会在看板顶部提醒",
        body: "如果某个数据源密码变更、权限收回或开启了未兼容的表策略，看板顶部会显示「上次自动刷新失败」详情，方便及时排查。",
      },
    ],
    faqs: [
      {
        question: "为什么有的图表卡片右上角没有「固定」按钮？",
        answer: "看板刷新需要重新执行底层数据库 SQL。不绑定数据库查询 SQL 的图表（例如部分纯文件或静态示意）不支持固定到可刷新看板。",
      },
      {
        question: "别人打开我分享的看板链接会看到我的实时最新数据还是固定时的数据？",
        answer: "分享链接展示的是你该看板当前已刷新的数据卡片快照，访问者无需登录，也不会拥有编辑或重新触发后台查询的权限。",
      },
    ],
  },
  {
    slug: "reports-export",
    categoryId: "workflows",
    icon: "report",
    title: "报告中心与多格式离线导出",
    summary: "将单次结果或整段分析沉淀为图文报告，支持在线微调编辑并导出 HTML、Word、Markdown 或 PDF。",
    audience: "全体成员（创建与编辑需 report.create）",
    prerequisites: ["生成或编辑报告需角色具备 report.create 权限"],
    entryPath: "结果卡片「生成报告」 / 左侧边栏「报告中心（/reports）」",
    keywords: ["报告", "报告中心", "导出", "HTML", "Word", "docx", "Markdown", "PDF", "对话导出"],
    primaryAction: { label: "进入报告中心", to: "/reports" },
    steps: [
      {
        title: "两种方式创建分析报告",
        path: "方式 A：对话中让助手整理成报告；方式 B：结果卡片点击「生成报告」",
        detail:
          "系统会自动把正文结论、SQL 结果引用与交互图表汇编到报告详情页，并标注来源（对话生成或定时任务）及关联数据源。",
      },
      {
        title: "在线检索、微调与管理报告",
        path: "报告中心（/reports）→ 搜索 / 来源筛选（对话·定时）/ 数据源筛选",
        detail:
          "点击任意报告进入详情页，右侧会自动提取目录大纲；拥有 report.create 权限时，可以直接编辑报告标题与 Markdown 正文并保存。",
      },
      {
        title: "导出为离线文件交付",
        path: "报告详情页右下角导出按钮 / 报告列表操作 / 对话顶栏「导出」",
        detail:
          "报告支持导出为离线 HTML、Word（.docx）、Markdown（.md）或打印为 PDF；如果只想保留原始问答过程，也可在对话页右上角导出整段对话的离线 HTML 或 Markdown。",
        highlights: [
          "离线 HTML：内置交互图表、数据表与可展开内容，发给同事双击即可离线打开。",
          "Word（.docx）：自动将文本排版并将图表与 Mermaid 流程示意图转为图片嵌入。",
        ],
      },
    ],
    examples: [
      {
        label: "让助手整理阶段复盘报告",
        prompt: "基于刚才的查询结果和图表，帮我整理一份结构清晰的阶段复盘分析报告，包含核心结论、异常拆解和后续建议。",
        chatMode: "datasource",
      },
    ],
    faqs: [
      {
        question: "离线 HTML 和 Word 导出有什么区别？",
        answer: "离线 HTML 保留图表鼠标悬停交互与表格展开能力，适合电子传阅；Word（.docx）把图表光栅化为高清图片并排好章节样式，适合二次批注编辑或正式汇报存档。",
      },
      {
        question: "为什么我看得到报告列表，却无法编辑或删除？",
        answer: "编辑与新建报告需要 report.create 权限；如果权限被管理员关闭，你仍可查看已有报告内容。",
      },
    ],
  },
  {
    slug: "public-shares",
    categoryId: "workflows",
    icon: "share",
    title: "公开分享链接与撤销管理",
    summary: "将对话、分析报告或数据看板以受控只读链接分享给外部协作者，并随时统一查看与撤销。",
    audience: "具备分享权限（share.create）的成员",
    prerequisites: ["角色拥有 share.create 权限", "平台设置中未将分享功能禁止或限制为 0"],
    entryPath: "对话/报告/看板顶栏「分享」按钮 · 报告中心 → 分享管理（/reports?tab=shares）",
    keywords: ["分享", "公开链接", "有效期", "撤销", "share", "只读投影"],
    primaryAction: { label: "管理我的分享链接", to: "/reports?tab=shares" },
    steps: [
      {
        title: "为对话、报告或看板创建分享链接",
        path: "目标页面右上角 → 点击「分享」→ 选择有效期（1 天 / 7 天 / 30 天）→ 创建链接",
        detail:
          "系统会生成一条唯一的只读访问 URL 并显示当前对象所有仍生效的历史链接；实际可选最长天数受管理员在「设置 → 分享」配置的上限控制。",
      },
      {
        title: "复制链接分发给外部读者",
        path: "分享弹窗 → 复制链接",
        detail:
          "收到链接的人无需登录 DataChat 即可直接查看该对象（如分享对话中的关联报告也可以在只读视图内点开），页面会清晰标明只读分享状态。",
      },
      {
        title: "在「分享管理」集中检查与撤销",
        path: "报告中心 → 分享管理标签页（或对象自身分享弹窗）→ 撤销",
        detail:
          "支持按「生效中 / 全部」筛选你创建的所有对话、报告和看板分享，点击「撤销」后链接立即失效，外部再访问会提示链接已失效。",
      },
    ],
    fields: [
      { name: "支持对象类型", description: "对话（conversation）、报告（report）、数据看板（dashboard）" },
      { name: "可选有效期", description: "1 天 / 7 天 / 30 天（不超过管理员设置的最长分享天数）" },
      { name: "安全边界", description: "只读投影，不暴露数据库密码、API Key、后台配置或交互式新查询入口" },
    ],
    callouts: [
      {
        tone: "warning",
        title: "分享是属主数据结果的只读投影",
        body: "对外分享的是你本人有权查看的结果内容，请勿将涉密或敏感明细在无审批情况下设为长期公开链接；不用时建议及时撤销。",
      },
    ],
    faqs: [
      {
        question: "分享链接会被别人用来继续向数据库提问吗？",
        answer: "不会。公开分享页面仅提供静态只读浏览与已沉淀结果的查看，没有任何提问输入框或新 SQL 执行能力。",
      },
      {
        question: "删除原报告或对话后，分享链接还能打开吗？",
        answer: "不能。原对象被删除后，对应分享会失去目标内容，在分享管理列表也会标记为已删除对象且可撤销清理。",
      },
    ],
  },
  {
    slug: "scheduled-tasks",
    categoryId: "workflows",
    icon: "clock",
    title: "定时任务、执行历史与站内通知",
    summary: "配置自动化周期巡检任务，先手动试跑验证口径，并在每次运行后通过站内通知直达当期报告。",
    audience: "同时具备 chat.use 与 report.create 权限的成员",
    prerequisites: ["角色同时具备 chat.use 和 report.create 权限", "至少有 1 个授权的数据源"],
    entryPath: "左侧边栏「定时任务（/scheduled）」",
    keywords: ["定时任务", "自动报告", "日报", "周报", "cron", "时区", "通知铃铛", "执行历史"],
    primaryAction: { label: "管理定时任务", to: "/scheduled" },
    steps: [
      {
        title: "新建定时任务并设定执行周期",
        path: "定时任务页 → 点击「新建任务」",
        detail:
          "填写任务名称、目标数据源、分析问题（建议使用相对时间表述如“昨天”“上周一至周日”）、执行频率与时区，也可单独指定该任务使用的模型。",
      },
      {
        title: "点击「立即运行」先试跑一遍",
        path: "任务列表操作列 → 立即运行 → 执行历史",
        detail:
          "不要等第二天早上才发现问题。新建完立刻点一次「立即运行」，待执行完成后在「执行历史」查看状态（成功 / 失败 / 已跳过）及生成的报告质量。",
      },
      {
        title: "启用/暂停与通知铃铛接收结果",
        path: "侧边栏顶部通知铃铛图标",
        detail:
          "每次任务按计划跑完后，站内通知铃铛会点亮未读角标；点开通知即可直接跳到本次生成的分析报告，也能在任务列表随时点击状态开关暂停任务。",
      },
    ],
    fields: [
      { name: "频率预设", description: "每天（HH:MM）、每周一（HH:MM）、每月 1 日（HH:MM）或自定义 5 段 Cron 表达式", note: "例如 0 9 * * 1-5 表示工作日 09:00" },
      { name: "时区（Timezone）", description: "默认读取浏览器当前时区（常见为 Asia/Shanghai）", note: "决定定时触发的本地时间基准" },
      { name: "执行状态", description: "成功（success）/ 失败（failed）/ 已跳过（skipped）/ 执行中（running）" },
    ],
    callouts: [
      {
        tone: "tip",
        title: "Prompt 里写相对时间，不要写死日期",
        body: "例如写“统计昨天各渠道成交额并对比前日”，比写“统计 2026 年 12 月 6 日数据”更适合长期每天自动运行。",
      },
    ],
    faqs: [
      {
        question: "为什么页面提示「无法创建定时任务」？",
        answer: "定时任务需要在后台模拟你的身份执行对话并生成报告，因此必须同时具备 chat.use 和 report.create 两项权限。",
      },
      {
        question: "定时任务在什么权限范围内查数？",
        answer: "定时任务在后台启动时会重新读取任务创建人最新的角色权限、数据源授权与部门行级范围，如果权限已被收回，当次运行会失败并记录原因。",
      },
    ],
  },
  {
    slug: "memory-skills",
    categoryId: "workflows",
    icon: "brain",
    title: "我的记忆与 /skill 技能调用",
    summary: "用长期记忆固化个人口径习惯，并用斜杠命令 / 快速调用管理员配置的标准化分析技能。",
    audience: "全体对话成员",
    prerequisites: ["记忆自动注入需管理员未在全局设置中关闭记忆功能"],
    entryPath: "左侧边栏「我的记忆（/memory）」 · 对话输入框键入 /",
    keywords: ["记忆", "记住", "画像", "固定指令", "偏好", "事实", "核心记忆", "技能", "slash", "/"],
    primaryAction: { label: "管理我的记忆", to: "/memory" },
    steps: [
      {
        title: "通过对话或表单沉淀个人记忆",
        path: "对话中直接说“记住：…” / 「我的记忆」页 → 新增记忆",
        detail:
          "遇到希望助手反复记住的规则（如金额单位、剔除测试账号规则），既可以在聊天中让助手记录，也可以在「我的记忆」中手动分类创建或编辑。",
      },
      {
        title: "区分全局与数据源记忆，标记核心条目",
        path: "记忆编辑抽屉 → 适用范围（全局 / 指定数据源）与「核心」星标",
        detail:
          "只对某个业务库成立的口径请绑定到「数据源」，避免跨库误用；「画像 / 固定指令 / 偏好」类型的条目支持星标为核心记忆，优先参与召回。",
      },
      {
        title: "在输入框用 / 召唤专业分析技能",
        path: "对话输入框 → 输入 / → 上下键或点击选择技能",
        detail:
          "当管理员配置了分析技能且你有 skill.use 权限时，输入框输入 / 会弹出匹配当前数据源或全局可用的技能列表，选中后带着技能规范提问会更稳。",
      },
    ],
    fields: [
      { name: "记忆类型（kind）", description: "画像（profile）、固定指令（instruction）、偏好（preference）、事实（fact）", note: "前 3 类支持标为核心记忆" },
      { name: "适用范围（scope）", description: "全局（global）对所有会话生效；数据源（datasource）仅针对选定数据源生效" },
      { name: "个人记忆开关", description: "在「我的记忆」页右上角可随时关闭，不删除旧记录，关闭后暂停注入对话", note: "受管理员全局开关总控" },
    ],
    callouts: [
      {
        tone: "tip",
        title: "个人偏好放记忆，团队统一口径交给语义层",
        body: "像“我习惯用万元看数据”适合放个人记忆；如果是全公司统一的 GMV 定义，建议反馈给管理员写入数据源语义层，让所有人都能受益。",
      },
    ],
    examples: [
      {
        label: "让助手记住常用展示口径",
        prompt: "记住：后续分析订单金额时默认按万元保留两位小数，并剔除状态为已取消的测试订单。",
        chatMode: "datasource",
      },
    ],
    faqs: [
      {
        question: "为什么页面顶部提示「管理员已全局关闭记忆功能」？",
        answer: "当管理员在「设置 → 通用」关闭了全局记忆时，所有人的记忆注入会暂停，但已保存的历史记忆不会被删除，重新开启后立即恢复。",
      },
      {
        question: "为什么我在输入框打 / 没有弹出技能菜单？",
        answer: "需要同时满足：你的角色具备 skill.use 权限、管理员已启用至少一个全局或适用当前数据源的技能，且当前输入框处于可提问就绪状态。",
      },
    ],
  },
  {
    slug: "security-scope",
    categoryId: "workflows",
    icon: "shield",
    title: "只读 SQL 守卫与部门数据范围说明",
    summary: "理解平台如何保证数据库零写入风险，以及开启部门行级权限（RLS）后的查询范围规则。",
    audience: "全体成员",
    prerequisites: ["了解所查询数据源是否由管理员启用了部门范围限制"],
    entryPath: "对话页顶栏「范围：部门名称」徽标 · 错误提示说明",
    keywords: ["安全", "只读", "守卫", "行级权限", "RLS", "部门", "范围", "拒绝访问", "限制"],
    primaryAction: { label: "返回对话工作台", to: "/chat" },
    steps: [
      {
        title: "全链路只读 SQL 守卫校验",
        path: "模型生成 SQL → 服务端 SQL Guard → 只读执行器",
        detail:
          "模型生成的每一条 SQL 在下发到业务库之前都必须通过静态语法与权限守卫：仅允许只读 SELECT 查询，禁止一切写操作、删库、系统敏感表探查及危险函数，并自动附加行数上限与超时保护。",
      },
      {
        title: "识别顶栏的「范围：部门」标记",
        path: "对话顶栏 → 紫色「范围：xxx」标签",
        detail:
          "当管理员将你分配到特定部门且目标数据源开启了行级数据权限（RLS）时，所有查询都会在连接数据库前自动改写过滤条件，使你只能查到所属部门及其下级子部门的数据。",
      },
      {
        title: "遇到拒绝访问提示时的正确处理方式",
        path: "对话错误卡片 / 数据目录范围提示",
        detail:
          "受控数据源遵循「默认拒绝（Fail-Closed）」原则：如果某张表尚未分类策略、你的账号未归属任何部门或映射缺失，系统会直接拒绝查询而不是放行全表。此时请联系管理员完善策略或部门配置。",
      },
    ],
    callouts: [
      {
        tone: "warning",
        title: "系统绝不会因为“查询很简单”绕过权限或守卫",
        body: "包括定时任务、数据看板刷新、技能脚本读取产物以及历史对话，均会严格校验权限与数据范围快照。",
      },
    ],
    faqs: [
      {
        question: "为什么我查某张表时提示「该表尚未配置数据范围策略」或「未分配部门」？",
        answer: "这说明该数据源已开启严格行级隔离。为了防止数据越权泄露，未分类表和无部门账号一律拒绝访问，需要管理员在后台「数据源 → 数据范围」完成表策略与账号部门配置。",
      },
      {
        question: "我调换了部门后，以前的历史对话记录还能看到旧部门明细吗？",
        answer: "系统会校验访问权限与快照策略，在重新查询、刷新看板或导出产物时都会重新解析你当前最新的所属部门与授权状态。",
      },
    ],
  },
];
