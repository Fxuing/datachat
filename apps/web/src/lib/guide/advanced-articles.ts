import type { GuideArticle } from "./types";

export const ADVANCED_GUIDE_ARTICLES: GuideArticle[] = [
  {
    slug: "echarts-charts",
    categoryId: "advanced",
    icon: "barChart",
    title: "ECharts 交互式数据图表（切换图型、排序与下钻）",
    summary: "把查询结果直接渲染为柱状图、折线图、面积图、饼图或散点图，并在前端免重查切换图型、排序、导出 PNG 与点击下钻。",
    audience: "全体对话成员",
    prerequisites: ["已通过数据库分析或文件分析产生至少一次结构化结果集"],
    entryPath: "对话中让助手画图（make_chart）→ 对话正文 ECharts 图表卡片",
    keywords: [
      "ECharts",
      "图表",
      "柱状图",
      "折线图",
      "面积图",
      "饼图",
      "散点图",
      "明细表",
      "排序",
      "PNG",
      "下钻",
      "make_chart",
    ],
    primaryAction: { label: "去对话画一张图", to: "/chat", state: { chatMode: "datasource" } },
    secondaryActions: [{ label: "查看看板固定", to: "/guide/dashboards" }],
    steps: [
      {
        title: "在提问时直接指定想要的交互图型与聚合方式",
        path: "对话输入框 → 描述横轴/纵轴/分组系列与图型",
        detail:
          "助手会自动调用 make_chart 工具基于已有查询结果生成 ECharts 配置，并在对应分析段落下方就地渲染图表（支持柱状图 bar、折线图 line、面积图 area、饼图 pie、散点图 scatter）。",
        highlights: [
          "多系列对比：例如“按大区分系列画出每月销售额折线图”。",
          "自动聚合：同一横轴有多行记录时，支持 sum（求和）、avg（均值）、count（计数）、min/max。",
        ],
      },
      {
        title: "免重跑 SQL，在图表卡片顶栏切换图型与排序",
        path: "图表卡片右上角工具栏 → 图型切换 / 排序 / 明细表",
        detail:
          "无需重新向大模型提问，点击卡片工具栏即可在柱状图、折线图、面积图、饼图及「明细表」之间实时切换；点击排序按钮可按默认、降序、升序循环重排数据，点击图例可显示/隐藏指定系列。",
      },
      {
        title: "全屏查看、下载高清 PNG、点击下钻与固定看板",
        path: "图表卡片 → 点击数据点 / 放大 / 下载 PNG / 固定",
        detail:
          "点击图内任意柱子、折点或扇区，底部输入框会自动预填带对应维度条件的下钻追问；右上角支持 2 倍像素比导出 PNG 图片，或点「固定」沉淀到数据看板长期追踪。",
      },
    ],
    fields: [
      { name: "支持交互图型", description: "柱状图（bar）、折线图（line）、面积图（area）、饼图（pie）、散点图（scatter）与明细表视图" },
      { name: "支持聚合函数", description: "sum（求和）、avg（平均值）、count（计数）、min（最小值）、max（最大值）" },
      { name: "客户端交互操作", description: "图型热切换、默认/降序/升序循环排序、图例筛选、全屏弹窗、PNG 下载、点击数据点下钻" },
      { name: "与 Python 静图分工", description: "常规趋势、对比、占比与基础散点图用 ECharts；箱线图、热力图、带置信区间回归图交给 Python matplotlib", note: "见《Python 高阶分析》" },
    ],
    callouts: [
      {
        tone: "tip",
        title: "数据量很大时先聚合再画图",
        body: "ECharts 图表输入存在行数上限保护（MAX_CHART_INPUT_ROWS）；如果你要画几万笔原始流水，先在提问里明确“按天汇总”或“按品类聚合后画图”。",
      },
    ],
    examples: [
      {
        label: "1. 多系列折线趋势对比",
        prompt: "统计最近 6 个月各产品线的月度销售额，用多系列折线图对比走势并标出拐点。",
        chatMode: "datasource",
      },
      {
        label: "2. Top-N 排行与占比切换",
        prompt: "按省份统计本季度成交额前 10 名，先用柱状图展示并方便我切换成饼图看占比。",
        chatMode: "datasource",
      },
      {
        label: "3. 散点分布观察",
        prompt: "抽取各门店的客单价与日均订单量，画散点图观察门店分层情况。",
        chatMode: "datasource",
      },
    ],
    faqs: [
      {
        question: "柱状图想换成折线图或明细表，需要让 AI 重新查数吗？",
        answer: "不需要。ECharts 图表卡片右上角内置了图型切换与「明细表」按钮，直接在前端瞬时切换，零等待且不额外消耗模型额度。",
      },
      {
        question: "为什么点击「散点图」时右上角没有降序/升序按钮？",
        answer: "散点图的横纵轴均为连续数值坐标，排序切换仅针对分类轴（柱状图、折线图、面积图、饼图）开启。",
      },
    ],
  },
  {
    slug: "mermaid-diagrams",
    categoryId: "advanced",
    icon: "gitBranch",
    title: "Mermaid 结构图、ER 图与业务流程图",
    summary: "在对话和报告中直接渲染实体关系 ER 图、业务流程图、时序图、状态流转图与分析拆解思维导图。",
    audience: "全体成员",
    prerequisites: ["无需额外权限，在对话提问或报告编辑中使用即可"],
    entryPath: "对话回答正文 / 报告正文（```mermaid 代码块原位渲染）",
    keywords: [
      "Mermaid",
      "ER图",
      "erDiagram",
      "流程图",
      "flowchart",
      "时序图",
      "sequenceDiagram",
      "状态机",
      "stateDiagram",
      "思维导图",
      "mindmap",
      "甘特图",
      "gantt",
    ],
    primaryAction: { label: "去对话生成结构图", to: "/chat", state: { chatMode: "datasource" } },
    steps: [
      {
        title: "让助手基于真实库表或业务链路画结构图",
        path: "对话输入框 → 要求绘制 ER 图 / 流程图 / 状态流转图 / 思维导图",
        detail:
          "当你想梳理多个表的主外键关系、指标口径计算分支或订单状态流转时，助手会结合 db_schema 与查询结果生成标准 Mermaid 图表并在正文原位渲染。",
        highlights: [
          "erDiagram：展示业务库核心表与字段关联关系。",
          "flowchart / stateDiagram-v2：梳理业务审批流程、指标拆解路径与状态机。",
          "sequenceDiagram / mindmap / gantt：表达跨系统调用时序、异动归因树或排期。",
        ],
      },
      {
        title: "切换源码与打开全屏缩放平移视图",
        path: "Mermaid 卡片右上角 →「源码 / 图表」切换 · 点击图表或「全屏」",
        detail:
          "点击卡片右上角可随时切到原始 Mermaid 文本进行复制复用；点击图表或「全屏」按钮会弹出大图浏览窗，支持 25%～400% 滚轮/按钮缩放、按住拖拽平移以及一键重置视图。",
      },
      {
        title: "随分析报告自动导出为离线文件",
        path: "报告详情页 → 导出离线 HTML / Word（.docx）",
        detail:
          "放进报告中的 Mermaid 图表会在导出离线 HTML 时保留矢量展示，在导出 Word（.docx）时自动光栅化为高清晰度图片嵌入文档。",
      },
    ],
    fields: [
      { name: "erDiagram", description: "实体关系图，适合基于 db_schema 梳理核心业务表关联" },
      { name: "flowchart", description: "流程图，适合口径计算逻辑、漏斗分支与判定条件说明" },
      { name: "stateDiagram-v2", description: "状态机流转图，适合订单、工单、退款等生命周期分析" },
      { name: "sequenceDiagram / mindmap / gantt", description: "分别用于接口/业务时序、指标归因思维导图与项目时间排期" },
      { name: "全屏缩放与平移", description: "支持 25% ~ 400% 缩放、滚轮缩放、鼠标拖拽平移与重置缩放" },
    ],
    callouts: [
      {
        tone: "warning",
        title: "Mermaid 用于结构表达，不替代数值图表",
        body: "看销售额趋势、柱状对比或占比请使用 ECharts 交互图表或 Python 统计图；Mermaid 专注于把表关联、口径规则与流程画清楚。",
      },
    ],
    examples: [
      {
        label: "1. 自动梳理数据源 ER 关系图",
        prompt: "先读取当前数据源的表结构，再用 Mermaid 的 erDiagram 画出核心业务表之间的关联关系，并标出关联字段。",
        chatMode: "datasource",
      },
      {
        label: "2. 订单状态流转图",
        prompt: "统计订单表里实际出现过的状态流转路径，用 Mermaid stateDiagram-v2 画出状态流转图并标出各状态当前订单量。",
        chatMode: "datasource",
      },
      {
        label: "3. 指标异常归因思维导图",
        prompt: "如果本月客单价出现下滑，请用 Mermaid mindmap 画出一张可落地验证的分析拆解思维导图。",
        chatMode: "datasource",
      },
    ],
    faqs: [
      {
        question: "如果模型生成的 Mermaid 语法偶尔报错怎么办？",
        answer: "渲染失败时卡片会自动保留可阅读的源码文本并提示「图表语法有误，已显示源码」，你可以直接让助手“修复上面 Mermaid 图的语法并重新渲染”。",
      },
      {
        question: "ER 图里的字段和关联是 AI 猜的吗？",
        answer: "平台提示词要求节点与字段必须来自 db_schema 真实内省结构、管理员在语义层配置的表关联或查询结果，不会凭空虚构关联关系。",
      },
    ],
  },
  {
    slug: "python-analysis",
    categoryId: "advanced",
    icon: "code",
    title: "Python 高阶分析（pandas / numpy / scipy / scikit-learn / matplotlib）",
    summary: "在隔离无网沙箱中运行 Python 科学计算，做假设检验、相关性矩阵、回归拟合、同期群留存、预测与统计静图。",
    audience: "具备「执行代码分析（analysis.code.run）」权限的成员",
    prerequisites: [
      "角色拥有 analysis.code.run 权限",
      "管理员已在服务端启用 CODE_ANALYSIS_ENABLED 并接入隔离 Python 沙箱",
    ],
    entryPath: "对话中提出统计/建模/预测类问题（自动调度 python_analyze 沙箱工具）",
    keywords: [
      "Python",
      "pandas",
      "numpy",
      "scipy",
      "statsmodels",
      "scikit-learn",
      "matplotlib",
      "箱线图",
      "热力图",
      "回归",
      "相关性",
      "假设检验",
      "p值",
      "分位数",
      "同期群",
      "预测",
      "异常检测",
    ],
    primaryAction: { label: "去对话做 Python 统计分析", to: "/chat", state: { chatMode: "datasource" } },
    secondaryActions: [{ label: "查看代码卡片示例或上传表格", to: "/chat", state: { chatMode: "file" } }],
    steps: [
      {
        title: "先由 SQL / 文件表聚合出合适粒度的数据集",
        path: "db_query 或 附件提取表格 → 生成 result artifact",
        detail:
          "Python 沙箱不能直连数据库，而是读取当前会话中已产出的查询结果（或 Word/PDF 附件提取的结构化表格）。常规筛选、Top-N、SUM/COUNT 等聚合仍先在数据库内算完，再交给 Python 精算。",
      },
      {
        title: "在沙箱中用科学计算库完成统计建模与绘图",
        path: "python_analyze 工具 → 隔离 Python 3 沙箱（pandas / numpy / scipy / statsmodels / scikit-learn / matplotlib）",
        detail:
          "提出假设检验、相关性矩阵、回归拟合、异常值识别、同期群留存或时间序列趋势预测时，助手会编写 Python 代码在无网络沙箱运行，产出汇总 JSON、新的派生结果表或高清统计静图（箱线图、小提琴图、相关性热力图、带回归线与置信区间的散点图）。",
      },
      {
        title: "查看代码、复用派生结果表，并接力出图或导出",
        path: "对话中的 PYTHON 代码分析卡片 → 统计图 / 派生结果表",
        detail:
          "每次执行的 Python 代码都会展示在深色代码卡片内，支持核对逻辑与一键复制；Python 产出的新结果表可继续调用 ECharts 画交互图、打包多 Sheet Excel 或写进报告。",
      },
    ],
    fields: [
      { name: "pandas / numpy", description: "多查询结果集联算、透视清洗、精确分位数、同期群矩阵（Cohort）与数值向量计算", note: "内置 pandas 2.2 / numpy 2.2" },
      { name: "scipy / statsmodels", description: "t 检验/卡方检验/Mann-Whitney U 检验、p 值计算、分布拟合与时间序列/线性回归诊断" },
      { name: "scikit-learn", description: "线性/多项式回归、K-Means 客户分群聚类、异常检测与特征相关性评估" },
      { name: "matplotlib", description: "绘制 ECharts 不擅长的箱线图、小提琴图、相关性热力图、残差图与回归置信区间散点图", note: "自动以静态 PNG 嵌入正文" },
      { name: "安全隔离机制", description: "沙箱无外网访问、无数据库直连，仅读取显式传入的输入数据集；执行代码与耗时全量写入审计日志" },
    ],
    callouts: [
      {
        tone: "warning",
        title: "绝不拿被截断的数据用 pandas 算全量总计",
        body: "如果前置 SQL 结果因超限被截断（truncated），平台会明确禁止直接用 pandas 对样本做全局求和/均值，而是先回到 SQL 预聚合后再送入 Python 计算。",
      },
      {
        tone: "tip",
        title: "不知道怎么开口？直接说统计学方法名或目标",
        body: "例如直接提“做相关性矩阵并画热力图”“对两组客单价做显著性检验（给出 p 值）”“按首次下单月画同期群留存热力图”。",
      },
    ],
    examples: [
      {
        label: "1. 相关性矩阵热力图与线性回归",
        prompt: "查询各渠道近半年投放花费、曝光量、点击量与成交额，用 Python 计算两两相关系数矩阵并画相关性热力图，再做投放花费对成交额的线性回归拟合（给出 R² 和 p 值）。",
        chatMode: "datasource",
      },
      {
        label: "2. 分布检验与箱线图异常排查",
        prompt: "取出各主要城市的订单客单价分布数据，用 Python 计算均值、中位数、P90/P99 分位数和四分位异常阈值，并用 matplotlib 画出分城市箱线图。",
        chatMode: "datasource",
      },
      {
        label: "3. 同期群（Cohort）留存分析",
        prompt: "按用户首次成交月份分组，统计后续 1~6 个月的复购留存情况，用 pandas 整理成留存率矩阵并画出热力图。",
        chatMode: "datasource",
      },
    ],
    faqs: [
      {
        question: "为什么我让助手写 Python 分析，却没有看到它调用代码分析工具？",
        answer: "请确认两件事：一是你的角色已被授予「执行代码分析（analysis.code.run）」权限；二是管理员已在部署环境中启用 Python 沙箱服务（CODE_ANALYSIS_ENABLED）。",
      },
      {
        question: "能直接在 Python 代码里写 pip install 或发起网络请求吗？",
        answer: "不能。为了保障企业数据安全，沙箱容器默认断网运行且仅开放预装科学计算库（numpy、pandas、scipy、statsmodels、scikit-learn、matplotlib）。",
      },
      {
        question: "Python 算出来的新表能再画 ECharts 图或者导出 Excel 吗？",
        answer: "可以。Python 写入输出目录的派生结果表会自动登记为会话结果 artifact，后续可继续用 make_chart 画交互图、用 create_excel 导出多 Sheet 工作簿或插入报告。",
      },
    ],
  },
  {
    slug: "multi-sheet-excel",
    categoryId: "advanced",
    icon: "workbook",
    title: "一键生成定制多 Sheet Excel 工作簿",
    summary: "将多条查询结果或 Python 派生结果表按指定业务名称和工作表结构打包成多 Sheet .xlsx，在对话中直接下载。",
    audience: "具备「导出 CSV / Excel（export.data）」权限的成员",
    prerequisites: ["角色具备 export.data 权限", "对话中已产出 1 个或多个查询/Python 结果表"],
    entryPath: "对话中要求整理多 Sheet Excel（调用 create_excel → 对话渲染下载卡片）",
    keywords: ["Excel", "xlsx", "多Sheet", "工作簿", "导出", "create_excel", "定制文件名"],
    primaryAction: { label: "去对话生成定制 Excel", to: "/chat", state: { chatMode: "datasource" } },
    steps: [
      {
        title: "先在同一会话准备好多个维度的结果表",
        path: "一次或多次提问 → 分别产出汇总表、明细表或 Python 计算结果表",
        detail:
          "你可以先分步让助手查出“整体汇总”“分区域明细”“异常清单”，或者复用本会话历史已查询出的结果（助手可通过 list_artifacts 找回）。",
      },
      {
        title: "指定工作簿文件名与每个 Sheet 的内容",
        path: "对话提问 → 明确说明文件名与各个工作表名称",
        detail:
          "直接告诉助手“把这几个结果整理成一个 Excel，文件名叫《2026Q1 经营复盘》，包含汇总、分区域、异常明细三个 Sheet”，助手会调用 create_excel 生成 .xlsx 文件。",
      },
      {
        title: "点击对话中的 Excel 卡片一键下载",
        path: "对话正文 Excel 下载卡片 → 点击下载",
        detail:
          "卡片会显示完整文件名、包含的工作表名称和总行数，点击即可下载本地，同时受导出行数保护并记录审计日志。",
      },
    ],
    fields: [
      { name: "支持工作表数量", description: "单个工作簿支持组装 1 ~ 10 个 Sheet（EXCEL_MAX_SHEETS）" },
      { name: "Sheet 命名规则", description: "每个工作表名称最长 31 个字符，系统会自动清理非法字符与重复名称" },
      { name: "与单表下载的区别", description: "结果弹窗的「下载 Excel」仅导出单张结果；create_excel 可自定义业务文件名并跨多次查询合并多张 Sheet" },
    ],
    callouts: [
      {
        tone: "tip",
        title: "适合周报/月报底稿交付",
        body: "把 SQL 查询汇总 + Python 异常检测表直接打进同一个多 Sheet 工作簿发给业务部门，比分别下载四五个 CSV 再手工粘贴省事很多。",
      },
    ],
    examples: [
      {
        label: "1. 三合一经营复盘 Excel",
        prompt: "分别统计本月整体交易汇总、各大区销售排行以及异常退单明细，并把这 3 份结果打包成一个名为《本月经营复盘底稿》的多 Sheet Excel 文件供我下载。",
        chatMode: "datasource",
      },
      {
        label: "2. 复用本会话历史结果组装工作簿",
        prompt: "把刚才对话里查到的几张结果表合并导出到一个 Excel 工作簿里，按内容命名每个 Sheet。",
        chatMode: "datasource",
      },
    ],
    faqs: [
      {
        question: "为什么助手提示没有权限生成定制 Excel？",
        answer: "与单表下载一样，create_excel 严格校验角色是否拥有 export.data 权限；若无该权限需要联系管理员开通。",
      },
      {
        question: "工作簿里的每个 Sheet 最多能装多少行？",
        answer: "每个工作表受服务端导出行数上限（EXPORT_MAX_ROWS）与前置查询上限约束，超出部分不会无限撑爆内存。",
      },
    ],
  },
  {
    slug: "advanced-chat-tips",
    categoryId: "advanced",
    icon: "wand",
    title: "进阶对话技巧：推理深度、澄清问卷、执行计划与技能脚本",
    summary: "掌握调节推理深度、交互式澄清问卷、SQL 执行计划诊断、长对话迷你地图及执行技能包审核脚本等高阶用法。",
    audience: "全体对话成员（技能脚本需 skill.script.run）",
    prerequisites: ["已了解基础对话问数操作"],
    entryPath: "对话输入框工具栏 · 对话右侧迷你地图 · 问卷卡片 · /skill",
    keywords: [
      "推理深度",
      "thinking",
      "澄清问卷",
      "执行计划",
      "db_explain",
      "编辑重发",
      "换模型重试",
      "迷你地图",
      "技能脚本",
      "run_skill_script",
    ],
    primaryAction: { label: "打开对话工作台体验", to: "/chat" },
    steps: [
      {
        title: "按任务复杂度调节推理深度与随时切换模型",
        path: "输入框工具栏 → 模型选择器 / 思考深度（Thinking）· 消息底部「换模型重试」",
        detail:
          "简单查数可用低思考档位换取更快首字响应；遇到复杂多表关联、归因拆解或 Python 建模时，可把推理深度调高。某轮答得不理想时，在消息底部点重试或换一个更强模型重跑即可。",
      },
      {
        title: "利用交互式澄清问卷卡快速对齐模糊口径",
        path: "助手发出提问卡片 → 点选单选/多选选项 + 补充备注 → 提交",
        detail:
          "当你的提问存在多种业务解释（例如“活跃用户”按登录还是下单算）时，助手会弹出交互式问卷卡片。直接勾选选项提交，无需手动打大段文字澄清。",
      },
      {
        title: "善用执行计划（db_explain）、编辑重发与长对话导航",
        path: "历史提问气泡「编辑」 · 对话右侧迷你地图 · 提问要求分析 SQL 性能",
        detail:
          "发现某个问法写偏了，直接在原用户消息旁点编辑修改后重发；长对话时利用右侧悬浮迷你地图快速跳转任意问答；如果某条 SQL 跑得很慢，可以让助手调用 db_explain 查看数据库执行计划排查索引。",
      },
      {
        title: "运行管理员审核固化的技能脚本（run_skill_script）",
        path: "输入框输入 / 选择技能 → 结合技能触发 scripts/*.py",
        detail:
          "对于团队高度标准化的复杂计算（如特定行业归因模型、固定格式评分卡），管理员可在技能包内上传并审核 scripts/*.py 脚本。具备 skill.script.run 权限后，触发该技能即可在隔离沙箱稳定执行同一份脚本，结果比临时写代码更一致。",
      },
    ],
    fields: [
      { name: "推理深度（thinkingLevel）", description: "根据当前所选模型支持的档位（如 off/low/medium/high）动态展示，可按会话或草稿调整" },
      { name: "执行计划分析（db_explain）", description: "仅针对只读查询生成数据库 EXPLAIN 计划，帮助识别全表扫描或慢查询瓶颈" },
      { name: "技能脚本（run_skill_script）", description: "需角色具备 skill.script.run 且服务端开启 SKILL_SCRIPTS_ENABLED；仅运行技能包内已登记校验的脚本" },
    ],
    callouts: [
      {
        tone: "tip",
        title: "「代码分析」与「技能脚本」有什么区别？",
        body: "python_analyze 适合临时探索（AI 现场写 pandas/scipy 代码）；run_skill_script 则运行管理员预先写好并审核进技能包的固定算法脚本，适合团队标准化复用。",
      },
    ],
    examples: [
      {
        label: "1. 用执行计划排查慢查询",
        prompt: "先用 db_explain 检查“近 90 天按品类统计复购订单”这条查询的执行计划，看看是否走上了索引、有没有优化空间。",
        chatMode: "datasource",
      },
    ],
    faqs: [
      {
        question: "为什么有的模型旁边看不到思考深度（Thinking）选择器？",
        answer: "不同模型的推理能力标记不同，只有支持调节思考档位的模型才会显示并启用对应思考级别切换。",
      },
      {
        question: "点击历史消息编辑重发会覆盖后面所有对话吗？",
        answer: "不会覆盖销毁之前的记录，系统会以编辑后的新问题发起新的一轮执行，方便对比修正效果。",
      },
    ],
  },
];
