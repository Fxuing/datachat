import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { FileText } from "lucide-react";
import type { RunMemory, RunSemanticContext } from "@datachat/shared";
import type { ChatCodeAnalysis, ChatResult, ChatSql, ChatUsage } from "../../lib/api";
import type { QueryPair } from "../../lib/pair-queries";
import type { RunStatusValue } from "../../lib/run-events";
import { analyzeSemanticUsage, type SemanticUsageAnalysis } from "../../lib/semantic-match";
import { Trace, TraceLine, type TraceStatus } from "../trace";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { CodeAnalysisCard, type CodeAnalysisImageItem } from "./CodeAnalysisCard";
import { ResultCard } from "./ResultCard";
import { SqlCard } from "./SqlCard";
import { TOOL_TITLES, traceLabel, traceStatus, type TurnTool } from "./turn-trace-model";

export interface TurnTraceProps {
  status: RunStatusValue;
  /** Reasoning split where tool calls interrupted it, oldest first. */
  thinkingSegments?: string[] | null;
  /** Shorthand for a transcript that was never split into segments. */
  thinking?: string | null;
  tools?: TurnTool[];
  /** SQL paired with the rows it produced; see `pairQueries`. */
  queries?: QueryPair<ChatResult>[];
  /** Python code analyses & skill script executions recorded for this turn. */
  codeAnalyses?: ChatCodeAnalysis[];
  /** Result artifacts visible in this turn, used to embed derived tables inside code analysis steps. */
  results?: ChatResult[];
  /** Image artifacts visible in this turn, used to embed static charts inside code analysis steps. */
  images?: CodeAnalysisImageItem[];
  durationMs?: number | null;
  /** Token usage of the turn, shown after the duration on the summary line. */
  usage?: ChatUsage | null;
  /** Memories the agent was given for this turn. */
  memories?: RunMemory[] | null;
  /** Semantic context (metrics, relations & Few-Shot SQL examples) recalled into this turn. */
  semantic?: RunSemanticContext | null;
  onCreateReport?: (artifactId: string) => void;
  creatingReport?: boolean;
  canExport?: boolean;
  className?: string;
}

interface TurnStep {
  key: string;
  title: string;
  status: TraceStatus;
  description?: ReactNode;
  durationMs?: number | null;
  detail?: ReactNode;
  /** The title is the model's own words rather than a step name. */
  reasoning?: boolean;
  /** Live output the reader is waiting on (reasoning while it streams). */
  defaultOpen?: boolean;
}

/** Reasoning follows the live stream, then folds with its line once the turn
 * settles so the answer stays compact.
 *
 * Only the stretch still being written follows the bottom; a finished one opens
 * at its first line, so opening it to read never drops the reader at the end. */
function ThinkingDetail({ text, live = false }: { text: string; live?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (node && live) node.scrollTop = node.scrollHeight;
  }, [text, live]);

  return (
    <div
      ref={ref}
      data-testid="turn-thinking"
      className="max-h-80 overflow-y-auto whitespace-pre-wrap text-[12px] leading-6 text-muted"
    >
      {text || "…"}
    </div>
  );
}

function hasArgs(args: unknown): boolean {
  if (args === null || args === undefined) return false;
  if (typeof args === "object") {
    return Object.keys(args as Record<string, unknown>).length > 0;
  }
  return true;
}

function QueryDetail({
  sql,
  result,
  onCreateReport,
  creatingReport,
  canExport,
}: {
  sql: ChatSql;
  result?: ChatResult;
  onCreateReport?: (artifactId: string) => void;
  creatingReport?: boolean;
  canExport: boolean;
}) {
  return (
    <div className="overflow-hidden rounded-md border border-line bg-surface">
      <SqlCard sql={sql} flat />
      {result ? (
        <div className="border-t border-line">
          <ResultCard
            {...result}
            sql={undefined}
            flat
            onCreateReport={onCreateReport}
            creatingReport={creatingReport}
            canExport={canExport}
          />
        </div>
      ) : null}
    </div>
  );
}

function ToolDetail({ tool }: { tool: TurnTool }) {
  return (
    <>
      {tool.url && tool.status !== "error" ? (
        <Link
          to={tool.url}
          className="inline-flex w-fit items-center gap-1.5 text-xs font-medium text-brandtext hover:underline"
        >
          <FileText className="h-3.5 w-3.5" />
          查看报告
        </Link>
      ) : null}
      {hasArgs(tool.args) ? (
        <pre className="max-h-48 overflow-auto rounded border border-line bg-subtle px-2 py-1.5 text-[11px] leading-relaxed text-muted">
          {JSON.stringify(tool.args, null, 2)}
        </pre>
      ) : null}
    </>
  );
}

const MEMORY_KIND_LABELS: Record<RunMemory["kind"], string> = {
  profile: "画像",
  instruction: "指令",
  preference: "偏好",
  fact: "事实",
};

function SemanticTraceDetail({ analysis }: { analysis: SemanticUsageAnalysis }) {
  const [showAllRefs, setShowAllRefs] = useState(false);
  const [showAllRelations, setShowAllRelations] = useState(false);

  const adoptedMetrics = analysis.metrics.filter((item) => item.adopted);
  const referenceMetrics = analysis.metrics.filter((item) => !item.adopted);
  const defaultVisibleRefMetricLimit = adoptedMetrics.length > 0 ? 0 : 3;
  const visibleMetrics = [
    ...adoptedMetrics,
    ...(showAllRefs ? referenceMetrics : referenceMetrics.slice(0, defaultVisibleRefMetricLimit)),
  ];
  const hiddenMetricCount = referenceMetrics.length - (showAllRefs ? referenceMetrics.length : Math.min(referenceMetrics.length, defaultVisibleRefMetricLimit));
  const canToggleMetrics = referenceMetrics.length > defaultVisibleRefMetricLimit;

  const adoptedRelations = analysis.relations.filter((item) => item.adopted);
  const referenceRelations = analysis.relations.filter((item) => !item.adopted);
  const foldRelations = adoptedMetrics.length > 0 || adoptedRelations.length > 0;
  const visibleRelations = [
    ...adoptedRelations,
    ...(showAllRelations || !foldRelations ? referenceRelations : []),
  ];
  const canToggleRelations = foldRelations && referenceRelations.length > 0;

  return (
    <div className="space-y-2 text-[11px] leading-relaxed text-muted">
      {analysis.metrics.length > 0 ? (
        <div className="space-y-1">
          <div className="font-medium text-inksoft">业务指标口径</div>
          {visibleMetrics.length > 0 ? (
            <ul className="space-y-1">
              {visibleMetrics.map(({ metric, adopted, matchedHints }) => (
                <li
                  key={metric.id}
                  className="space-y-0.5 rounded border border-line/70 bg-canvas px-2 py-1"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={
                        adopted
                          ? "rounded bg-brandsoft px-1.5 py-0.5 text-[10px] font-medium text-brandtext"
                          : "rounded bg-subtle px-1.5 py-0.5 text-[10px] text-muted"
                      }
                    >
                      {adopted ? `已采纳（${matchedHints.join("·")}）` : "候选参考"}
                    </span>
                    <span className="font-medium text-ink">{metric.name}</span>
                    {metric.tableName ? (
                      <span className="font-mono text-[10px] text-inksoft">{metric.tableName}</span>
                    ) : null}
                  </div>
                  <div className="font-mono text-[10px] text-inksoft">
                    公式：{metric.sqlExpression}
                    {metric.defaultFilters.length > 0
                      ? ` | 默认过滤：${metric.defaultFilters.join(" AND ")}`
                      : ""}
                    {metric.timeColumn ? ` | 时间列：${metric.timeColumn}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {canToggleMetrics ? (
            <button
              type="button"
              onClick={() => setShowAllRefs((prev) => !prev)}
              className="text-[11px] text-brandtext hover:underline"
            >
              {showAllRefs
                ? adoptedMetrics.length > 0
                  ? `收起其他 ${referenceMetrics.length} 个候选参考指标`
                  : `收起其余 ${referenceMetrics.length - 3} 个候选参考指标`
                : adoptedMetrics.length > 0
                  ? `查看其他 ${hiddenMetricCount} 个候选参考指标`
                  : `查看其余 ${hiddenMetricCount} 个候选参考指标`}
            </button>
          ) : null}
        </div>
      ) : null}

      {analysis.relations.length > 0 ? (
        <div className="space-y-1">
          <div className="font-medium text-inksoft">标准表关联</div>
          {visibleRelations.length > 0 ? (
            <ul className="space-y-1">
              {visibleRelations.map(({ relation, adopted }) => (
                <li key={relation.id} className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={
                      adopted
                        ? "rounded bg-brandsoft px-1.5 py-0.5 text-[10px] font-medium text-brandtext"
                        : "rounded bg-subtle px-1.5 py-0.5 text-[10px] text-muted"
                    }
                  >
                    {adopted ? "已使用" : "候选参考"}
                  </span>
                  <span className="font-mono text-[11px] text-inksoft">
                    {relation.leftTable}.{relation.leftColumn} {relation.joinType.toUpperCase()} JOIN{" "}
                    {relation.rightTable}.{relation.rightColumn}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {canToggleRelations ? (
            <button
              type="button"
              onClick={() => setShowAllRelations((prev) => !prev)}
              className="text-[11px] text-brandtext hover:underline"
            >
              {showAllRelations
                ? `收起其他 ${referenceRelations.length} 条候选关联`
                : `查看其他 ${referenceRelations.length} 条候选关联`}
            </button>
          ) : null}
        </div>
      ) : null}

      {analysis.examples.length > 0 ? (
        <div className="space-y-1">
          <div className="font-medium text-inksoft">参考 SQL 示例</div>
          <ul className="space-y-0.5">
            {analysis.examples.map((example) => (
              <li key={example.id} className="flex items-baseline gap-1.5">
                <span className="shrink-0 rounded bg-subtle px-1 py-0.5 text-[10px] text-inksoft">
                  示例
                </span>
                <span className="text-inksoft">{example.question}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** Semantic metrics, relations and examples recalled into this turn's prompt. */
function semanticStep(analysis: SemanticUsageAnalysis): TurnStep {
  const counts: string[] = [];
  if (analysis.metrics.length > 0) counts.push(`${analysis.metrics.length} 指标`);
  if (analysis.relations.length > 0) counts.push(`${analysis.relations.length} 关联`);
  if (analysis.examples.length > 0) counts.push(`${analysis.examples.length} 示例`);

  const adoptedNames = analysis.metrics
    .filter((item) => item.adopted)
    .map((item) => item.metric.name);

  const title =
    analysis.adoptedMetricCount > 0
      ? `语义口径 · 已采纳 ${analysis.adoptedMetricCount}/${analysis.metrics.length} 指标`
      : `语义参考 · ${counts.join(" / ")}`;

  const description =
    adoptedNames.length > 0
      ? `已采纳：${adoptedNames.join("、")}`
      : analysis.adoptedRelationCount > 0
        ? `已命中 ${analysis.adoptedRelationCount} 条表关联`
        : "已注入候选口径供模型参考";

  return {
    key: "semantic",
    title,
    status: "done",
    description,
    detail: <SemanticTraceDetail analysis={analysis} />,
  };
}

/** What the agent was told about this user before it started. */
function memoryStep(memories: RunMemory[]): TurnStep {
  const kinds = [...new Set(memories.map((memory) => MEMORY_KIND_LABELS[memory.kind]))];
  return {
    key: "memory",
    title: `记忆 · ${memories.length} 条`,
    status: "done",
    description: kinds.join("、"),
    detail: (
      <ul className="flex flex-col gap-1 text-[11px] leading-relaxed text-muted">
        {memories.map((memory) => (
          <li key={memory.id} className="flex items-baseline">
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  tabIndex={0}
                  className="flex min-w-0 items-baseline gap-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <span className="shrink-0 text-inksoft">
                    [{MEMORY_KIND_LABELS[memory.kind]}]
                  </span>
                  <span className="truncate">{memory.content}</span>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-sm">
                <span className="block">{memory.content}</span>
                {memory.scope ? (
                  <span className="mt-1 block text-canvas/70">{memory.scope}</span>
                ) : null}
              </TooltipContent>
            </Tooltip>
          </li>
        ))}
      </ul>
    ),
  };
}

/** Reasoning arrives in stretches: the model thinks, calls a tool, thinks again. */
function reasoningSegments(
  segments: string[] | null | undefined,
  thinking: string | null | undefined,
): string[] {
  const list = segments && segments.length > 0 ? segments : thinking ? [thinking] : [];
  // Blank entries are the boundaries left behind by a tool call: they keep the
  // indexes aligned with the tool list, so they are trimmed but preserved.
  return list.map((segment) => segment.trim());
}

/** One line of the thought so the chain reads without expanding.
 *
 * The row itself is `truncate`, so the browser does the cutting at whatever
 * width the layout gives it — no character budget, no gap on wide screens.
 * All this does is collapse the paragraph breaks into the same line. */
function gist(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function thinkingStep({
  key,
  text,
  streaming,
}: {
  key: string;
  text: string;
  streaming: boolean;
}): TurnStep {
  return {
    key,
    // The reasoning row reads as the model's own line of thought: no label in
    // front of it, just the opening of what it wrote.
    title: text ? gist(text) : "…",
    reasoning: true,
    status: streaming ? "running" : "done",
    detail: <ThinkingDetail text={text} live={streaming} />,
    // Open while this stretch is still being written so the reader can see
    // progress, then fold once it settles or the next stretch starts.
    defaultOpen: streaming,
  };
}

function queryStep(
  pair: QueryPair<ChatResult>,
  tool: TurnTool | undefined,
  onCreateReport: ((artifactId: string) => void) | undefined,
  creatingReport: boolean | undefined,
  canExport: boolean,
): TurnStep {
  const { sql, result } = pair;
  const rejected = sql.status === "rejected";
  const failed = sql.status === "error";

  return {
    key: `query-${sql.auditId}`,
    title: failed ? "查询失败" : rejected ? "查询被拒绝" : "执行查询",
    status: failed || rejected ? "error" : "done",
    description: result ? `${result.rowCount} 行` : (tool?.summary ?? undefined),
    durationMs: tool?.durationMs ?? null,
    detail: (
      <QueryDetail
        sql={sql}
        result={result}
        onCreateReport={onCreateReport}
        creatingReport={creatingReport}
        canExport={canExport}
      />
    ),
  };
}

function codeAnalysisStep(
  analysis: ChatCodeAnalysis,
  tool: TurnTool | undefined,
  resultsById: ReadonlyMap<string, ChatResult>,
  imagesById: ReadonlyMap<string, CodeAnalysisImageItem>,
  onCreateReport: ((artifactId: string) => void) | undefined,
  creatingReport: boolean | undefined,
  canExport: boolean,
): TurnStep {
  const isSkill = analysis.mode === "skill_script";
  const failed = analysis.status === "error" || analysis.status === "rejected" || analysis.status === "timeout";
  const title = isSkill
    ? failed
      ? analysis.status === "timeout"
        ? "技能脚本超时"
        : analysis.status === "rejected"
          ? "技能脚本被拒绝"
          : "技能脚本失败"
      : "执行技能脚本"
    : failed
      ? analysis.status === "timeout"
        ? "代码分析超时"
        : analysis.status === "rejected"
          ? "代码分析被拒绝"
          : "代码分析失败"
      : "执行代码分析";

  const derivedResult = analysis.resultArtifactId
    ? resultsById.get(analysis.resultArtifactId)
    : undefined;
  const stepImages = (analysis.imageArtifactIds ?? []).map(
    (id) => imagesById.get(id) ?? { artifactId: id, title: "统计图表" },
  );

  const labelPart =
    analysis.title ||
    (analysis.skill && analysis.script ? `${analysis.skill}/${analysis.script}` : undefined);
  const parts = [
    labelPart,
    derivedResult ? `${derivedResult.rowCount} 行` : null,
    stepImages.length > 0 ? `${stepImages.length} 张图` : null,
  ].filter((part): part is string => Boolean(part));

  return {
    key: `code-${analysis.toolCallId}`,
    title,
    status: failed ? "error" : "done",
    description: parts.length > 0 ? parts.join(" · ") : (tool?.summary ?? undefined),
    durationMs: tool?.durationMs ?? analysis.durationMs ?? null,
    detail: (
      <CodeAnalysisCard
        analysis={analysis}
        result={derivedResult}
        images={stepImages}
        onCreateReport={onCreateReport}
        creatingReport={creatingReport}
        canExport={canExport}
      />
    ),
  };
}

function toolStep(tool: TurnTool): TurnStep {
  const failed = tool.status === "error";
  const label = TOOL_TITLES[tool.name] ?? tool.name;
  const showUrl = Boolean(tool.url) && !failed;

  return {
    key: `tool-${tool.toolCallId}`,
    title: failed ? `${label}失败` : label,
    status: tool.status === "running" ? "running" : failed ? "error" : "done",
    description: tool.summary ?? undefined,
    durationMs: tool.durationMs ?? null,
    detail: showUrl || hasArgs(tool.args) ? <ToolDetail tool={tool} /> : undefined,
  };
}

function buildTurnSteps({
  status,
  thinkingSegments,
  thinking,
  tools,
  queries,
  codeAnalyses,
  results,
  images,
  onCreateReport,
  creatingReport,
  canExport,
}: {
  status: RunStatusValue;
  thinkingSegments?: string[] | null;
  thinking?: string | null;
  tools: TurnTool[];
  queries: QueryPair<ChatResult>[];
  codeAnalyses: ChatCodeAnalysis[];
  results: ChatResult[];
  images: CodeAnalysisImageItem[];
  onCreateReport?: (artifactId: string) => void;
  creatingReport?: boolean;
  canExport: boolean;
}): TurnStep[] {
  // One entry per reasoning stretch; empty entries mark a tool boundary, so the
  // last entry is only "still being written" while the run is live.
  const segments = reasoningSegments(thinkingSegments, thinking);
  const live = status === "running";
  const steps: TurnStep[] = [];

  // Segment i is what the model thought before tool i, which is how the run
  // alternates 思考 → 执行 → 思考 → 执行.
  const pushReasoning = (index: number): void => {
    const text = segments[index];
    if (!text) return;
    const streaming = live && index === segments.length - 1;
    steps.push(thinkingStep({ key: `thinking-${index}`, text, streaming }));
  };

  const resultsById = new Map(results.map((item) => [item.artifactId, item]));
  const imagesById = new Map(images.map((item) => [item.artifactId, item]));
  const analysesByToolId = new Map(codeAnalyses.map((item) => [item.toolCallId, item]));
  const consumedAnalysisIds = new Set<string>();

  const queryTools = tools.filter((item) => item.name === "db_query");
  const querySteps = queries.map((pair, index) =>
    queryStep(pair, queryTools[index], onCreateReport, creatingReport, canExport),
  );

  // `db_query` tools and recorded SQL describe the same step: prefer the SQL
  // (it knows the rows) and keep everything else in execution order.
  let nextQuery = 0;
  tools.forEach((tool, index) => {
    pushReasoning(index);
    if (tool.name === "python_analyze" || tool.name === "run_skill_script") {
      const matched = analysesByToolId.get(tool.toolCallId);
      if (matched) {
        consumedAnalysisIds.add(matched.toolCallId);
        steps.push(
          codeAnalysisStep(
            matched,
            tool,
            resultsById,
            imagesById,
            onCreateReport,
            creatingReport,
            canExport,
          ),
        );
        return;
      }
      steps.push(toolStep(tool));
      return;
    }
    if (tool.name !== "db_query") {
      steps.push(toolStep(tool));
      return;
    }
    const step = querySteps[nextQuery];
    if (step) {
      steps.push(step);
      nextQuery += 1;
      return;
    }
    // No recorded statement yet (in flight) or ever (rejected before running):
    // the call still deserves a line of its own.
    steps.push(toolStep(tool));
  });

  // Reasoning produced after the last tool call.
  for (let index = tools.length; index < segments.length; index += 1) pushReasoning(index);

  // Nothing has arrived yet: show that the model is thinking.
  if (live && steps.length === 0) {
    steps.push(thinkingStep({ key: "thinking", text: "", streaming: true }));
  }

  steps.push(...querySteps.slice(nextQuery));
  for (const analysis of codeAnalyses) {
    if (consumedAnalysisIds.has(analysis.toolCallId)) continue;
    steps.push(
      codeAnalysisStep(
        analysis,
        undefined,
        resultsById,
        imagesById,
        onCreateReport,
        creatingReport,
        canExport,
      ),
    );
  }

  return steps;
}

/** One turn's process (reasoning, tool calls, SQL) as an expandable trace. */
export function TurnTrace({
  status,
  thinkingSegments,
  thinking,
  tools = [],
  queries = [],
  codeAnalyses = [],
  results = [],
  images = [],
  durationMs,
  usage,
  memories: injectedMemories,
  semantic,
  onCreateReport,
  creatingReport = false,
  canExport = true,
  className,
}: TurnTraceProps) {
  const steps = buildTurnSteps({
    status,
    thinkingSegments,
    thinking,
    tools,
    queries,
    codeAnalyses,
    results,
    images,
    onCreateReport,
    creatingReport,
    canExport,
  });
  // Semantic context & memories are context, not steps the agent took: they get their own badges
  // on the summary line instead of inflating "N 步".
  const memories = injectedMemories ?? [];
  const okSqls = queries.filter((q) => q.sql.status === "ok").map((q) => q.sql.sql);
  const candidateSqls = okSqls.length > 0 ? okSqls : queries.map((q) => q.sql.sql);
  const semanticUsage = analyzeSemanticUsage(semantic, candidateSqls);

  const contextRows: TurnStep[] = [
    ...(semanticUsage.totalCount > 0 ? [semanticStep(semanticUsage)] : []),
    ...(memories.length > 0 ? [memoryStep(memories)] : []),
  ];
  const rows = [...contextRows, ...steps];
  if (rows.length === 0) return null;

  const extraItems: ReactNode[] = [];
  if (semanticUsage.adoptedMetricCount > 0) {
    const firstAdopted = semanticUsage.metrics.find((item) => item.adopted)?.metric.name ?? "";
    extraItems.push(
      <span key="semantic" className="font-medium text-brandtext">
        指标：{firstAdopted}
        {semanticUsage.adoptedMetricCount > 1 ? ` 等 ${semanticUsage.adoptedMetricCount} 个` : ""}
      </span>,
    );
  } else if (semanticUsage.totalCount > 0) {
    extraItems.push(
      <span key="semantic" className="tabular-nums">
        语义参考 {semanticUsage.totalCount}
      </span>,
    );
  }
  if (memories.length > 0) {
    extraItems.push(
      <span key="memories" className="tabular-nums">
        记忆 {memories.length}
      </span>,
    );
  }

  return (
    <Trace
      label={traceLabel(status)}
      status={traceStatus(status)}
      stepCount={steps.length}
      durationMs={durationMs ?? null}
      tokens={usage ? usage.input + usage.output : null}
      tokensHint={
        usage
          ? `输入 ${usage.input} · 输出 ${usage.output} · 缓存读 ${usage.cacheRead} · 缓存写 ${usage.cacheWrite}`
          : undefined
      }
      extra={
        extraItems.length > 0 ? (
          <>
            {extraItems.map((item, idx) => (
              <span key={idx}>
                {idx > 0 ? " · " : null}
                {item}
              </span>
            ))}
          </>
        ) : null
      }
      className={className}
    >
      {rows.map((step) => (
        <TraceLine
          key={step.key}
          title={step.title}
          description={step.description}
          reasoning={step.reasoning}
          status={step.status}
          durationMs={step.durationMs}
          defaultOpen={step.defaultOpen}
        >
          {step.detail}
        </TraceLine>
      ))}
    </Trace>
  );
}
