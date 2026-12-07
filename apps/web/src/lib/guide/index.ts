import { ADMIN_GUIDE_ARTICLES } from "./admin-articles";
import { ADVANCED_GUIDE_ARTICLES } from "./advanced-articles";
import type { GuideArticle, GuideCategory } from "./types";
import { USER_GUIDE_ARTICLES } from "./user-articles";

export type {
  GuideActionLink,
  GuideArticle,
  GuideCallout,
  GuideCategory,
  GuideCategoryId,
  GuideFaqItem,
  GuideFieldSpec,
  GuideIconKey,
  GuidePromptExample,
  GuideStep,
} from "./types";

export const GUIDE_CATEGORIES: GuideCategory[] = [
  {
    id: "getting-started",
    title: "入门与对话问数",
    description: "了解平台全景、首次自然语言查数、核对 SQL 与图表下钻。",
  },
  {
    id: "files",
    title: "文件与附件分析",
    description: "上传 Excel / CSV 表格清洗统计、复用数据集，以及文档截图附件问答。",
  },
  {
    id: "advanced",
    title: "高级分析与可视化",
    description: "运用 Python 科学计算、ECharts 交互图表、Mermaid 结构图、多 Sheet Excel 与高阶对话技巧。",
  },
  {
    id: "workflows",
    title: "看板、报告与自动化",
    description: "把结论沉淀为数据看板、报告、公开分享、定时巡检与长期记忆。",
  },
  {
    id: "admin",
    title: "平台管理与治理",
    description: "面向管理员的模型接入、数据源配置、语义层优化、RBAC/RLS 隔离与开放平台。",
    adminOnly: true,
  },
];

const ADVANCED_CATEGORY_SPLIT = 6;

export const ALL_GUIDE_ARTICLES: GuideArticle[] = [
  ...USER_GUIDE_ARTICLES.slice(0, ADVANCED_CATEGORY_SPLIT),
  ...ADVANCED_GUIDE_ARTICLES,
  ...USER_GUIDE_ARTICLES.slice(ADVANCED_CATEGORY_SPLIT),
  ...ADMIN_GUIDE_ARTICLES,
];

const LEGACY_HASH_TO_SLUG: Record<string, string> = {
  quickstart: "first-query",
  files: "excel-csv-analysis",
  dashboards: "dashboards",
  reports: "reports-export",
  scheduled: "scheduled-tasks",
  memory: "memory-skills",
  "admin-onboarding": "admin-onboarding",
  "admin-semantic": "admin-semantic",
  "admin-scope": "admin-rls",
  "admin-extensions": "admin-extensions",
};

export function getVisibleCategories(isAdmin: boolean): GuideCategory[] {
  return GUIDE_CATEGORIES.filter((cat) => isAdmin || !cat.adminOnly);
}

export function getVisibleArticles(isAdmin: boolean): GuideArticle[] {
  return ALL_GUIDE_ARTICLES.filter((article) => isAdmin || !article.adminOnly);
}

export function findVisibleArticle(slug: string, isAdmin: boolean): GuideArticle | undefined {
  return getVisibleArticles(isAdmin).find((article) => article.slug === slug);
}

export function getAdjacentArticles(
  slug: string,
  isAdmin: boolean,
): { prev: GuideArticle | null; next: GuideArticle | null } {
  const articles = getVisibleArticles(isAdmin);
  const index = articles.findIndex((item) => item.slug === slug);
  if (index === -1) return { prev: null, next: null };
  return {
    prev: index > 0 ? articles[index - 1]! : null,
    next: index < articles.length - 1 ? articles[index + 1]! : null,
  };
}

export function searchGuideArticles(articles: GuideArticle[], keyword: string): GuideArticle[] {
  const normalized = keyword.trim().toLowerCase();
  if (!normalized) return [];

  return articles.filter((article) => {
    const haystack = [
      article.title,
      article.summary,
      article.entryPath,
      article.audience,
      ...article.keywords,
      ...article.prerequisites,
      ...article.steps.flatMap((step) => [
        step.title,
        step.path ?? "",
        step.detail,
        ...(step.highlights ?? []),
      ]),
      ...(article.fields ?? []).flatMap((field) => [field.name, field.description, field.note ?? ""]),
      ...(article.callouts ?? []).flatMap((callout) => [callout.title, callout.body]),
      ...(article.examples ?? []).flatMap((ex) => [ex.label, ex.prompt]),
      ...article.faqs.flatMap((faq) => [faq.question, faq.answer]),
    ]
      .join(" ")
      .toLowerCase();

    return haystack.includes(normalized);
  });
}

export function resolveLegacyGuideHash(hash: string, isAdmin: boolean): string | null {
  const cleanId = hash.replace(/^#/, "").trim();
  if (!cleanId) return null;
  const mappedSlug = LEGACY_HASH_TO_SLUG[cleanId];
  if (!mappedSlug) return null;
  return findVisibleArticle(mappedSlug, isAdmin)?.slug ?? null;
}
