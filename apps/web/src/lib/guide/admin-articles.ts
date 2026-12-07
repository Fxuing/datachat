import type { GuideArticle } from "./types";

export const ADMIN_GUIDE_ARTICLES: GuideArticle[] = [
  {
    slug: "admin-onboarding",
    categoryId: "admin",
    adminOnly: true,
    icon: "rocket",
    title: "5 步完成平台上线配置",
    summary: "新部署或初始化环境时，按顺序完成模型接入、数据源内省、语义层配置与权限隔离的完整闭环。",
    audience: "系统管理员（admin）",
    prerequisites: ["已使用管理员账号登录系统", "准备好 LLM API Key 与至少一个只读数据库账号"],
    entryPath: "左侧边栏「管理设置（/admin/settings）」",
    keywords: ["上线", "初始化", "5步", "模型", "数据源", "语义层", "权限", "RLS", "管理员"],
    primaryAction: { label: "去配置模型服务", to: "/admin/settings?section=providers" },
    secondaryActions: [{ label: "前往数据源管理", to: "/admin/datasources" }],
    steps: [
      {
        title: "第 1 步：配置模型服务与基础运行参数",
        path: "管理设置 → 模型服务 / 通用 / 查询限制 / 分享",
        detail:
          "添加至少一个 LLM 服务商（填写 API Base URL、加密存储的 API Key 与可用模型），在「通用」选定默认模型，并确认查询最大行数、超时和分享最长有效期。",
        to: "/admin/settings?section=providers",
        linkLabel: "打开模型服务设置",
      },
      {
        title: "第 2 步：接入只读数据源并刷新表结构",
        path: "管理设置 → 数据源 → 新建数据源 → 测试连接 → 刷新表结构",
        detail:
          "填入 MySQL / PostgreSQL 连接信息并点击测试连通性；确认只读校验通过后刷新 Schema，让平台抓取全部表、列类型与数据库注释。",
        to: "/admin/datasources",
        linkLabel: "前往数据源管理",
      },
      {
        title: "第 3 步：补齐语义层与就绪度检查",
        path: "数据源行操作 → 语义层 / 就绪度助手",
        detail:
          "为核心业务库录入常用指标口径、表间 JOIN 关系和 Few-Shot SQL 示例，利用就绪度助手与健康度检测补全高频表缺失的说明。",
        to: "/admin/datasources",
        linkLabel: "前往数据源列表",
      },
      {
        title: "第 4 步：维护部门树、角色权限与成员授权",
        path: "权限管理 → 部门 / 角色 / 用户 → 数据源授权",
        detail:
          "先建好公司组织部门树与功能角色（如普通成员、数据分析师），再创建用户分配部门和角色，并在数据源上精确授予可访问的用户或部门。",
        to: "/admin/departments",
        linkLabel: "管理部门与人员",
      },
      {
        title: "第 5 步：按需开启行级数据权限（RLS）并验收",
        path: "数据源行操作 → 数据范围 → 预览用户 SQL → 启用范围限制",
        detail:
          "对需按部门隔离同一张大表的受控数据源，完成全部表的分类与部门字段映射，用真实成员账号在「预览」中检查改写 SQL 后再启用。",
        to: "/admin/datasources",
        linkLabel: "配置数据范围",
      },
    ],
    callouts: [
      {
        tone: "tip",
        title: "用普通成员账号做一次上线前验收",
        body: "管理员账号默认可见后台所有配置；上线前建议用一位实际业务部门成员账号登录，核对可见数据源、顶栏「范围」徽标及一条典型提问。",
      },
    ],
    faqs: [
      {
        question: "配置完模型服务后，为什么用户还是看到「尚未配置模型服务」？",
        answer: "请确认服务商状态为启用且至少勾选/填写了 1 个可用模型 ID，必要时在「设置 → 通用」指定默认模型并刷新页面。",
      },
      {
        question: "接入数据源时提示驱动未安装怎么办？",
        answer: "点击数据源页右上角「驱动插件」，可查看当前支持与已加载的数据库驱动插件状态及安装指引。",
      },
    ],
  },
  {
    slug: "admin-settings",
    categoryId: "admin",
    adminOnly: true,
    icon: "settings",
    title: "模型服务、查询限制与全站分享设置",
    summary: "集中管理 LLM 服务商、全局记忆开关、SQL 查询安全阈值以及全站公开分享有效期与清理。",
    audience: "系统管理员（admin）",
    prerequisites: ["管理员身份"],
    entryPath: "管理后台 → 设置（通用 / 模型服务 / 查询限制 / 分享）",
    keywords: ["设置", "模型服务", "API Key", "默认模型", "查询限制", "最大行数", "超时", "分享设置", "记忆开关"],
    primaryAction: { label: "打开管理设置", to: "/admin/settings?section=general" },
    steps: [
      {
        title: "通用设置：默认模型与全局记忆",
        path: "设置 → 通用（/admin/settings?section=general）",
        detail:
          "指定新建对话时默认使用的模型，并决定全站是否允许注入和提取用户记忆（关闭后仅暂停注入，不会删除既有记忆数据）。",
        to: "/admin/settings?section=general",
        linkLabel: "前往通用设置",
      },
      {
        title: "模型服务：维护多服务商与加密密钥",
        path: "设置 → 模型服务（/admin/settings?section=providers）",
        detail:
          "支持配置多个模型服务商与模型清单（含上下文窗口、视觉能力标记等）。API Key 提交后由服务端加密存储，留空修改时不会覆盖已有密钥。",
        to: "/admin/settings?section=providers",
        linkLabel: "前往模型服务",
      },
      {
        title: "查询限制与全站分享治理",
        path: "设置 → 查询限制 / 分享",
        detail:
          "设置单次查询最大行数、预览行数与 SQL 超时阈值，并在「分享」分区控制分享链接最长有效天数及查看/撤销全站生效中的分享链接。",
        to: "/admin/settings?section=query",
        linkLabel: "前往查询限制",
      },
    ],
    fields: [
      { name: "查询最大行数（queryMaxRows）", description: "单次 SQL 允许返回的最大行上限，范围 1 ~ 100,000", note: "超限会自动截断保护" },
      { name: "预览行数（queryPreviewRows）", description: "消息卡片内嵌展示与抽样的行数，范围 1 ~ 1,000" },
      { name: "查询超时（queryTimeoutMs）", description: "单次查询最长等待毫秒数，范围 1,000 ~ 300,000 ms" },
      { name: "分享最长有效期（shareMaxDays）", description: "成员创建分享链接可选的最大天数，范围 1 ~ 365 天" },
    ],
    callouts: [
      {
        tone: "warning",
        title: "支持按当前分区恢复默认值",
        body: "点击「恢复默认」只会重置当前所在的设置分区（通用 / 查询限制 / 分享），修改前建议核对业务当前依赖的阈值。",
      },
    ],
    faqs: [
      {
        question: "修改 LLM 服务商配置时忘记了原来的 API Key，留空保存会丢吗？",
        answer: "不会。编辑已有服务商时，密钥输入框留空表示保留服务端已加密存储的旧密钥。",
      },
      {
        question: "在哪里查看并批量清理员工创建的所有公开分享？",
        answer: "进入「设置 → 分享」页面底部，可列出全站当前仍生效的分享链接并逐一撤销。",
      },
    ],
  },
  {
    slug: "admin-datasources",
    categoryId: "admin",
    adminOnly: true,
    icon: "database",
    title: "数据源接入、驱动插件与 Schema 内省",
    summary: "安全接入 MySQL / PostgreSQL 数据库，通过只读校验、驱动插件、Schema 刷新和就绪度助手让库表可被精准理解。",
    audience: "系统管理员（admin）",
    prerequisites: ["数据库网络与白名单已对服务端放行", "建议提前准备只读权限数据库账号"],
    entryPath: "管理后台 → 数据源（/admin/datasources）",
    keywords: ["数据源", "MySQL", "PostgreSQL", "只读", "allowWriteAccount", "内省", "Schema", "驱动插件", "就绪度"],
    primaryAction: { label: "打开数据源管理", to: "/admin/datasources" },
    steps: [
      {
        title: "创建数据源并校验只读属性",
        path: "数据源页 → 新建数据源 → 测试连接",
        detail:
          "填写主机、端口、库名、SSL 模式及账号密码（密码仅提交到服务端加密保存，从不回显）。系统会探测数据库账号是否具备写权限并标记「只读已验证」。",
      },
      {
        title: "刷新表结构（Schema 内省）与查看表抽屉",
        path: "数据源行操作 → 刷新表结构 / 查看表结构",
        detail:
          "点击刷新表结构后，服务端读取各表的字段名、数据类型、主外键与注释并缓存到元数据表，模型查数时将按需加载这些结构。",
      },
      {
        title: "使用「就绪度助手」与「驱动插件」",
        path: "数据源行操作 → 就绪度助手 · 顶部「驱动插件」",
        detail:
          "就绪度助手可辅助梳理数据源缺注释的表和常见问法；如需扩展其他兼容方言驱动，可在驱动插件抽屉查看已安装和可用的外部插件。",
      },
    ],
    fields: [
      { name: "只读已验证（readOnlyVerified）", description: "探测到当前数据库账号确实只有只读权限时的安全状态" },
      { name: "允许可写账号（allowWriteAccount）", description: "当数据库账号存在写权限时必须显式开启此项才允许使用", note: "开启后服务端仍强制只执行只读 SQL" },
      { name: "驱动插件", description: "内置 MySQL / PostgreSQL 驱动外，支持加载外部数据源驱动插件并加密保存插件密钥" },
    ],
    callouts: [
      {
        tone: "warning",
        title: "强烈建议在数据库侧本身授予只读账号",
        body: "虽然 DataChat 拥有严格的 SQL Guard 只读拦截，但数据库账号最小权限（仅 SELECT）依然是生产环境纵深防御的第一道防线。",
      },
    ],
    faqs: [
      {
        question: "数据库新增了字段或新表，为什么对话里还查不到？",
        answer: "平台缓存了表结构以提高响应速度。库表发生 DDL 变更后，请回到「数据源」页点击该数据源的「刷新表结构」。",
      },
      {
        question: "为什么删除数据源时提示「该数据源已有会话，暂不能删除」？",
        answer: "为了防止已有历史对话、报告或定时任务失效，绑定过会话的数据源无法直接删除。",
      },
    ],
  },
  {
    slug: "admin-semantic",
    categoryId: "admin",
    adminOnly: true,
    icon: "layers",
    title: "语义层：指标、关联、SQL 示例与反馈评测",
    summary: "用标准指标、表关联关系、Few-Shot SQL 示例与自动化评测，把模型写 SQL 的准确率持续打磨到生产可用。",
    audience: "系统管理员（admin）",
    prerequisites: ["已接入数据源并完成至少一次 Schema 刷新"],
    entryPath: "管理后台 → 数据源 → 行操作「语义层」",
    keywords: ["语义层", "指标", "同义词", "关联", "SQL 示例", "Few-Shot", "反馈", "健康度", "评测", "基准"],
    primaryAction: { label: "去数据源进入语义层", to: "/admin/datasources" },
    steps: [
      {
        title: "定义业务指标与多表关联（Metrics & Relations）",
        path: "语义层页 → 指标 Tab / 表关联 Tab",
        detail:
          "在「指标」Tab 维护标准名称、同义词（如 GMV / 成交总额）、单位及计算公式；在「表关联」Tab 显式声明跨表 JOIN 键与关联类型，消除模型猜错连接条件的概率。",
      },
      {
        title: "录入精选 SQL 示例并测试召回预览",
        path: "语义层页 → SQL 示例 Tab / 召回预览",
        detail:
          "将高频且口径复杂的正确 SQL 录入为 Few-Shot 示例。勾选推荐示例还会同步呈现在成员新建对话卡片的「精选问法」与数据目录抽屉中。",
      },
      {
        title: "消费用户反馈与开展健康度评测",
        path: "语义层页 → 用户反馈 Tab / 健康度与评测 Tab",
        detail:
          "在「用户反馈」查看业务人员点赞或纠错的记录，一键采纳沉淀为 Verified SQL 示例；在「健康度与评测」生成基准测试集并运行评测，对比优化前后准确率变化。",
      },
    ],
    fields: [
      { name: "指标（metrics）", description: "包含指标名称、同义词列表、计算表达式、单位与适用表说明" },
      { name: "表关联（relations）", description: "定义左表/右表字段映射与 JOIN 类型，避免多表笛卡尔积或误关联" },
      { name: "SQL 示例来源", description: "分为「人工录入」「点赞沉淀」「纠错沉淀」三类" },
      { name: "召回预览", description: "输入一段自然语言问题，实时预览实际会注入给模型的语义上下文块" },
    ],
    callouts: [
      {
        tone: "tip",
        title: "从「用户反馈」闭环是最省力的优化方式",
        body: "与其凭空猜测用户会问什么，不如每周定期处理一次对话中的负向纠错反馈，直接修正 SQL 并转为 Few-Shot 示例，同类问题下次即可一次答对。",
      },
    ],
    faqs: [
      {
        question: "配置了很多指标和示例，会影响每轮对话的上下文长度吗？",
        answer: "语义层采用按问题关键词与表相关性动态召回（可通过页面「召回预览」验证），不会把整个库全部冗余信息一股脑塞进 prompt。",
      },
      {
        question: "从零开始没有评测题怎么办？",
        answer: "在「健康度与评测」Tab 可一键生成零 SQL 基准检查题，先验证基础结构理解与改写效果，再逐步扩充真实业务题。",
      },
    ],
  },
  {
    slug: "admin-rbac",
    categoryId: "admin",
    adminOnly: true,
    icon: "users",
    title: "组织部门、角色权限与数据源授权",
    summary: "建立部门组织树，通过 RBAC 角色控制功能菜单与按钮能力，并精确分配每位成员可访问的数据源。",
    audience: "系统管理员（admin）",
    prerequisites: ["管理员身份"],
    entryPath: "管理后台 → 权限管理（角色 / 用户 / 部门）· 数据源 → 授权",
    keywords: ["RBAC", "角色", "用户", "部门", "组织树", "授权", "权限", "chat.use", "export.data"],
    primaryAction: { label: "管理角色权限", to: "/admin/roles" },
    secondaryActions: [
      { label: "管理用户账号", to: "/admin/users" },
      { label: "管理部门架构", to: "/admin/departments" },
    ],
    steps: [
      {
        title: "维护组织部门树",
        path: "权限管理 → 部门（/admin/departments）",
        detail:
          "按企业组织架构创建多级部门节点，可填写部门编码及外部组织映射字段，后续用户归属和行级数据范围均以此树为准。",
        to: "/admin/departments",
        linkLabel: "前往部门管理",
      },
      {
        title: "配置角色功能权限",
        path: "权限管理 → 角色（/admin/roles）",
        detail:
          "精细勾选角色允许的功能权限（发起对话、数据导出、生成报告、创建分享、使用技能、使用 MCP 工具等），支持针对不同岗位建多个角色。",
        to: "/admin/roles",
        linkLabel: "前往角色管理",
      },
      {
        title: "创建用户与数据源授权",
        path: "权限管理 → 用户（/admin/users） · 数据源 → 授权弹窗",
        detail:
          "在用户页创建成员、绑定角色与所属部门；随后前往「数据源」页，为每个数据源勾选允许查询的用户或部门。",
        to: "/admin/users",
        linkLabel: "前往用户管理",
      },
    ],
    fields: [
      { name: "chat.use", description: "允许发起问数对话、文件分析与使用个人记忆" },
      { name: "analysis.code.run", description: "允许在对话中调用 python_analyze 执行隔离 Python（pandas/numpy/scipy/scikit-learn/matplotlib）分析", note: "还需服务端启用 CODE_ANALYSIS_ENABLED" },
      { name: "export.data", description: "允许下载完整查询结果 CSV / Excel 及使用 create_excel 生成多 Sheet 工作簿（写入审计）" },
      { name: "report.create", description: "允许创建、编辑分析报告以及配置定时任务" },
      { name: "share.create", description: "允许为对话、报告和看板生成公开只读分享链接" },
      { name: "skill.use / skill.script.run", description: "允许通过 / 调用平台技能，以及执行技能包内已审核的 scripts/*.py 脚本", note: "脚本执行还需服务端启用 SKILL_SCRIPTS_ENABLED" },
      { name: "mcp.use", description: "允许在对话中调用已授权的外部 MCP 工具服务器" },
    ],
    callouts: [
      {
        tone: "warning",
        title: "功能权限与数据源授权相互独立",
        body: "给成员开通了 chat.use 角色权限，但未在目标数据源「授权」里勾选他或其部门时，他仍然看不到该数据源。",
      },
    ],
    faqs: [
      {
        question: "修改了用户的角色权限后，他已打开的浏览器页面什么时候生效？",
        answer: "服务端 API 每次请求都会实时重读最新数据库权限，部分前端菜单与会话装配的工具集在刷新页面或新建会话后同步更新。",
      },
      {
        question: "一个成员可以同时属于多个部门吗？",
        answer: "支持。在用户配置中可关联多个部门节点，在行级权限过滤时会合并覆盖这些部门及其下级子部门范围。",
      },
    ],
  },
  {
    slug: "admin-rls",
    categoryId: "admin",
    adminOnly: true,
    icon: "lock",
    title: "行级数据权限（RLS）策略与 SQL 预览",
    summary: "为受控数据源逐表设定部门/人员隔离策略，利用实时改写预览与拒绝日志确保「默认拒绝、绝不越权」。",
    audience: "系统管理员（admin）",
    prerequisites: ["已在「部门」页建立部门架构并为用户分配好部门", "数据源已刷新表结构"],
    entryPath: "管理后台 → 数据源 → 行操作「数据范围（/admin/datasources/:id/scope）」",
    keywords: ["行级权限", "RLS", "数据范围", "scope", "表策略", "部门映射", "SQL 预览", "默认拒绝"],
    primaryAction: { label: "前往数据源配置范围", to: "/admin/datasources" },
    steps: [
      {
        title: "为数据源内的每张表设定访问模式与规则",
        path: "数据源数据范围页 → 表策略列表",
        detail:
          "将每张表明确标记为「按条件过滤（scoped）」「所有人可见（public）」或「拒绝访问（denied）」。对于「按条件过滤」的表，添加字段条件规则（例如 dept_id 属于 当前用户部门 ID）。",
      },
      {
        title: "配置部门映射（当业务库部门字段不是本系统 ID 时）",
        path: "数据范围页 → 部门映射导入/管理",
        detail:
          "如果业务表里存的是 ERP/HR 外部组织编码或业务部门编号，可通过映射导入将外部编码与本系统部门节点一一绑定。",
      },
      {
        title: "用「SQL 改写预览」验证无误后再启用",
        path: "数据范围页 → 选择测试用户与输入样本 SQL → 预览 → 启用范围限制",
        detail:
          "选定任意业务成员查看系统实际改写后的 SQL（确认 WHERE 子树过滤条件符合预期），且必须确保没有遗漏未分类表或缺失映射后再开启。",
      },
    ],
    fields: [
      { name: "按条件过滤（scoped）", description: "支持 eq/in/not_in/gt/gte/lt/lte 操作符，值可取自本系统部门 ID/编码、外部组织 ID/编码、当前用户 ID/用户名/角色或固定值，并支持「空值可见」" },
      { name: "所有人可见（public）", description: "用于日期维表、省市区字典等公共基础维度表，不做行级过滤" },
      { name: "拒绝访问（denied）", description: "明确禁止模型与成员探查和查询的敏感表" },
      { name: "拒绝日志与诊断", description: "展示触发 Fail-Closed 拦截的近期记录，辅助快速定位缺映射或未分类表" },
    ],
    callouts: [
      {
        tone: "warning",
        title: "严格默认拒绝（Fail-Closed）原则",
        body: "受控数据源中只要出现「未分类表」「用户未分配部门」「部门缺少必需映射」或策略过期，一律直接拒绝访问，绝不会退化成全表可见。",
      },
    ],
    faqs: [
      {
        question: "开启数据范围限制按钮报错提示覆盖率不足怎么办？",
        answer: "请检查表策略列表中是否还有新刷新出来但未分类的表，或者标记为 scoped 的表尚未配置至少一条有效规则。",
      },
      {
        question: "业务库同时有总部公共字典表和各分公司订单表，怎么配最合理？",
        answer: "字典/维表设为「所有人可见（public）」，订单/财务/人员明细表设为「按条件过滤（scoped）」，纯系统或密钥配置表设为「拒绝访问（denied）」。",
      },
    ],
  },
  {
    slug: "admin-extensions",
    categoryId: "admin",
    adminOnly: true,
    icon: "plug",
    title: "技能包导入、MCP 服务器与开放平台",
    summary: "用多文件技能包沉淀复杂分析 SOP，接入外部 MCP 工具，并通过开放平台 API 与 Webhook 对接外部业务系统。",
    audience: "系统管理员（admin）",
    prerequisites: ["管理员身份"],
    entryPath: "管理后台 → 技能管理 / MCP 服务器 / 开放平台 · 开放平台文档（/open-docs）",
    keywords: ["技能", "skill", "多文件技能包", "MCP", "开放平台", "API Key", "Webhook", "OpenAPI", "/open-docs"],
    primaryAction: { label: "管理平台技能", to: "/admin/skills" },
    secondaryActions: [
      { label: "MCP 服务器", to: "/admin/mcp" },
      { label: "开放平台管理", to: "/admin/open-platform" },
      { label: "开发者接入文档", to: "/open-docs" },
    ],
    steps: [
      {
        title: "在「技能管理」创建或导入多文件技能包",
        path: "管理后台 → 技能管理（/admin/skills）",
        detail:
          "支持在线编写技能说明、绑定适用数据源（或设为全局技能），以及导入包含参考资料或 scripts/*.py 分析脚本的多文件技能包；系统会校验脚本路径与 SHA-256，成员具备 skill.use 与 skill.script.run 权限后可在沙箱中安全调用。",
        to: "/admin/skills",
        linkLabel: "打开技能管理",
      },
      {
        title: "配置隔离 Python 分析沙箱环境变量",
        path: "服务端部署配置（CODE_ANALYSIS_ENABLED / SKILL_SCRIPTS_ENABLED / SANDBOX_URL）",
        detail:
          "Python 代码分析（python_analyze）与技能脚本执行（run_skill_script）默认采用 fail-closed 关闭策略；启用时需配置无外网、无数据库直连的隔离沙箱地址（SANDBOX_URL / SANDBOX_TOKEN）以及对应功能开关，并确保角色已勾选 analysis.code.run / skill.script.run。",
      },
      {
        title: "在「MCP 服务器」接入外部能力",
        path: "管理后台 → MCP 服务器（/admin/mcp）",
        detail:
          "登记 stdio 或 HTTP 类型的 MCP 服务器，配置环境变量（加密存储）、测试拉取工具清单并限制可使用的数据源与角色范围。",
        to: "/admin/mcp",
        linkLabel: "打开 MCP 管理",
      },
      {
        title: "通过「开放平台」向第三方系统开放问数能力",
        path: "管理后台 → 开放平台（/admin/open-platform） · /open-docs",
        detail:
          "创建外部应用、绑定服务账号与数据源白名单、签发一次性明文展示的 API Key（dc_open_...）、配置限流 RPM、透传终端口径及 Webhook HMAC 回调；接口协议与在线调试请查看开放平台文档。",
        to: "/open-docs",
        linkLabel: "查看开放平台接入文档",
      },
    ],
    callouts: [
      {
        tone: "tip",
        title: "技能修改请在「技能管理」后台完成",
        body: "系统内嵌初始技能仅在首次启动且数据库不存在同名技能时自动初始化，后续修改已有技能内容请直接在「技能管理」页面编辑或更新导入。",
      },
    ],
    faqs: [
      {
        question: "多文件技能包里的参考文档会每次对话都塞给模型吗？",
        answer: "不会。技能采用渐进式加载，只有当前会话拥有 skill.use 权限且模型判断需要或用户通过 / 显式调用时，才会读取对应技能说明与文件。",
      },
      {
        question: "开放平台 API Key 忘记复制了还能重新查看吗？",
        answer: "出于安全原因，API Key 仅在签发时展示一次明文，服务端只存哈希值。遗失后请在「开放平台」吊销旧 Key 并重新签发。",
      },
    ],
  },
  {
    slug: "admin-audit-ops",
    categoryId: "admin",
    adminOnly: true,
    icon: "activity",
    title: "审计日志追踪与系统运维监控",
    summary: "按用户、时间与动作追溯每一次 SQL 查询和导出记录，并在运维中心查看运行健康度与数据保留策略。",
    audience: "系统管理员（admin）",
    prerequisites: ["管理员身份"],
    entryPath: "管理后台 → 审计日志（/admin/audit） · 运维（/admin/ops）",
    keywords: ["审计", "审计日志", "SQL 追溯", "导出记录", "运维", "监控", "保留策略", "audit", "ops"],
    primaryAction: { label: "打开审计日志", to: "/admin/audit" },
    secondaryActions: [{ label: "前往系统运维", to: "/admin/ops" }],
    steps: [
      {
        title: "在「审计日志」精准检索异常查询与导出",
        path: "管理后台 → 审计日志（/admin/audit）",
        detail:
          "支持通过可搜索的用户下拉框、日期区间及关键字筛选审计记录；点击任意记录可在右侧详情抽屉查看完整执行 SQL、数据源、耗时、状态和错误信息。",
        to: "/admin/audit",
        linkLabel: "前往审计日志",
      },
      {
        title: "在「运维」页面监控服务健康与历史保留",
        path: "管理后台 → 运维（/admin/ops）",
        detail:
          "查看运行期关键指标、队列与定时任务执行概况，并按合规需求检查或配置运行产物、事件日志的保留清理周期。",
        to: "/admin/ops",
        linkLabel: "前往系统运维",
      },
    ],
    callouts: [
      {
        tone: "tip",
        title: "排查用户报“查不到数或报错”的快捷路径",
        body: "先在审计日志按该用户过滤出最近一条记录，核对实际执行 SQL、命中数据源与错误码；若涉及权限拒绝，再结合该数据源「数据范围」里的拒绝日志定位。",
      },
    ],
    faqs: [
      {
        question: "审计日志里能看到用户导出了哪些结果吗？",
        answer: "可以。每次 CSV / Excel 下载及 SQL 执行都会记录到审计表，不会漏记绕过。",
      },
      {
        question: "审计日志会保存查询返回的全部业务明文行数据吗？",
        answer: "不会。审计元数据与 SQLite 仅记录查询语句、行数、耗时与状态等元数据，避免将海量明细行重复落入元数据存储。",
      },
    ],
  },
];
