import { useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import {
  BarChart3,
  Bot,
  ChevronDown,
  ChevronRight,
  Copy,
  FileSpreadsheet,
  FileText,
  Maximize2,
  RotateCcw,
  Table2,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import {
  groupChatSegments,
  parseChatMarkdown,
  type ChartOption,
  type RunQuestionState,
  type RunResultState,
  type RunSqlState,
  type RunToolState,
} from "@datachat/client-core";
import { useNavigate } from "react-router-dom";
import { artifactImageUrl, type ChatArtifact, type ChatFeedback } from "../lib/api";
import { copyText } from "../lib/platform";
import { cn } from "../lib/utils";
import { useBranding } from "./BrandingProvider";
import type { FullscreenPayload } from "./FullscreenViewer";
import { MobileChart } from "./MobileChart";
import { MobileMermaid } from "./MobileMermaid";
import { Button } from "./ui/button";
import { useToast } from "./ui/toast";

export interface TurnDisplayData {
  runId: string;
  status: "queued" | "running" | "ok" | "error" | "aborted";
  userText: string;
  assistantText: string;
  thinkingText?: string | null;
  tools: RunToolState[];
  sqls: RunSqlState[];
  results: RunResultState[];
  charts?: Array<{ chartArtifactId: string; title: string; spec: Record<string, unknown> }>;
  reports?: Array<{ reportId: string; title: string }>;
  questions?: RunQuestionState[];
  feedback?: ChatFeedback | null;
  suggestions?: string[] | null;
  error?: string | null;
  transportBadge?: "poll" | null;
}

function extractChartOption(spec: unknown): ChartOption | null {
  if (!spec || typeof spec !== "object") return null;
  const record = spec as Record<string, unknown>;
  if (record.option && typeof record.option === "object") {
    return record.option as ChartOption;
  }
  return record;
}

function extractChartTitle(spec: unknown, fallback = "数据图表"): string {
  if (!spec || typeof spec !== "object") return fallback;
  const record = spec as Record<string, unknown>;
  if (typeof record.title === "string" && record.title.trim()) return record.title.trim();
  const option = extractChartOption(spec);
  const titleObj = option?.title as { text?: unknown } | undefined;
  if (typeof titleObj?.text === "string" && titleObj.text.trim()) return titleObj.text.trim();
  return fallback;
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function MarkdownBlock({
  content,
  onOpenFullscreen,
}: {
  content: string;
  onOpenFullscreen: (payload: FullscreenPayload) => void;
}) {
  return (
    <div className="mobile-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { ignoreMissing: true }]]}
        components={{
          table({ children }) {
            return (
              <div className="my-2.5 overflow-x-auto rounded-card border border-line bg-surface shadow-card">
                <table>{children}</table>
              </div>
            );
          },
          pre({ children }) {
            const child = children as {
              props?: { className?: string; children?: ReactNode };
            };
            const className = child?.props?.className ?? "";
            if (className.includes("language-mermaid")) {
              const raw = String(child?.props?.children ?? "").trim();
              return (
                <div className="panel my-2.5 overflow-hidden p-3">
                  <div className="mb-2 flex items-center justify-between text-[11px] text-muted">
                    <span>结构示意图</span>
                    <button
                      type="button"
                      onClick={() => onOpenFullscreen({ kind: "mermaid", source: raw })}
                      className="inline-flex items-center gap-1 rounded-md border border-line bg-subtle px-2 py-0.5 text-inksoft transition hover:text-ink"
                    >
                      <Maximize2 className="h-3 w-3" />
                      <span>放大</span>
                    </button>
                  </div>
                  <MobileMermaid source={raw} />
                </div>
              );
            }
            return <pre>{children}</pre>;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

function ResultPreviewCard({
  artifactId,
  label,
  result,
  onOpenFullscreen,
}: {
  artifactId: string;
  label?: string;
  result?: RunResultState;
  onOpenFullscreen: (payload: FullscreenPayload) => void;
}) {
  const previewCols = result?.columns.slice(0, 4) ?? [];
  const previewRows = result?.rows.slice(0, 3) ?? [];

  return (
    <div className="panel my-2.5 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brandsoft text-brandtext">
            <Table2 className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold text-ink">
              {label || "查询结果表"}
            </div>
            {result ? (
              <div className="text-[11px] tabular-nums text-muted">
                共 {result.rowCount} 行 · {result.columns.length} 列
                {result.truncated ? "（预览截断）" : ""}
              </div>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          onClick={() =>
            onOpenFullscreen({
              kind: "table",
              artifactId,
              title: label || "查询结果",
              sql: result?.sql,
            })
          }
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-subtle px-2.5 py-1.5 text-[11px] font-medium text-ink transition active:bg-line/70"
        >
          <Maximize2 className="h-3 w-3 text-muted" />
          <span>全屏看表</span>
        </button>
      </div>

      {previewCols.length > 0 && previewRows.length > 0 ? (
        <div className="overflow-x-auto border-t border-line bg-surface">
          <table className="min-w-full border-collapse text-[11.5px]">
            <thead className="bg-subtle/70">
              <tr>
                {previewCols.map((col) => (
                  <th
                    key={col.name}
                    className="whitespace-nowrap border-b border-r border-line/70 px-2.5 py-1.5 text-left font-medium text-inksoft last:border-r-0"
                  >
                    {col.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {previewRows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx % 2 === 1 ? "bg-canvas/70" : "bg-surface"}>
                  {previewCols.map((col, cIdx) => (
                    <td
                      key={col.name}
                      className={cn(
                        "max-w-[140px] truncate whitespace-nowrap border-b border-r border-line/50 px-2.5 py-1.5 text-inksoft last:border-r-0",
                        rIdx === previewRows.length - 1 && "border-b-0",
                        col.type === "number" && "text-right font-mono tabular-nums",
                      )}
                    >
                      {formatCell(row[cIdx])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

function ChartPreviewCard({
  title,
  option,
  onOpenFullscreen,
}: {
  title: string;
  option: ChartOption | null;
  onOpenFullscreen: (payload: FullscreenPayload) => void;
}) {
  return (
    <div className="panel my-2.5 overflow-hidden p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-subtle text-inksoft">
            <BarChart3 className="h-3.5 w-3.5" />
          </span>
          <span className="truncate text-[13px] font-semibold text-ink">{title}</span>
        </div>
        {option ? (
          <button
            type="button"
            onClick={() => onOpenFullscreen({ kind: "chart", title, option })}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-subtle px-2 py-1 text-[11px] font-medium text-inksoft active:bg-line/70"
          >
            <Maximize2 className="h-3 w-3" />
            <span>全屏</span>
          </button>
        ) : null}
      </div>
      <MobileChart option={option} ariaLabel={title} className="h-52" />
    </div>
  );
}

function QuestionPromptCard({
  questionState,
  onAnswer,
}: {
  questionState: RunQuestionState;
  onAnswer: (toolCallId: string, optionIndex: number, questionIndex: number) => void;
}) {
  return (
    <div className="panel my-2.5 space-y-2.5 border-brand/25 bg-brandsoft/40 p-3.5">
      {questionState.questions.map((q, qIdx) => (
        <div key={qIdx} className="space-y-2">
          <div className="text-[12.5px] font-semibold text-ink">{q.question}</div>
          <div className="flex flex-wrap gap-1.5">
            {q.options.map((opt, oIdx) => (
              <Button
                key={oIdx}
                size="sm"
                variant="outline"
                className="h-auto py-1.5 text-left text-xs font-medium"
                onClick={() => onAnswer(questionState.toolCallId, oIdx, qIdx)}
              >
                {opt.label}
              </Button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ChatMessageBubble({
  turn,
  artifactsById,
  onOpenFullscreen,
  onFeedback,
  onRetry,
  onSuggestionClick,
  onAnswerQuestion,
  isLatest,
}: {
  turn: TurnDisplayData;
  artifactsById: Map<string, ChatArtifact>;
  onOpenFullscreen: (payload: FullscreenPayload) => void;
  onFeedback?: (runId: string, rating: 1 | -1 | null) => void;
  onRetry?: (runId: string) => void;
  onSuggestionClick?: (text: string) => void;
  onAnswerQuestion?: (toolCallId: string, optionIndex: number, questionIndex: number) => void;
  isLatest?: boolean;
}) {
  const navigate = useNavigate();
  const branding = useBranding();
  const { showToast } = useToast();
  const [traceOpen, setTraceOpen] = useState(false);

  const isRunning = turn.status === "queued" || turn.status === "running";
  const hasTrace =
    Boolean(turn.thinkingText?.trim()) || turn.tools.length > 0 || turn.sqls.length > 0;

  const segments = groupChatSegments(parseChatMarkdown(turn.assistantText || ""));
  const renderedResultIds = new Set<string>();
  const renderedChartIds = new Set<string>();

  const resultById = new Map(turn.results.map((r) => [r.artifactId, r]));
  const liveChartById = new Map((turn.charts ?? []).map((c) => [c.chartArtifactId, c]));

  const resolveChart = (id: string): { title: string; option: ChartOption | null } => {
    const live = liveChartById.get(id);
    if (live) {
      return {
        title: live.title || extractChartTitle(live.spec),
        option: extractChartOption(live.spec),
      };
    }
    const art = artifactsById.get(id);
    if (art) {
      return {
        title: extractChartTitle(art.spec),
        option: extractChartOption(art.spec),
      };
    }
    return { title: "数据图表", option: null };
  };

  const handleCopy = async () => {
    const ok = await copyText(turn.assistantText);
    showToast(ok ? "已复制回答" : "复制失败", ok ? "success" : "error");
  };

  return (
    <div className="space-y-3">
      {/* User message: crisp charcoal-ink bubble matching PC */}
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-ink px-3.5 py-2.5 text-[14px] leading-relaxed text-canvas shadow-sm">
          <div className="whitespace-pre-wrap">{turn.userText}</div>
        </div>
      </div>

      {/* Assistant turn: editorial canvas layout directly on warm paper bg */}
      <div className="space-y-2">
        {/* Subtle assistant header & collapsible trace chip */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
            <span className="flex h-5 w-5 items-center justify-center rounded-md bg-line/80 text-inksoft">
              <Bot className="h-3.5 w-3.5" />
            </span>
            <span>{branding.title}</span>
          </div>

          {hasTrace ? (
            <button
              type="button"
              onClick={() => setTraceOpen((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] font-medium text-inksoft shadow-sm transition active:bg-subtle"
            >
              <span className={cn(isRunning && "trace-shimmer")}>
                {isRunning
                  ? turn.status === "queued"
                    ? "排队中…"
                    : "正在分析…"
                  : `分析过程 · ${turn.sqls.length} 条 SQL`}
              </span>
              {traceOpen ? (
                <ChevronDown className="h-3 w-3 text-muted" />
              ) : (
                <ChevronRight className="h-3 w-3 text-muted" />
              )}
            </button>
          ) : isRunning ? (
            <span className="trace-shimmer text-[11px] font-medium">
              {turn.status === "queued" ? "排队中…" : "思考中…"}
            </span>
          ) : null}

          {turn.transportBadge === "poll" && isRunning ? (
            <span className="rounded-full border border-warning/25 bg-warningsoft px-2 py-0.5 text-[10px] font-medium text-warning">
              轮询模式
            </span>
          ) : null}
        </div>

        {/* Expanded trace details */}
        {traceOpen && hasTrace ? (
          <div className="panel space-y-2.5 p-3 text-[11.5px] text-inksoft">
            {turn.thinkingText?.trim() ? (
              <p className="whitespace-pre-wrap leading-relaxed text-muted">
                {turn.thinkingText.trim()}
              </p>
            ) : null}
            {turn.sqls.map((sql) => (
              <div key={sql.auditId} className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="section-label">SQL</span>
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 text-[10px] font-medium",
                      sql.status === "ok"
                        ? "bg-successsoft text-success"
                        : "bg-dangersoft text-danger",
                    )}
                  >
                    {sql.status}
                  </span>
                </div>
                <pre className="overflow-x-auto rounded-lg border border-line bg-subtle p-2.5 font-mono text-[11px] leading-relaxed text-ink">
                  {sql.sql}
                </pre>
              </div>
            ))}
          </div>
        ) : null}

        {/* Interactive questions */}
        {turn.questions && turn.questions.length > 0 && onAnswerQuestion
          ? turn.questions.map((q) => (
              <QuestionPromptCard
                key={q.toolCallId}
                questionState={q}
                onAnswer={(toolCallId, optionIndex, questionIndex) =>
                  onAnswerQuestion(toolCallId, optionIndex, questionIndex)
                }
              />
            ))
          : null}

        {/* Main prose & inline cards */}
        <div className="space-y-1.5 pl-0.5">
          {segments.map((segment, index) => {
            if (segment.type === "markdown") {
              if (!segment.content.trim()) return null;
              return (
                <MarkdownBlock
                  key={index}
                  content={segment.content}
                  onOpenFullscreen={onOpenFullscreen}
                />
              );
            }
            if (segment.type === "result_group") {
              return (
                <div key={index} className="space-y-2">
                  {segment.items.map((item) => {
                    renderedResultIds.add(item.artifactId);
                    return (
                      <ResultPreviewCard
                        key={item.artifactId}
                        artifactId={item.artifactId}
                        label={item.label}
                        result={resultById.get(item.artifactId)}
                        onOpenFullscreen={onOpenFullscreen}
                      />
                    );
                  })}
                </div>
              );
            }
            if (segment.type === "chart") {
              renderedChartIds.add(segment.artifactId);
              const chart = resolveChart(segment.artifactId);
              return (
                <ChartPreviewCard
                  key={index}
                  title={chart.title}
                  option={chart.option}
                  onOpenFullscreen={onOpenFullscreen}
                />
              );
            }
            if (segment.type === "artifact") {
              const art = artifactsById.get(segment.artifactId);
              if (art?.kind === "chart") {
                renderedChartIds.add(segment.artifactId);
                const chart = resolveChart(segment.artifactId);
                return (
                  <ChartPreviewCard
                    key={index}
                    title={chart.title}
                    option={chart.option}
                    onOpenFullscreen={onOpenFullscreen}
                  />
                );
              }
              renderedResultIds.add(segment.artifactId);
              return (
                <ResultPreviewCard
                  key={segment.artifactId}
                  artifactId={segment.artifactId}
                  result={resultById.get(segment.artifactId)}
                  onOpenFullscreen={onOpenFullscreen}
                />
              );
            }
            if (segment.type === "image") {
              return (
                <figure key={index} className="panel my-2.5 overflow-hidden">
                  <img
                    src={artifactImageUrl(segment.artifactId)}
                    alt={segment.label ?? "分析图表"}
                    className="w-full object-contain"
                  />
                </figure>
              );
            }
            if (segment.type === "excel") {
              return (
                <div
                  key={index}
                  className="my-2 flex items-center gap-2 rounded-lg border border-success/25 bg-successsoft px-3 py-2 text-xs text-success"
                >
                  <FileSpreadsheet className="h-4 w-4 shrink-0" />
                  <span>已生成 Excel 文件（请在桌面端下载导出）</span>
                </div>
              );
            }
            if (segment.type === "report") {
              const matched = turn.reports?.find((r) => r.reportId === segment.reportId);
              return (
                <button
                  key={index}
                  type="button"
                  onClick={() => navigate(`/reports/${segment.reportId}`)}
                  className="panel my-2 flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-ink transition active:bg-subtle"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-brandsoft text-brandtext">
                      <FileText className="h-3.5 w-3.5" />
                    </span>
                    <span className="truncate">{matched?.title ?? "查看分析报告"}</span>
                  </span>
                  <span className="shrink-0 text-brandtext">打开</span>
                </button>
              );
            }
            return null;
          })}

          {turn.results
            .filter((r) => !renderedResultIds.has(r.artifactId))
            .map((r) => (
              <ResultPreviewCard
                key={r.artifactId}
                artifactId={r.artifactId}
                result={r}
                onOpenFullscreen={onOpenFullscreen}
              />
            ))}

          {(turn.charts ?? [])
            .filter((c) => !renderedChartIds.has(c.chartArtifactId))
            .map((c) => (
              <ChartPreviewCard
                key={c.chartArtifactId}
                title={c.title || extractChartTitle(c.spec)}
                option={extractChartOption(c.spec)}
                onOpenFullscreen={onOpenFullscreen}
              />
            ))}

          {turn.error ? (
            <div
              role="alert"
              className="rounded-lg border border-danger/25 bg-dangersoft px-3 py-2 text-xs text-danger"
            >
              {turn.error}
            </div>
          ) : null}

          {isRunning && !turn.assistantText ? (
            <p className="text-xs text-muted">正在生成分析结果…</p>
          ) : null}
        </div>

        {/* Subtle PC-style action bar */}
        {!isRunning && turn.assistantText ? (
          <div className="flex items-center justify-between pt-0.5 text-muted">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                aria-label="复制回答"
                onClick={() => void handleCopy()}
                className="flex h-7 w-7 items-center justify-center rounded-lg transition hover:bg-subtle hover:text-ink active:bg-subtle"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              {onFeedback ? (
                <>
                  <button
                    type="button"
                    aria-label="有帮助"
                    onClick={() =>
                      onFeedback(turn.runId, turn.feedback?.rating === 1 ? null : 1)
                    }
                    className={cn(
                      "flex h-7 w-7 items-center justify-center rounded-lg transition hover:bg-subtle active:bg-subtle",
                      turn.feedback?.rating === 1
                        ? "bg-successsoft text-success"
                        : "hover:text-ink",
                    )}
                  >
                    <ThumbsUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="没帮助"
                    onClick={() =>
                      onFeedback(turn.runId, turn.feedback?.rating === -1 ? null : -1)
                    }
                    className={cn(
                      "flex h-7 w-7 items-center justify-center rounded-lg transition hover:bg-subtle active:bg-subtle",
                      turn.feedback?.rating === -1
                        ? "bg-dangersoft text-danger"
                        : "hover:text-ink",
                    )}
                  >
                    <ThumbsDown className="h-3.5 w-3.5" />
                  </button>
                </>
              ) : null}
            </div>
            {onRetry ? (
              <button
                type="button"
                onClick={() => onRetry(turn.runId)}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-muted transition hover:bg-subtle hover:text-ink active:bg-subtle"
              >
                <RotateCcw className="h-3 w-3" />
                <span>重试</span>
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Refined follow-up suggestion pills */}
        {isLatest &&
        !isRunning &&
        turn.suggestions &&
        turn.suggestions.length > 0 &&
        onSuggestionClick ? (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {turn.suggestions.map((suggestion, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => onSuggestionClick(suggestion)}
                className="rounded-full border border-line bg-surface px-3 py-1.5 text-left text-[12px] font-medium text-inksoft shadow-sm transition active:bg-subtle"
              >
                {suggestion}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
