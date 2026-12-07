import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  HelpCircle,
  Lightbulb,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import type { GuideArticle, GuideCategory, GuidePromptExample } from "../../lib/guide";
import { copyToClipboard } from "../../lib/clipboard";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { GUIDE_ICONS } from "./GuideIcons";

export interface GuideArticleViewProps {
  article: GuideArticle;
  category?: GuideCategory;
  prevArticle: GuideArticle | null;
  nextArticle: GuideArticle | null;
}

export function GuideArticleView({
  article,
  category,
  prevArticle,
  nextArticle,
}: GuideArticleViewProps) {
  const navigate = useNavigate();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCopiedKey(null);
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [article.slug]);

  const tocItems = useMemo(() => {
    const items: Array<{ id: string; label: string }> = [{ id: "steps", label: "操作步骤" }];
    if (article.fields && article.fields.length > 0) {
      items.push({ id: "fields", label: "关键配置与规则" });
    }
    if (article.examples && article.examples.length > 0) {
      items.push({ id: "examples", label: "示例提问" });
    }
    if (article.callouts && article.callouts.length > 0) {
      items.push({ id: "tips", label: "注意事项" });
    }
    if (article.faqs.length > 0) {
      items.push({ id: "faq", label: "常见问题" });
    }
    return items;
  }, [article]);

  const Icon = GUIDE_ICONS[article.icon];

  const handleCopyPrompt = async (key: string, prompt: string) => {
    const ok = await copyToClipboard(prompt);
    if (!ok) return;
    setCopiedKey(key);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey(null);
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleTryExample = (example: GuidePromptExample) => {
    navigate("/chat", {
      state: {
        draftPrompt: example.prompt,
        chatMode: example.chatMode ?? "datasource",
      },
    });
  };

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView?.({
      behavior: "smooth",
      block: "start",
    });
  };

  return (
    <div className="mx-auto max-w-5xl px-6 py-6 xl:grid xl:grid-cols-[minmax(0,1fr)_200px] xl:gap-8">
      <article className="min-w-0 space-y-6">
        <nav aria-label="面包屑" className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
          <Link to="/guide" className="hover:text-ink hover:underline">
            帮助中心
          </Link>
          {category ? (
            <>
              <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{category.title}</span>
            </>
          ) : null}
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="font-medium text-inksoft">{article.title}</span>
        </nav>

        <header className="panel space-y-4 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 flex-1 items-start gap-3.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brandsoft text-brandtext">
                <Icon className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-brandsoft px-2 py-0.5 text-[11px] font-medium text-brandtext">
                    适用：{article.audience}
                  </span>
                  <span className="rounded bg-subtle px-2 py-0.5 text-[11px] text-inksoft">
                    入口：{article.entryPath}
                  </span>
                </div>
                <h1 className="text-xl font-semibold tracking-tight text-ink">{article.title}</h1>
                <p className="text-sm leading-6 text-muted">{article.summary}</p>
              </div>
            </div>

            {article.primaryAction || (article.secondaryActions && article.secondaryActions.length > 0) ? (
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {article.secondaryActions?.map((action) => (
                  <Link
                    key={`${article.slug}-${action.to}-${action.label}`}
                    to={action.to}
                    state={action.state}
                    className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-line bg-surface px-3 text-xs font-medium text-inksoft transition-colors hover:border-linestrong hover:bg-subtle"
                  >
                    {action.label}
                  </Link>
                ))}
                {article.primaryAction ? (
                  <Link
                    to={article.primaryAction.to}
                    state={article.primaryAction.state}
                    className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-brand px-3 text-xs font-medium text-brandink shadow-sm transition-colors hover:bg-brandhover"
                  >
                    {article.primaryAction.label}
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>

          {article.prerequisites.length > 0 ? (
            <div className="rounded-lg border border-line bg-subtle/50 px-3.5 py-2.5 text-xs">
              <span className="font-medium text-inksoft">前置条件：</span>
              <span className="text-muted">{article.prerequisites.join("；")}</span>
            </div>
          ) : null}
        </header>

        <section id="steps" className="scroll-mt-6 space-y-3">
          <h2 className="text-base font-semibold text-ink">操作步骤</h2>
          <ol className="space-y-3">
            {article.steps.map((step, index) => (
              <li key={step.title} className="panel flex items-start gap-3.5 p-4">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brandsoft text-xs font-semibold text-brandtext">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-ink">{step.title}</h3>
                    {step.to && step.linkLabel ? (
                      <Link
                        to={step.to}
                        className="inline-flex items-center gap-0.5 text-xs font-medium text-brandtext hover:underline"
                      >
                        {step.linkLabel}
                        <ArrowRight className="h-3 w-3" aria-hidden />
                      </Link>
                    ) : null}
                  </div>
                  {step.path ? (
                    <p className="inline-block rounded bg-subtle px-2 py-0.5 font-mono text-[11px] text-inksoft">
                      {step.path}
                    </p>
                  ) : null}
                  <p className="text-xs leading-6 text-inksoft">{step.detail}</p>
                  {step.highlights && step.highlights.length > 0 ? (
                    <ul className="list-disc space-y-1 pl-4 text-xs leading-5 text-muted">
                      {step.highlights.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        </section>

        {article.fields && article.fields.length > 0 ? (
          <section id="fields" className="scroll-mt-6 space-y-3">
            <h2 className="text-base font-semibold text-ink">关键配置与规则说明</h2>
            <div className="panel overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-line bg-subtle/60 text-muted">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">项目 / 参数</th>
                      <th className="px-4 py-2.5 font-medium">说明</th>
                      <th className="px-4 py-2.5 font-medium">备注</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {article.fields.map((field) => (
                      <tr key={field.name}>
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-ink">
                          {field.name}
                        </td>
                        <td className="px-4 py-3 leading-5 text-inksoft">{field.description}</td>
                        <td className="px-4 py-3 text-muted">{field.note ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        ) : null}

        {article.examples && article.examples.length > 0 ? (
          <section id="examples" className="scroll-mt-6 space-y-3">
            <h2 className="text-base font-semibold text-ink">示例提问</h2>
            <div className="space-y-2.5">
              {article.examples.map((example, idx) => {
                const key = `${article.slug}-${idx}`;
                const isCopied = copiedKey === key;
                return (
                  <div
                    key={key}
                    className="panel flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="text-[11px] font-medium text-brandtext">{example.label}</p>
                      <p className="text-xs leading-5 text-ink">{example.prompt}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleCopyPrompt(key, example.prompt)}
                      >
                        {isCopied ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-success" aria-hidden />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden />
                            复制
                          </>
                        )}
                      </Button>
                      <Button type="button" size="sm" onClick={() => handleTryExample(example)}>
                        带入对话试试
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {article.callouts && article.callouts.length > 0 ? (
          <section id="tips" className="scroll-mt-6 space-y-3">
            <h2 className="text-base font-semibold text-ink">注意事项与最佳实践</h2>
            <div className="space-y-2.5">
              {article.callouts.map((callout) => {
                const isWarning = callout.tone === "warning";
                return (
                  <div
                    key={callout.title}
                    className={cn(
                      "rounded-xl border p-4 text-xs leading-5",
                      isWarning
                        ? "border-warning/30 bg-warningsoft/50 text-ink"
                        : "border-line bg-subtle/60 text-inksoft",
                    )}
                  >
                    <p className="flex items-center gap-1.5 font-semibold text-ink">
                      {isWarning ? (
                        <AlertTriangle className="h-3.5 w-3.5 text-warning" aria-hidden />
                      ) : (
                        <Lightbulb className="h-3.5 w-3.5 text-brandtext" aria-hidden />
                      )}
                      {callout.title}
                    </p>
                    <p className="mt-1 text-inksoft">{callout.body}</p>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {article.faqs.length > 0 ? (
          <section id="faq" className="scroll-mt-6 space-y-3">
            <h2 className="text-base font-semibold text-ink">常见问题</h2>
            <div className="space-y-2.5">
              {article.faqs.map((faq) => (
                <div key={faq.question} className="panel space-y-1.5 p-4">
                  <p className="flex items-start gap-2 text-xs font-semibold text-ink">
                    <HelpCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brandtext" aria-hidden />
                    <span>{faq.question}</span>
                  </p>
                  <p className="pl-5 text-xs leading-5 text-inksoft">{faq.answer}</p>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <footer className="grid gap-3 border-t border-line pt-5 sm:grid-cols-2">
          {prevArticle ? (
            <Link
              to={`/guide/${prevArticle.slug}`}
              className="panel group flex items-center gap-3 p-3.5 transition-colors hover:border-brand/40"
            >
              <ArrowLeft
                className="h-4 w-4 shrink-0 text-muted transition-transform group-hover:-translate-x-0.5 group-hover:text-brandtext"
                aria-hidden
              />
              <div className="min-w-0">
                <p className="text-[11px] text-muted">上一篇</p>
                <p className="truncate text-xs font-medium text-ink group-hover:text-brandtext">
                  {prevArticle.title}
                </p>
              </div>
            </Link>
          ) : (
            <div />
          )}

          {nextArticle ? (
            <Link
              to={`/guide/${nextArticle.slug}`}
              className="panel group flex items-center justify-end gap-3 p-3.5 text-right transition-colors hover:border-brand/40"
            >
              <div className="min-w-0">
                <p className="text-[11px] text-muted">下一篇</p>
                <p className="truncate text-xs font-medium text-ink group-hover:text-brandtext">
                  {nextArticle.title}
                </p>
              </div>
              <ArrowRight
                className="h-4 w-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-brandtext"
                aria-hidden
              />
            </Link>
          ) : null}
        </footer>
      </article>

      <aside className="hidden xl:block">
        <nav aria-label="本页目录" className="panel sticky top-6 space-y-1 p-3">
          <p className="section-label pb-1">本页小节</p>
          {tocItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => scrollToSection(item.id)}
              className="block w-full rounded-md px-2 py-1.5 text-left text-xs text-inksoft transition-colors hover:bg-subtle hover:text-ink"
            >
              {item.label}
            </button>
          ))}
        </nav>
      </aside>
    </div>
  );
}
