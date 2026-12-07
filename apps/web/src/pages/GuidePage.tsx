import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ExternalLink,
  Menu,
  Search,
  X,
} from "lucide-react";
import { BrandMark } from "../components/BrandMark";
import { ThemeToggle } from "../components/ThemeToggle";
import { GuideArticleView } from "../components/guide/GuideArticleView";
import { GUIDE_ICONS } from "../components/guide/GuideIcons";
import { GuideSidebar } from "../components/guide/GuideSidebar";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../components/ui/sheet";
import { PageSpinner } from "../components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/ui/tooltip";
import { fetchMe } from "../lib/api";
import { useBranding } from "../lib/branding";
import {
  findVisibleArticle,
  getAdjacentArticles,
  getVisibleArticles,
  getVisibleCategories,
  resolveLegacyGuideHash,
  searchGuideArticles,
} from "../lib/guide";
import { queryKeys } from "../lib/query";

export default function GuidePage() {
  const { slug } = useParams<{ slug?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const branding = useBranding();

  const meQuery = useQuery({ queryKey: queryKeys.me, queryFn: fetchMe });
  const user = meQuery.data?.user;
  const isAdmin = user?.role === "admin";

  const [searchText, setSearchText] = useState("");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mainScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMobileNavOpen(false);
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [slug]);

  useEffect(() => {
    if (!user || slug || !location.hash) return;
    const mappedSlug = resolveLegacyGuideHash(location.hash, isAdmin);
    if (mappedSlug) {
      navigate(`/guide/${mappedSlug}`, { replace: true });
    }
  }, [isAdmin, location.hash, navigate, slug, user]);

  const visibleCategories = useMemo(() => getVisibleCategories(isAdmin), [isAdmin]);
  const visibleArticles = useMemo(() => getVisibleArticles(isAdmin), [isAdmin]);
  const categoryMap = useMemo(
    () => new Map(visibleCategories.map((cat) => [cat.id, cat])),
    [visibleCategories],
  );

  const trimmedSearch = searchText.trim();
  const searchResults = useMemo(
    () => (trimmedSearch ? searchGuideArticles(visibleArticles, trimmedSearch) : []),
    [trimmedSearch, visibleArticles],
  );

  if (meQuery.isPending) {
    return <PageSpinner label="正在加载帮助中心…" />;
  }

  if (meQuery.isError || !user) {
    return (
      <div className="flex h-full items-center justify-center bg-canvas px-4">
        <div className="panel max-w-sm space-y-3 p-6 text-center">
          <p className="text-sm font-medium text-ink">帮助中心加载失败</p>
          <p className="text-xs text-muted">无法验证当前账号登录状态，请重试。</p>
          <Button size="sm" onClick={() => void meQuery.refetch()}>
            重试
          </Button>
        </div>
      </div>
    );
  }

  const activeArticle = slug ? findVisibleArticle(slug, isAdmin) : undefined;
  const activeCategory = activeArticle ? categoryMap.get(activeArticle.categoryId) : undefined;
  const adjacent = activeArticle
    ? getAdjacentArticles(activeArticle.slug, isAdmin)
    : { prev: null, next: null };

  const quickStartCards = [
    {
      slug: "first-query",
      badge: "推荐起点",
      title: "3 分钟上手对话问数",
      desc: "选数据源、看数据目录、用自然语言查数与追问。",
    },
    {
      slug: "excel-csv-analysis",
      badge: "文件分析",
      title: "上传 Excel / CSV 立即分析",
      desc: "多 Sheet 转表、调整表头行号与多表对比。",
    },
    {
      slug: "python-analysis",
      badge: "高阶玩法",
      title: "Python 统计与高级图表",
      desc: "pandas / numpy / scipy 建模、ECharts 与 Mermaid。",
    },
    ...(isAdmin
      ? [
          {
            slug: "admin-onboarding",
            badge: "管理员必读",
            title: "5 步完成平台上线配置",
            desc: "模型、数据源、语义层、部门授权与 RLS 完整闭环。",
          },
        ]
      : []),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface/90 px-4 backdrop-blur">
        <div className="flex min-w-0 items-center gap-2.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="打开帮助目录"
                className="shrink-0 md:hidden"
                onClick={() => setMobileNavOpen(true)}
              >
                <Menu className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">打开帮助目录</TooltipContent>
          </Tooltip>
          <Link
            to="/guide"
            onClick={() => setSearchText("")}
            className="flex min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <BrandMark size={28} />
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold text-ink">
                {branding.title} 帮助中心
              </span>
            </span>
          </Link>
        </div>

        <div className="relative hidden max-w-sm flex-1 sm:block">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="搜索功能、配置项或操作步骤…"
            aria-label="搜索帮助文档"
            className="h-8 pl-8 pr-8 text-xs"
          />
          {searchText ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="清除搜索"
                  onClick={() => setSearchText("")}
                  className="absolute right-0.5 top-1/2 h-7 w-7 -translate-y-1/2"
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">清除搜索</TooltipContent>
            </Tooltip>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <ThemeToggle />
          {isAdmin ? (
            <Link
              to="/open-docs"
              className="hidden h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-surface px-3 text-xs font-medium text-inksoft transition-colors hover:border-linestrong hover:bg-subtle sm:inline-flex"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              开放平台文档
            </Link>
          ) : null}
          <Link
            to="/chat"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-brand px-3 text-xs font-medium text-brandink shadow-sm transition-colors hover:bg-brandhover"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            返回工作台
          </Link>
        </div>
      </header>

      <div className="border-b border-line bg-surface px-4 py-2 sm:hidden">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="搜索帮助文档…"
            aria-label="搜索帮助文档（移动端）"
            className="h-8 pl-8 pr-8 text-xs"
          />
          {searchText ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="清除搜索（移动端）"
                  onClick={() => setSearchText("")}
                  className="absolute right-0.5 top-1/2 h-7 w-7 -translate-y-1/2"
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">清除搜索</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      </div>

      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="w-72 overflow-y-auto p-4">
          <SheetTitle className="sr-only">帮助中心目录</SheetTitle>
          <SheetDescription className="sr-only">按场景浏览操作指南详情页</SheetDescription>
          <div className="pt-4">
            <GuideSidebar
              isAdmin={isAdmin}
              activeSlug={slug}
              onNavigate={() => setMobileNavOpen(false)}
            />
          </div>
        </SheetContent>
      </Sheet>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="hidden w-64 shrink-0 overflow-y-auto border-r border-line bg-surface/60 p-3 md:block">
          <GuideSidebar isAdmin={isAdmin} activeSlug={slug} />
        </aside>

        <main ref={mainScrollRef} className="min-h-0 flex-1 overflow-y-auto">
          {trimmedSearch ? (
            <div className="mx-auto max-w-4xl space-y-4 px-6 py-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h1 className="text-lg font-semibold text-ink">搜索结果</h1>
                  <p className="text-xs text-muted">
                    关键词「{trimmedSearch}」共匹配 {searchResults.length} 篇操作指南
                  </p>
                </div>
                {searchResults.length > 0 ? (
                  <Button variant="outline" size="sm" onClick={() => setSearchText("")}>
                    重置搜索
                  </Button>
                ) : null}
              </div>

              {searchResults.length === 0 ? (
                <div className="panel flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
                  <Search className="h-8 w-8 text-muted/60" aria-hidden />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-ink">没有找到与「{trimmedSearch}」相关的文档</p>
                    <p className="text-xs text-muted">
                      可以尝试搜索“数据源”“表头”“定时任务”“分享”“RLS”或重置搜索查看全部目录。
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => setSearchText("")}>
                    重置搜索
                  </Button>
                </div>
              ) : (
                <div className="grid gap-3">
                  {searchResults.map((article) => {
                    const Icon = GUIDE_ICONS[article.icon];
                    const cat = categoryMap.get(article.categoryId);
                    return (
                      <Link
                        key={article.slug}
                        to={`/guide/${article.slug}`}
                        onClick={() => setSearchText("")}
                        className="panel group flex items-start gap-3.5 p-4 transition-colors hover:border-brand/40"
                      >
                        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brandsoft text-brandtext">
                          <Icon className="h-4 w-4" aria-hidden />
                        </span>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {cat ? (
                              <span className="rounded bg-subtle px-1.5 py-0.5 text-[10px] font-medium text-muted">
                                {cat.title}
                              </span>
                            ) : null}
                            <h2 className="text-sm font-semibold text-ink group-hover:text-brandtext">
                              {article.title}
                            </h2>
                          </div>
                          <p className="text-xs leading-5 text-muted">{article.summary}</p>
                        </div>
                        <ArrowRight
                          className="mt-1 h-4 w-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-brandtext"
                          aria-hidden
                        />
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          ) : slug ? (
            activeArticle ? (
              <GuideArticleView
                article={activeArticle}
                category={activeCategory}
                prevArticle={adjacent.prev}
                nextArticle={adjacent.next}
              />
            ) : (
              <div className="mx-auto max-w-2xl px-6 py-16">
                <div className="panel space-y-3 p-8 text-center">
                  <BookOpen className="mx-auto h-9 w-9 text-muted/60" aria-hidden />
                  <h1 className="text-base font-semibold text-ink">
                    未找到该指南或当前账号无权限查看
                  </h1>
                  <p className="text-xs leading-5 text-muted">
                    请从左侧目录选择需要查阅的操作文档，或返回帮助中心首页按场景浏览。
                  </p>
                  <div>
                    <Link
                      to="/guide"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3.5 text-xs font-medium text-brandink shadow-sm transition-colors hover:bg-brandhover"
                    >
                      返回帮助中心首页
                    </Link>
                  </div>
                </div>
              </div>
            )
          ) : (
            <div className="mx-auto max-w-5xl space-y-8 px-6 py-6">
              <section className="panel space-y-4 p-6">
                <div className="space-y-1.5">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-brandsoft px-2.5 py-0.5 text-[11px] font-medium text-brandtext">
                    <BookOpen className="h-3 w-3" aria-hidden />
                    操作文档中心
                  </span>
                  <h1 className="text-2xl font-semibold tracking-tight text-ink">
                    {branding.title} 使用手册
                  </h1>
                  <p className="max-w-2xl text-sm leading-6 text-muted">
                    按实际业务操作拆分为独立指南页面。每一篇均包含界面入口、分步操作路径、关键参数说明、可直接带入对话的示例与常见问题排查。
                  </p>
                </div>

                <div
                  className={`grid gap-3 pt-1 sm:grid-cols-2 ${
                    isAdmin ? "lg:grid-cols-4" : "lg:grid-cols-3"
                  }`}
                >
                  {quickStartCards.map((card) => (
                    <Link
                      key={card.slug}
                      to={`/guide/${card.slug}`}
                      className="group rounded-xl border border-line bg-canvas/70 p-4 transition-colors hover:border-brand/40 hover:bg-surface"
                    >
                      <span className="rounded bg-brandsoft px-1.5 py-0.5 text-[10px] font-medium text-brandtext">
                        {card.badge}
                      </span>
                      <h2 className="mt-2 flex items-center justify-between gap-2 text-sm font-semibold text-ink group-hover:text-brandtext">
                        <span>{card.title}</span>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted group-hover:text-brandtext" aria-hidden />
                      </h2>
                      <p className="mt-1 text-xs leading-5 text-muted">{card.desc}</p>
                    </Link>
                  ))}
                </div>
              </section>

              {visibleCategories.map((category) => {
                const categoryArticles = visibleArticles.filter(
                  (article) => article.categoryId === category.id,
                );
                if (categoryArticles.length === 0) return null;
                return (
                  <section key={category.id} className="space-y-3">
                    <div>
                      <h2 className="text-base font-semibold text-ink">{category.title}</h2>
                      <p className="mt-0.5 text-xs text-muted">{category.description}</p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {categoryArticles.map((article) => {
                        const Icon = GUIDE_ICONS[article.icon];
                        return (
                          <Link
                            key={article.slug}
                            to={`/guide/${article.slug}`}
                            className="panel group flex flex-col justify-between gap-3 p-4 transition-colors hover:border-brand/40"
                          >
                            <div className="flex items-start gap-3">
                              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brandsoft text-brandtext">
                                <Icon className="h-4 w-4" aria-hidden />
                              </span>
                              <div className="min-w-0 space-y-1">
                                <h3 className="text-sm font-semibold text-ink group-hover:text-brandtext">
                                  {article.title}
                                </h3>
                                <p className="line-clamp-2 text-xs leading-5 text-muted">
                                  {article.summary}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center justify-between border-t border-line/70 pt-2.5 text-[11px] text-muted">
                              <span>
                                {article.steps.length} 个步骤 · {article.faqs.length} 条常见问题
                              </span>
                              <span className="inline-flex items-center gap-1 font-medium text-brandtext">
                                查看详情
                                <ArrowRight className="h-3 w-3" aria-hidden />
                              </span>
                            </div>
                          </Link>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
