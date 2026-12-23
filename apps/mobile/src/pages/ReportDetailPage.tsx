import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { ArrowLeft, BarChart3, Maximize2, Table2 } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { parseReportMarkdown, type ChartOption } from "@datachat/client-core";
import { artifactImageUrl, getArtifact, getReport } from "../lib/api";
import { mobileQueryKeys } from "../lib/query";
import { formatDateTime } from "../lib/utils";
import {
  FullscreenViewer,
  type FullscreenPayload,
} from "../components/FullscreenViewer";
import { MobileChart } from "../components/MobileChart";
import { MobileMermaid } from "../components/MobileMermaid";
import { Spinner } from "../components/ui/spinner";

function EmbeddedArtifact({
  artifactId,
  onOpenFullscreen,
}: {
  artifactId: string;
  onOpenFullscreen: (payload: FullscreenPayload) => void;
}) {
  const query = useQuery({
    queryKey: mobileQueryKeys.artifact(artifactId),
    queryFn: () => getArtifact(artifactId),
    staleTime: 60_000,
  });

  if (query.isPending) {
    return (
      <div className="my-2.5 flex h-24 items-center justify-center rounded-card border border-line bg-subtle/50 text-xs text-muted">
        <Spinner className="mr-2 h-3.5 w-3.5 text-brand" />
        加载数据组件…
      </div>
    );
  }
  if (query.isError || !query.data) return null;

  const art = query.data;
  if (art.kind === "chart") {
    const spec = (art.spec as Record<string, unknown> | null) ?? {};
    const option = (spec.option as ChartOption | undefined) ?? (spec as ChartOption);
    const title =
      typeof spec.title === "string" && spec.title.trim() ? spec.title.trim() : "报告图表";
    return (
      <div className="panel my-3 p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-subtle text-inksoft">
              <BarChart3 className="h-3.5 w-3.5" />
            </span>
            <span className="truncate text-[13px] font-semibold text-ink">{title}</span>
          </div>
          <button
            type="button"
            onClick={() => onOpenFullscreen({ kind: "chart", title, option })}
            className="inline-flex items-center gap-1 rounded-lg border border-line bg-subtle px-2 py-1 text-[11px] font-medium text-inksoft"
          >
            <Maximize2 className="h-3 w-3" />
            <span>全屏</span>
          </button>
        </div>
        <MobileChart option={option} ariaLabel={title} className="h-52" />
      </div>
    );
  }

  if (art.kind === "image") {
    return (
      <figure className="panel my-3 overflow-hidden">
        <img src={artifactImageUrl(art.id)} alt="报告插图" className="w-full object-contain" />
      </figure>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onOpenFullscreen({ kind: "table", artifactId: art.id, title: "报告数据表" })}
      className="panel my-2.5 flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-ink transition active:bg-subtle"
    >
      <span className="flex items-center gap-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-brandsoft text-brandtext">
          <Table2 className="h-3.5 w-3.5" />
        </span>
        <span className="tabular-nums">数据表（{art.rowCount} 行）</span>
      </span>
      <span className="text-brandtext">全屏查看</span>
    </button>
  );
}

export default function ReportDetailPage() {
  const { reportId = "" } = useParams<{ reportId: string }>();
  const navigate = useNavigate();
  const [viewerPayload, setViewerPayload] = useState<FullscreenPayload | null>(null);

  const reportQuery = useQuery({
    queryKey: mobileQueryKeys.report(reportId),
    queryFn: () => getReport(reportId),
    enabled: Boolean(reportId),
  });

  const report = reportQuery.data?.report;
  const segments = report ? parseReportMarkdown(report.markdown) : [];

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col bg-canvas">
      <header className="shrink-0 border-b border-line bg-surface/95 backdrop-blur-md pt-safe">
        <div className="flex h-12 items-center gap-2 px-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="返回"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-inksoft hover:bg-subtle hover:text-ink active:bg-subtle"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[14px] font-semibold tracking-tight text-ink">
              {report?.title ?? "报告详情"}
            </h1>
            {report ? (
              <p className="text-[10.5px] tabular-nums text-muted">
                {formatDateTime(report.updatedAt)}
              </p>
            ) : null}
          </div>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto pb-safe">
        <div className="px-3.5 py-4">
          {reportQuery.isPending ? (
            <div className="flex h-40 items-center justify-center gap-2 text-xs text-muted">
              <Spinner className="h-4 w-4 text-brand" />
              <span>正在加载报告…</span>
            </div>
          ) : reportQuery.isError || !report ? (
            <div
              role="alert"
              className="rounded-xl border border-danger/25 bg-dangersoft p-4 text-center text-xs text-danger"
            >
              报告不存在或无权查看
            </div>
          ) : (
            <article className="panel p-4">
              {segments.map((segment, index) => {
                if (segment.type === "markdown") {
                  if (!segment.content.trim()) return null;
                  return (
                    <div key={index} className="mobile-prose my-2">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        rehypePlugins={[[rehypeHighlight, { ignoreMissing: true }]]}
                        components={{
                          table({ children }) {
                            return (
                              <div className="my-2.5 overflow-x-auto rounded-card border border-line bg-surface">
                                <table>{children}</table>
                              </div>
                            );
                          },
                          pre({ children }) {
                            const child = children as {
                              props?: { className?: string; children?: unknown };
                            };
                            const className = child?.props?.className ?? "";
                            if (className.includes("language-mermaid")) {
                              const raw = String(child?.props?.children ?? "").trim();
                              return (
                                <div className="panel my-2 p-2.5">
                                  <MobileMermaid source={raw} />
                                </div>
                              );
                            }
                            return <pre>{children}</pre>;
                          },
                        }}
                      >
                        {segment.content}
                      </ReactMarkdown>
                    </div>
                  );
                }
                return (
                  <EmbeddedArtifact
                    key={index}
                    artifactId={segment.artifactId}
                    onOpenFullscreen={setViewerPayload}
                  />
                );
              })}
            </article>
          )}
        </div>
      </main>

      <FullscreenViewer payload={viewerPayload} onClose={() => setViewerPayload(null)} />
    </div>
  );
}
