import { Link } from "react-router-dom";
import { Bot, Pencil, Send, ShieldCheck, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import {
  getArtifact,
  type ChatArtifact,
  type ChatMessage,
  type ChatModelInfo,
  type ChatReport,
  type ChatResult,
  type RunAttachment,
} from "../../lib/api";
import { formatAttachmentStats } from "../../lib/attachment-format";
import { AttachmentTypeIcon } from "./attachment-ui";
import {
  groupChatSegments,
  parseChatMarkdown,
  reportArtifactIdsFromTools,
  reportsFromMessage,
  type ReportPlaceholderSegment,
} from "../../lib/report-markdown";
import { pairQueries } from "../../lib/pair-queries";
import { useBranding } from "../../lib/branding";
import {
  ChartCard,
  chartOptionFromSpec,
  chartTitleFromSpec,
  type ChartDrillDownPoint,
} from "./ChartCard";
import { HistoricalExcel } from "./ExcelCard";
import { ImageCard, imageTitleFromSpec } from "./ImageCard";
import { ReportCard } from "./ReportCard";
import { ResultCard } from "./ResultCard";
import { ResultLinkGroup } from "./ResultLink";
import { TurnTrace } from "./TurnTrace";
import { TurnFooter } from "./TurnFooter";
import { RetryActions } from "./RetryActions";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock";
import { MermaidDiagram } from "../markdown/MermaidDiagram";
import { mermaidSourceOf } from "../markdown/mermaid-source";

export function MarkdownText({ content }: { content: string }) {
  return (
    <div className="markdown text-sm">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { ignoreMissing: true }]]}
        components={{
          code({ className, children, node: _node, ...props }) {
            const text = String(children).trim();
            if (!className && /^\/reports\/[0-9a-fA-F-]{36}$/.test(text)) {
              return (
                <Link
                  to={text}
                  className="rounded bg-brandsoft px-1 py-0.5 font-mono text-[0.85em] text-brandtext hover:underline"
                >
                  {text}
                </Link>
              );
            }
            return (
              <code className={className} {...props}>
                {children}
              </code>
            );
          },
          pre({ children }) {
            const chart = mermaidSourceOf(children);
            if (chart) return <MermaidDiagram source={chart} />;
            return <MarkdownCodeBlock>{children}</MarkdownCodeBlock>;
          },
          a({ href, children, node: _node, ...props }) {
            if (href?.startsWith("/") && !href.startsWith("//")) {
              return (
                <Link to={href} {...props}>
                  {children}
                </Link>
              );
            }
            return (
              <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
                {children}
              </a>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export function UserBubble({
  content,
  skill,
  attachments,
  onPreviewAttachment,
  pending = false,
  onEditResend,
  editDisabled = false,
}: {
  content: string;
  skill?: string | null;
  attachments?: RunAttachment[];
  onPreviewAttachment?: (attachmentId: string) => void;
  pending?: boolean;
  onEditResend?: (nextContent: string, skill?: string | null) => void;
  editDisabled?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(content);

  useEffect(() => {
    setDraft(content);
    setEditing(false);
  }, [content]);

  const submitEdit = () => {
    const trimmed = draft.trim();
    if (!trimmed || !onEditResend) return;
    setEditing(false);
    onEditResend(trimmed, skill);
  };

  if (editing) {
    return (
      <div className="flex justify-end">
        <div className="w-full max-w-[85%] rounded-2xl border border-line bg-surface p-3 shadow-sm">
          {skill ? (
            <span className="mb-1.5 flex w-fit items-center gap-1 rounded bg-brandsoft px-1.5 py-0.5 text-[10px] font-medium text-brandtext">
              <Sparkles className="h-2.5 w-2.5" />
              技能 · {skill}
            </span>
          ) : null}
          <Textarea
            aria-label="编辑提问内容"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setDraft(content);
                setEditing(false);
              } else if (
                (event.metaKey || event.ctrlKey) &&
                event.key === "Enter" &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                submitEdit();
              }
            }}
            rows={Math.min(Math.max(draft.split("\n").length, 2), 8)}
            autoFocus
            className="resize-y rounded-md bg-canvas px-2.5 py-2 shadow-none focus-visible:ring-ring/50"
          />
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setDraft(content);
                setEditing(false);
              }}
            >
              <X className="h-3.5 w-3.5" />
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!draft.trim() || editDisabled}
              onClick={submitEdit}
            >
              <Send className="h-3.5 w-3.5" />
              重新发送
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="group/bubble flex items-start justify-end gap-1.5">
      {onEditResend && !pending ? (
        <div className="mt-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/bubble:opacity-100 group-hover/turn:opacity-100">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-muted hover:text-ink"
                aria-label="编辑并重新提问"
                disabled={editDisabled}
                onClick={() => {
                  setDraft(content);
                  setEditing(true);
                }}
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">编辑并重新提问</TooltipContent>
          </Tooltip>
        </div>
      ) : null}
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-ink px-4 py-2.5 text-sm text-canvas shadow-sm">
        {skill ? (
          <span className="mb-1 flex w-fit items-center gap-1 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-white/75">
            <Sparkles className="h-2.5 w-2.5" />
            技能 · {skill}
          </span>
        ) : null}
        {attachments && attachments.length > 0 ? (
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            {attachments.map((att) => (
              <button
                key={att.id}
                type="button"
                onClick={() => onPreviewAttachment?.(att.id)}
                disabled={!onPreviewAttachment}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-white/10 px-2 py-1 text-left text-[11px] text-white/90 transition-colors hover:bg-white/20 disabled:cursor-default disabled:hover:bg-white/10"
              >
                <AttachmentTypeIcon fileType={att.fileType} className="h-3.5 w-3.5 shrink-0" />
                <span className="max-w-[12rem] truncate font-medium">{att.fileName}</span>
                <span className="shrink-0 text-[10px] text-white/70">
                  {formatAttachmentStats(att)}
                </span>
              </button>
            ))}
          </div>
        ) : null}
        <div className="whitespace-pre-wrap">{content}</div>
        {pending ? <span className="ml-2 text-[10px] text-muted">发送中…</span> : null}
      </div>
    </div>
  );
}

/**
 * Historical charts come from the conversation detail's artifacts. When the
 * detail omitted the spec (legacy row or malformed JSON), fetch the artifact.
 */
function HistoricalChart({
  artifact,
  onPin,
  onDrillDown,
}: {
  artifact: ChatArtifact;
  onPin?: (artifact: ChatArtifact, title: string) => void;
  onDrillDown?: (point: ChartDrillDownPoint) => void;
}) {
  const hasSpec = artifact.spec !== null && artifact.spec !== undefined;
  const [spec, setSpec] = useState<unknown>(artifact.spec);
  const [status, setStatus] = useState<"ready" | "loading" | "failed">(
    hasSpec ? "ready" : "loading",
  );

  useEffect(() => {
    setSpec(artifact.spec);
    setStatus(artifact.spec !== null && artifact.spec !== undefined ? "ready" : "loading");
    if (artifact.spec !== null && artifact.spec !== undefined) return;

    let cancelled = false;
    getArtifact(artifact.id)
      .then((detail) => {
        if (cancelled) return;
        setSpec(detail.spec);
        setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [artifact.id, artifact.spec]);

  if (status === "failed") {
    return <p className="text-[11px] text-muted">图表加载失败</p>;
  }
  if (status === "loading") {
    return <p className="text-[11px] text-muted">图表加载中…</p>;
  }
  const title = chartTitleFromSpec(spec);
  return (
    <ChartCard
      title={title}
      option={chartOptionFromSpec(spec)}
      points={artifact.rowCount}
      captureId={artifact.id}
      onPin={onPin ? () => onPin(artifact, title) : undefined}
      onDrillDown={onDrillDown}
    />
  );
}

function InlineArtifact({
  artifactId,
  results,
  charts,
  excels,
  images,
  onCreateReport,
  creatingReport,
  canExport,
  onPinChart,
  onDrillDownChart,
}: {
  artifactId: string;
  results: ChatResult[];
  charts: ChatArtifact[];
  excels: ChatArtifact[];
  images: ChatArtifact[];
  onCreateReport?: (artifactId: string) => void;
  creatingReport?: boolean;
  canExport?: boolean;
  onPinChart?: (artifact: ChatArtifact, title: string) => void;
  onDrillDownChart?: (point: ChartDrillDownPoint) => void;
}) {
  const result = results.find((item) => item.artifactId === artifactId);
  if (result) {
    return (
      <ResultCard
        {...result}
        onCreateReport={onCreateReport}
        creatingReport={creatingReport}
        canExport={canExport}
      />
    );
  }
  const chart = charts.find((item) => item.id === artifactId);
  if (chart) {
    return <HistoricalChart artifact={chart} onPin={onPinChart} onDrillDown={onDrillDownChart} />;
  }
  const excel = excels.find((item) => item.id === artifactId);
  if (excel) {
    return <HistoricalExcel artifact={excel} allResults={results} canExport={canExport} />;
  }
  const image = images.find((item) => item.id === artifactId);
  if (image) {
    return <ImageCard artifactId={image.id} title={imageTitleFromSpec(image.spec)} />;
  }
  return (
    <p className="text-[11px] text-muted">
      结果引用不可用：<code className="rounded bg-subtle px-1 py-0.5">{artifactId}</code>
    </p>
  );
}

/** Scope rejections carry a structured code; show one actionable hint under the error. */
function scopeHint(error: string | null): string | null {
  if (!error) return null;
  if (error.includes("DATA_SCOPE_NO_DEPARTMENT")) {
    return "你还没有加入任何部门，请联系管理员在「部门管理」中分配。";
  }
  if (error.includes("DATA_SCOPE_MAPPING_MISSING")) {
    return "当前数据源缺少你所属部门的组织映射，请联系管理员补齐后再试。";
  }
  if (error.includes("DATA_SCOPE_TABLE_NOT_CONFIGURED") || error.includes("DATA_SCOPE_DENIED_TABLE")) {
    return "查询涉及未开放给你的表，换一个问法或联系管理员。";
  }
  if (error.includes("DATA_SCOPE_POLICY_STALE")) {
    return "数据权限配置已过期，请联系管理员刷新表结构后重试。";
  }
  if (error.includes("DATA_SCOPE_NOT_VISIBLE") || error.includes("SHARE_DISABLED_BY_SCOPE")) {
    return "该内容超出你当前的部门范围，或对应数据源已启用行级权限。";
  }
  return null;
}

export function MessageItem({
  message,
  artifacts = [],
  allResults,
  allReports,
  models = [],
  retrying = false,
  creatingReport = false,
  onCreateReport,
  canExport = true,
  onRetry,
  onEditResend,
  editDisabled = false,
  onPinChart,
  onDrillDownChart,
  onPreviewAttachment,
}: {
  message: ChatMessage;
  artifacts?: ChatArtifact[];
  /** Conversation-wide results so cross-turn `[[result:...]]` and Excel previews resolve. */
  allResults?: ChatResult[];
  /** Conversation-wide reports so cross-turn `[[report:...]]` links keep titles. */
  allReports?: ChatReport[];
  models?: ChatModelInfo[];
  retrying?: boolean;
  creatingReport?: boolean;
  onCreateReport?: (artifactId: string) => void;
  canExport?: boolean;
  onRetry?: (message: ChatMessage, modelId?: string) => void;
  onEditResend?: (content: string, skill?: string | null) => void;
  editDisabled?: boolean;
  onPinChart?: (artifact: ChatArtifact, title: string) => void;
  onDrillDownChart?: (point: ChartDrillDownPoint) => void;
  onPreviewAttachment?: (attachmentId: string) => void;
}) {
  const branding = useBranding();
  const assistantText = message.assistant?.content ?? "";
  const allCharts = artifacts.filter((artifact) => artifact.kind === "chart");
  const charts = allCharts.filter((artifact) => artifact.runId === message.runId);
  const allExcels = artifacts.filter((artifact) => artifact.kind === "excel");
  const excels = allExcels.filter((artifact) => artifact.runId === message.runId);
  const allImages = artifacts.filter((artifact) => artifact.kind === "image");
  const images = allImages.filter((artifact) => artifact.runId === message.runId);
  const traceImages = useMemo(
    () =>
      images.map((item) => ({
        artifactId: item.id,
        title: imageTitleFromSpec(item.spec),
      })),
    [images],
  );
  const resolvedResults = useMemo(() => {
    const map = new Map<string, ChatResult>();
    const add = (result: ChatResult) => {
      const existing = map.get(result.artifactId);
      if (!existing || (existing.rows.length === 0 && result.rows.length > 0)) {
        map.set(result.artifactId, result);
      }
    };
    for (const item of message.results) add(item);
    for (const item of allResults ?? []) add(item);
    for (const item of artifacts) {
      if (item.kind === "result") {
        add({
          artifactId: item.id,
          columns: item.columns,
          rows: [],
          rowCount: item.rowCount,
          truncated: item.truncated,
        });
      }
    }
    return [...map.values()];
  }, [message.results, allResults, artifacts]);
  // Models sometimes paste report-style placeholders into a normal reply. Render
  // them in place instead of showing raw `[[artifact:<id>]]` text, and skip the
  // duplicate card below when the text already references that artifact.
  const segments = parseChatMarkdown(assistantText);
  const groupedSegments = groupChatSegments(segments);
  const disambiguateResults =
    segments.filter((segment) => segment.type === "result").length >= 2;
  const referenced = new Set(
    segments
      .filter(
        (segment): segment is Exclude<typeof segment, { type: "markdown" } | ReportPlaceholderSegment> =>
          segment.type !== "markdown" && segment.type !== "report",
      )
      .map((segment) => segment.artifactId),
  );
  const referencedReports = new Set(
    segments
      .filter((segment): segment is ReportPlaceholderSegment => segment.type === "report")
      .map((segment) => segment.reportId),
  );
  const turnReports = useMemo(() => reportsFromMessage(message), [message]);
  const resolvedReports = useMemo(() => {
    const byId = new Map<string, ChatReport>();
    for (const item of allReports ?? []) byId.set(item.reportId, item);
    for (const item of turnReports) byId.set(item.reportId, item);
    return [...byId.values()];
  }, [allReports, turnReports]);
  const standaloneReports = turnReports.filter(
    (report) => !referencedReports.has(report.reportId),
  );
  const standaloneResults = message.results.filter(
    (result) => !referenced.has(result.artifactId),
  );
  const reportArtifacts = reportArtifactIdsFromTools(message.tools);
  const standaloneCharts = charts.filter(
    (chart) => !referenced.has(chart.id) && !reportArtifacts.has(chart.id),
  );
  const standaloneExcels = excels.filter((excel) => !referenced.has(excel.id));
  const standaloneImages = images.filter(
    (image) => !referenced.has(image.id) && !reportArtifacts.has(image.id),
  );
  const codeAnalysisResultIds = new Set(
    (message.codeAnalyses ?? [])
      .map((item) => item.resultArtifactId)
      .filter((id): id is string => Boolean(id)),
  );
  // SQL and the rows it produced belong inside the trace; results without a
  // recorded statement (or code analysis step) stay plain cards next to the answer.
  const { pairs, unmatched: rawUnmatched } = pairQueries(message.sqls, standaloneResults);
  const unmatched = rawUnmatched.filter((item) => !codeAnalysisResultIds.has(item.artifactId));
  const hasSemantic = Boolean(
    message.semantic &&
      (message.semantic.metrics.length > 0 ||
        message.semantic.relations.length > 0 ||
        message.semantic.examples.length > 0),
  );
  const hasTrace =
    Boolean(message.thinkingSegments?.some((segment) => segment.trim())) ||
    Boolean(message.thinking?.trim()) ||
    hasSemantic ||
    Boolean(message.memories?.length) ||
    message.tools.length > 0 ||
    message.sqls.length > 0 ||
    Boolean(message.codeAnalyses?.length);

  return (
    <div className="group/turn flex flex-col gap-3">
      <UserBubble
        content={message.user.content}
        skill={message.user.skill}
        attachments={message.user.attachments}
        onPreviewAttachment={onPreviewAttachment}
        onEditResend={onEditResend}
        editDisabled={editDisabled}
      />
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center gap-2 text-[11px] font-medium text-muted">
          <span className="flex h-5 w-5 items-center justify-center rounded bg-line text-muted">
            <Bot className="h-3.5 w-3.5" />
          </span>
          {branding.title}
        </div>
        <TurnTrace
          status={message.status}
          thinkingSegments={message.thinkingSegments}
          thinking={message.thinking}
          tools={message.tools}
          queries={pairs}
          codeAnalyses={message.codeAnalyses}
          results={resolvedResults}
          images={traceImages}
          durationMs={message.durationMs}
          usage={message.usage ?? null}
          memories={message.memories}
          semantic={message.semantic}
          onCreateReport={onCreateReport}
          creatingReport={creatingReport}
          canExport={canExport}
        />
        {message.scope && message.scope.departments.length > 0 ? (
          <div className="flex items-start gap-1.5 rounded-md border border-line bg-subtle px-2.5 py-1.5 text-[11px] text-inksoft">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brandtext" aria-hidden="true" />
            <span>
              数据范围：
              <span className="font-medium text-ink">
                {message.scope.departments.length > 3
                  ? `${message.scope.departments.slice(0, 3).join("、")} 等 ${message.scope.departments.length} 个部门`
                  : message.scope.departments.join("、")}
              </span>
              （含下级部门）。本次结果已按当前数据权限过滤，范围外的数据不会显示。
            </span>
          </div>
        ) : null}
        {assistantText ? (
          <div className="flex min-w-0 flex-col gap-2">
            {groupedSegments.map((segment, index) => {
              if (segment.type === "markdown") {
                return segment.content.trim() ? (
                  <MarkdownText key={`md-${index}`} content={segment.content} />
                ) : null;
              }
              if (segment.type === "chart") {
                const chart = allCharts.find((item) => item.id === segment.artifactId);
                return chart ? (
                  <HistoricalChart
                    key={`chart-${index}`}
                    artifact={chart}
                    onPin={onPinChart}
                    onDrillDown={onDrillDownChart}
                  />
                ) : (
                  <p key={`chart-${index}`} className="text-[11px] text-muted">
                    图表引用不可用
                  </p>
                );
              }
              if (segment.type === "image") {
                const image = allImages.find((item) => item.id === segment.artifactId);
                return (
                  <ImageCard
                    key={`image-${index}`}
                    artifactId={segment.artifactId}
                    title={segment.label ?? (image ? imageTitleFromSpec(image.spec) : undefined)}
                  />
                );
              }
              if (segment.type === "excel") {
                const excel = allExcels.find((item) => item.id === segment.artifactId);
                return excel ? (
                  <HistoricalExcel
                    key={`excel-${index}`}
                    artifact={excel}
                    allResults={resolvedResults}
                    canExport={canExport}
                  />
                ) : (
                  <p key={`excel-${index}`} className="text-[11px] text-muted">
                    Excel 文件不可用
                  </p>
                );
              }
              if (segment.type === "report") {
                const report = resolvedReports.find(
                  (item) => item.reportId === segment.reportId,
                );
                return (
                  <ReportCard
                    key={`report-${index}`}
                    reportId={segment.reportId}
                    title={report?.title}
                  />
                );
              }
              if (segment.type === "result_group") {
                return (
                  <ResultLinkGroup
                    key={`result-group-${index}`}
                    items={segment.items}
                    results={resolvedResults}
                    disambiguate={disambiguateResults}
                    canExport={canExport}
                  />
                );
              }
              return (
                <InlineArtifact
                  key={`artifact-${index}`}
                  artifactId={segment.artifactId}
                  results={resolvedResults}
                  charts={allCharts}
                  excels={allExcels}
                  images={allImages}
                  onCreateReport={onCreateReport}
                  creatingReport={creatingReport}
                  canExport={canExport}
                  onPinChart={onPinChart}
                  onDrillDownChart={onDrillDownChart}
                />
              );
            })}
          </div>
        ) : null}
        {standaloneCharts.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-2">
            {standaloneCharts.map((chart) => (
              <HistoricalChart
                key={chart.id}
                artifact={chart}
                onPin={onPinChart}
                onDrillDown={onDrillDownChart}
              />
            ))}
          </div>
        ) : null}
        {standaloneImages.length > 0 ? (
          <div className="flex flex-col gap-2">
            {standaloneImages.map((image) => (
              <ImageCard
                key={image.id}
                artifactId={image.id}
                title={imageTitleFromSpec(image.spec)}
              />
            ))}
          </div>
        ) : null}
        {standaloneExcels.length > 0 ? (
          <div className="flex flex-col gap-2">
            {standaloneExcels.map((excel) => (
              <HistoricalExcel
                key={excel.id}
                artifact={excel}
                allResults={resolvedResults}
                canExport={canExport}
              />
            ))}
          </div>
        ) : null}
        {standaloneReports.length > 0 ? (
          <div className="flex flex-col gap-2">
            {standaloneReports.map((report) => (
              <ReportCard
                key={report.reportId}
                reportId={report.reportId}
                title={report.title}
              />
            ))}
          </div>
        ) : null}
        {message.status === "aborted" ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="text-xs text-muted">已停止生成</p>
            {onRetry ? (
              <RetryActions
                message={message}
                models={models}
                retrying={retrying}
                onRetry={onRetry}
              />
            ) : null}
          </div>
        ) : null}
        {message.status === "error" ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="text-xs text-danger">
              {message.error ?? "本次回答失败，请重试。"}
            </p>
            {scopeHint(message.error) ? (
              <p className="w-full text-[11px] text-muted">{scopeHint(message.error)}</p>
            ) : null}
            {onRetry ? (
              <RetryActions
                message={message}
                models={models}
                retrying={retrying}
                onRetry={onRetry}
              />
            ) : null}
          </div>
        ) : null}
        {unmatched.length > 0 ? (
          <div className="flex flex-col gap-2">
            {unmatched.map((item, index) => (
              <ResultCard
                key={item.artifactId}
                {...item}
                index={unmatched.length > 1 ? index + 1 : undefined}
                onCreateReport={onCreateReport}
                creatingReport={creatingReport}
                canExport={canExport}
              />
            ))}
          </div>
        ) : null}
        <TurnFooter
          runId={message.runId}
          status={message.status}
          usage={hasTrace ? null : (message.usage ?? null)}
          durationMs={hasTrace ? null : (message.durationMs ?? null)}
          feedback={message.feedback ?? null}
          copyText={assistantText}
        />
      </div>
    </div>
  );
}
