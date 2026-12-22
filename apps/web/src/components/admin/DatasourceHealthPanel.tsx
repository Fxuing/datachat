import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Code2,
  GitFork,
  MessageSquareText,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  TrendingUp,
} from "lucide-react";
import {
  cancelDatasourceEvalRun,
  createDatasourceBenchmark,
  deleteDatasourceBenchmark,
  getDatasourceEvalRun,
  listDatasourceBenchmarks,
  listDatasourceEvalRuns,
  previewDatasourceBenchmark,
  refineDatasourceBenchmark,
  startDatasourceEvalRun,
  updateDatasourceBenchmark,
  verifyDatasourceBenchmark,
  type BenchmarkCategory,
  type BenchmarkPreviewSnapshot,
  type BenchmarkStatus,
  type DatasourceBenchmark,
  type DatasourceEvalResult,
  type DatasourceEvalRun,
  type DatasourceHealthOverview,
  type EvalResultStatus,
  type MetricAssistDraft,
  type ReadinessAssistKind,
  type ReadinessIssue,
  type RelationAssistDraft,
  type SemanticSchemaTableOption,
} from "../../lib/api";
import { describeApiError } from "../../lib/errors";
import { queryKeys } from "../../lib/query";
import { cn, formatClock } from "../../lib/utils";
import { ReadinessAssistDialog } from "./ReadinessAssistDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { PageSpinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

export interface DatasourceHealthPanelProps {
  datasourceId: string;
  health: DatasourceHealthOverview | undefined;
  tables: SemanticSchemaTableOption[];
  generating: boolean;
  onGenerateCheckup: () => void;
  onSwitchTab: (tab: "metrics" | "relations" | "examples" | "feedback") => void;
  onPromoteToMetricFromSql: (sqlText: string, question?: string) => void;
  onOpenMetricFromAssist: (draft: MetricAssistDraft) => void;
  onOpenRelationModal: () => void;
  onOpenRelationFromAssist: (draft: RelationAssistDraft) => void;
  onOpenExampleFromBenchmark: (input: {
    question: string;
    sqlText: string;
    notes?: string;
  }) => void;
}

function formatCell(cell: unknown): string {
  if (cell === null || cell === undefined) return "NULL";
  if (typeof cell === "object") return JSON.stringify(cell);
  return String(cell);
}

function benchmarkStatusBadge(status: BenchmarkStatus): { label: string; className: string } {
  if (status === "verified") return { label: "已核验金标", className: "bg-successsoft text-success" };
  if (status === "drifted") return { label: "Schema 漂移", className: "bg-dangersoft text-danger" };
  if (status === "archived") return { label: "已归档", className: "bg-subtle text-muted" };
  return { label: "待确认草稿", className: "bg-warningsoft text-warning" };
}

function benchmarkSourceLabel(source: DatasourceBenchmark["source"]): string {
  if (source === "checkup_ai") return "体检生成";
  if (source === "feedback_fix") return "差评纠错";
  if (source === "feedback_up") return "点赞沉淀";
  return "人工录入";
}

function evalStatusBadge(status: EvalResultStatus | null): { label: string; className: string } | null {
  if (!status) return null;
  if (status === "passed") return { label: "通过", className: "bg-successsoft text-success" };
  if (status === "drifted") return { label: "参考SQL失效", className: "bg-warningsoft text-warning" };
  if (status === "error") return { label: "执行异常", className: "bg-dangersoft text-danger" };
  return { label: "结果不一致", className: "bg-dangersoft text-danger" };
}

function PreviewTable({ preview }: { preview: BenchmarkPreviewSnapshot }) {
  if (preview.columns.length === 0) {
    return (
      <p className="rounded-md bg-subtle px-3 py-2 text-xs text-muted">
        执行成功，返回 0 行结果。
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-canvas">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-line bg-subtle/70">
            {preview.columns.map((col, idx) => (
              <th key={`${col}-${idx}`} className="px-2.5 py-1.5 font-medium text-inksoft">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {preview.rows.length === 0 ? (
            <tr>
              <td
                colSpan={preview.columns.length}
                className="px-2.5 py-2 text-center text-muted"
              >
                返回 0 行记录
              </td>
            </tr>
          ) : (
            preview.rows.map((row, rIdx) => (
              <tr key={rIdx} className="border-b border-line/60 last:border-b-0">
                {preview.columns.map((_, cIdx) => (
                  <td key={cIdx} className="max-w-[220px] truncate px-2.5 py-1.5 font-mono text-[11px] text-ink">
                    {formatCell(row[cIdx])}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
      <div className="flex items-center justify-between border-t border-line/60 bg-subtle/40 px-2.5 py-1 text-[11px] text-muted">
        <span>
          展示 {preview.rows.length} / {preview.rowCount} 行{preview.truncated ? "（已截断）" : ""}
        </span>
        <span>快照时间：{formatClock(preview.executedAt)}</span>
      </div>
    </div>
  );
}

function BenchmarkEditorDialog({
  benchmark,
  saving,
  error,
  onSave,
  onClose,
}: {
  benchmark: DatasourceBenchmark | null;
  saving: boolean;
  error: string | null;
  onSave: (input: {
    question: string;
    referenceSql: string;
    explanation: string | null;
    category: BenchmarkCategory;
    ordered: boolean;
    status?: "draft" | "verified";
  }) => void;
  onClose: () => void;
}) {
  const initialQuestion = benchmark?.question ?? "";
  const initialReferenceSql = benchmark?.referenceSql ?? "";
  const initialExplanation = benchmark?.explanation ?? "";
  const initialCategory: BenchmarkCategory = benchmark?.category ?? "other";
  const initialOrdered = benchmark?.ordered ?? false;
  const initialMarkVerified = benchmark?.status === "verified" || !benchmark;

  const [question, setQuestion] = useState(initialQuestion);
  const [referenceSql, setReferenceSql] = useState(initialReferenceSql);
  const [explanation, setExplanation] = useState(initialExplanation);
  const [category, setCategory] = useState<BenchmarkCategory>(initialCategory);
  const [ordered, setOrdered] = useState(initialOrdered);
  const [markVerified, setMarkVerified] = useState(initialMarkVerified);
  const [localError, setLocalError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const isDirty =
    question !== initialQuestion ||
    referenceSql !== initialReferenceSql ||
    explanation !== initialExplanation ||
    category !== initialCategory ||
    ordered !== initialOrdered ||
    markVerified !== initialMarkVerified;

  const requestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!question.trim()) {
      setLocalError("请输入业务问题。");
      return;
    }
    if (!referenceSql.trim()) {
      setLocalError("请输入标准只读 SQL。");
      return;
    }
    setLocalError(null);
    onSave({
      question: question.trim(),
      referenceSql: referenceSql.trim(),
      explanation: explanation.trim() || null,
      category,
      ordered,
      status: markVerified ? "verified" : "draft",
    });
  };

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open) requestClose(); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{benchmark ? "编辑在线金标" : "新建在线金标"}</DialogTitle>
            <DialogDescription>
              保存时会通过只读守卫并尝试实跑参考 SQL，在线回归将比对实时结果集而非 SQL 文本。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="space-y-3">
              {localError || error ? (
                <p role="alert" className="rounded-md border border-danger/25 bg-dangersoft px-3 py-2 text-xs text-danger">
                  {localError ?? error}
                </p>
              ) : null}

              <div className="space-y-1.5">
                <label htmlFor="bm-question" className="text-xs font-medium text-inksoft">
                  业务提问 *
                </label>
                <Input
                  id="bm-question"
                  autoFocus
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="例如：2025年10月各渠道的成交总额和订单笔数是多少？"
                />
              </div>

            <div className="space-y-1.5">
              <label htmlFor="bm-explanation" className="text-xs font-medium text-inksoft">
                大白话口径说明（非技术人员核对用）
              </label>
              <Textarea
                id="bm-explanation"
                rows={2}
                value={explanation}
                onChange={(e) => setExplanation(e.target.value)}
                placeholder="例如：统计已支付订单（剔除退款/测试单），按渠道汇总金额和笔数。"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="bm-sql" className="text-xs font-medium text-inksoft">
                标准参考 SQL *
              </label>
              <Textarea
                id="bm-sql"
                rows={6}
                value={referenceSql}
                onChange={(e) => setReferenceSql(e.target.value)}
                className="font-mono text-xs"
                placeholder="SELECT channel, COUNT(*) AS orders_cnt, SUM(amount) AS gmv FROM orders WHERE status = 'paid' GROUP BY channel LIMIT 50"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-inksoft">
              <div className="inline-flex items-center gap-1.5">
                <span>题型：</span>
                <Select
                  value={category}
                  onValueChange={(value) => setCategory(value as BenchmarkCategory)}
                >
                  <SelectTrigger aria-label="金标题型" className="h-8 w-32 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="summary">汇总</SelectItem>
                    <SelectItem value="ranking">排行</SelectItem>
                    <SelectItem value="trend">趋势</SelectItem>
                    <SelectItem value="join">多表关联</SelectItem>
                    <SelectItem value="filter">条件过滤</SelectItem>
                    <SelectItem value="metric">业务指标</SelectItem>
                    <SelectItem value="other">其他</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={ordered}
                  onChange={(e) => setOrdered(e.target.checked)}
                />
                要求行顺序一致（Top N / 趋势题勾选）
              </label>

              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={markVerified}
                  onChange={(e) => setMarkVerified(e.target.checked)}
                />
                直接标记为已核验金标
              </label>
            </div>
            </DialogBody>

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={requestClose} disabled={saving}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? "校验并保存中…" : "保存金标"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {confirmDiscard ? (
        <ConfirmDialog
          title="放弃未保存的修改？"
          description="当前编辑的金标内容尚未保存，关闭后将丢失。"
          confirmLabel="放弃并关闭"
          cancelLabel="继续编辑"
          variant="danger"
          onConfirm={() => {
            setConfirmDiscard(false);
            onClose();
          }}
          onCancel={() => setConfirmDiscard(false)}
        />
      ) : null}
    </>
  );
}

export function DatasourceHealthPanel({
  datasourceId,
  health,
  tables,
  generating,
  onGenerateCheckup,
  onSwitchTab,
  onPromoteToMetricFromSql,
  onOpenMetricFromAssist,
  onOpenRelationModal,
  onOpenRelationFromAssist,
  onOpenExampleFromBenchmark,
}: DatasourceHealthPanelProps) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<BenchmarkStatus | "all">("all");
  const [editorModal, setEditorModal] = useState<{
    mode: "new" | "edit";
    item: DatasourceBenchmark | null;
  } | null>(null);
  const [assistModal, setAssistModal] = useState<{
    kind: ReadinessAssistKind;
    tables?: string[];
  } | null>(null);
  const [refineTarget, setRefineTarget] = useState<DatasourceBenchmark | null>(null);
  const [refineInstruction, setRefineInstruction] = useState("");
  const [selectedEvalRunId, setSelectedEvalRunId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const benchmarksQuery = useQuery({
    queryKey: queryKeys.datasourceBenchmarks(datasourceId, statusFilter),
    queryFn: () => listDatasourceBenchmarks(datasourceId, statusFilter),
  });

  const evalRunsQuery = useQuery({
    queryKey: queryKeys.datasourceEvalRuns(datasourceId),
    queryFn: () => listDatasourceEvalRuns(datasourceId),
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((run) => run.status === "running") ? 2000 : false;
    },
  });

  const evalRuns = useMemo(() => evalRunsQuery.data?.items ?? [], [evalRunsQuery.data]);
  const activeRun = evalRuns.find((run) => run.status === "running") ?? null;
  const latestRun = evalRuns[0] ?? null;
  const effectiveSelectedRunId = selectedEvalRunId ?? latestRun?.id ?? null;

  const lastRunSnapshotRef = useRef<string | null>(null);
  useEffect(() => {
    if (!latestRun) {
      lastRunSnapshotRef.current = null;
      return;
    }
    const snapshot = `${latestRun.id}:${latestRun.status}:${latestRun.finishedAt ?? ""}:${latestRun.passedCases}:${latestRun.failedCases}:${latestRun.driftedCases}`;
    if (lastRunSnapshotRef.current === null) {
      lastRunSnapshotRef.current = snapshot;
      return;
    }
    if (lastRunSnapshotRef.current !== snapshot) {
      lastRunSnapshotRef.current = snapshot;
      void queryClient.invalidateQueries({ queryKey: queryKeys.datasourceHealth(datasourceId, 7) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.datasourceBenchmarksAll(datasourceId) });
      if (latestRun.id === effectiveSelectedRunId) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.datasourceEvalRun(datasourceId, latestRun.id),
        });
      }
    }
  }, [latestRun, effectiveSelectedRunId, datasourceId, queryClient]);

  const evalDetailQuery = useQuery({
    queryKey: queryKeys.datasourceEvalRun(datasourceId, effectiveSelectedRunId ?? ""),
    queryFn: () => getDatasourceEvalRun(datasourceId, effectiveSelectedRunId as string),
    enabled: Boolean(effectiveSelectedRunId),
    refetchInterval: activeRun && activeRun.id === effectiveSelectedRunId ? 2000 : false,
  });

  const invalidateHealthAndBenchmarks = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.datasourceHealthAll(datasourceId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.datasourceBenchmarksAll(datasourceId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.datasourceEvalRuns(datasourceId) });
  };

  const saveBenchmarkMutation = useMutation({
    mutationFn: (vars: {
      id: string | null;
      input: {
        question: string;
        referenceSql: string;
        explanation: string | null;
        category: BenchmarkCategory;
        ordered: boolean;
        status?: "draft" | "verified";
      };
    }) =>
      vars.id
        ? updateDatasourceBenchmark(datasourceId, vars.id, vars.input)
        : createDatasourceBenchmark(datasourceId, vars.input),
    onSuccess: () => {
      setEditorModal(null);
      setActionError(null);
      invalidateHealthAndBenchmarks();
    },
    onError: (err) => setActionError(describeApiError(err, "保存金标失败")),
  });

  const verifyMutation = useMutation({
    mutationFn: (id: string) => verifyDatasourceBenchmark(datasourceId, id),
    onSuccess: () => {
      setActionError(null);
      invalidateHealthAndBenchmarks();
    },
    onError: (err) => setActionError(describeApiError(err, "确认金标失败")),
  });

  const previewMutation = useMutation({
    mutationFn: (id: string) => previewDatasourceBenchmark(datasourceId, id),
    onSuccess: () => {
      setActionError(null);
      invalidateHealthAndBenchmarks();
    },
    onError: (err) => setActionError(describeApiError(err, "刷新预览失败")),
  });

  const refineMutation = useMutation({
    mutationFn: ({ id, instruction }: { id: string; instruction: string }) =>
      refineDatasourceBenchmark(datasourceId, id, instruction),
    onSuccess: () => {
      setRefineTarget(null);
      setRefineInstruction("");
      setActionError(null);
      invalidateHealthAndBenchmarks();
    },
    onError: (err) => setActionError(describeApiError(err, "纠偏重写失败")),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteDatasourceBenchmark(datasourceId, id),
    onSuccess: () => {
      setActionError(null);
      invalidateHealthAndBenchmarks();
    },
    onError: (err) => setActionError(describeApiError(err, "删除金标失败")),
  });

  const startEvalMutation = useMutation({
    mutationFn: (includeDrafts: boolean) =>
      startDatasourceEvalRun(datasourceId, { includeDrafts }),
    onSuccess: (data) => {
      setSelectedEvalRunId(data.evalRun.id);
      setActionError(null);
      invalidateHealthAndBenchmarks();
    },
    onError: (err) => setActionError(describeApiError(err, "启动回归评测失败")),
  });

  const cancelEvalMutation = useMutation({
    mutationFn: (evalRunId: string) => cancelDatasourceEvalRun(datasourceId, evalRunId),
    onSuccess: () => {
      invalidateHealthAndBenchmarks();
    },
  });

  const handleIssueAction = (issue: ReadinessIssue) => {
    if (issue.suggestedAction === "generate_benchmarks") {
      onGenerateCheckup();
    } else if (issue.suggestedAction === "verify_benchmarks") {
      setStatusFilter("draft");
    }
  };

  const issueActionLabel = (action: ReadinessIssue["suggestedAction"]): string | null => {
    if (action === "verify_benchmarks") return "查看草稿题";
    if (action === "generate_benchmarks") return "生成体检题";
    return null;
  };

  const benchmarks = benchmarksQuery.data?.items ?? [];
  const stale = health?.staleKnowledge;
  const staleTotal =
    (stale?.metrics.length ?? 0) +
    (stale?.relations.length ?? 0) +
    (stale?.examples.length ?? 0);

  return (
    <div className="space-y-6">
      {actionError ? (
        <p
          role="alert"
          className="rounded-lg border border-danger/25 bg-dangersoft px-3 py-2 text-xs text-danger"
        >
          {actionError}
        </p>
      ) : null}

      {/* Section 1: Objective Readiness Checkup & Stale Knowledge Scan */}
      {health ? (
        <section className="rounded-xl border border-line bg-surface p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium text-ink">
                数据就绪度体检（{health.readiness.score} / 100）
              </h2>
              <p className="text-xs text-muted">
                基于 Schema 注释率、外键/关联完整度、编码与多时间列歧义、语义覆盖情况客观评估。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setAssistModal({ kind: "comments" })}
                disabled={!health.readiness.schemaAvailable}
              >
                <Sparkles className="h-3.5 w-3.5" />
                AI 辅助完善
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={onGenerateCheckup}
                disabled={generating || !health.readiness.schemaAvailable}
              >
                <Sparkles className="h-3.5 w-3.5" />
                {generating ? "正在生成体检题…" : "AI 生成体检题"}
              </Button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {health.readiness.dimensions.map((dim) => (
              <div key={dim.key} className="rounded-lg border border-line/70 bg-canvas p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink">{dim.label}</span>
                  <span className="tabular-nums font-semibold text-inksoft">{dim.score}</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-subtle">
                  <div
                    className={cn(
                      "h-full rounded-full",
                      dim.score >= 80
                        ? "bg-success"
                        : dim.score >= 55
                          ? "bg-brand"
                          : "bg-warning",
                    )}
                    style={{ width: `${dim.score}%` }}
                  />
                </div>
                <p className="mt-1.5 text-[11px] text-muted">{dim.summary}</p>
              </div>
            ))}
          </div>

          {health.readiness.issues.length > 0 ? (
            <div className="mt-3 space-y-2">
              {health.readiness.issues.map((issue, idx) => (
                <div
                  key={`${issue.category}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/70 bg-canvas px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                          issue.severity === "high"
                            ? "bg-dangersoft text-danger"
                            : issue.severity === "medium"
                              ? "bg-warningsoft text-warning"
                              : "bg-subtle text-muted",
                        )}
                      >
                        {issue.severity === "high" ? "高" : issue.severity === "medium" ? "中" : "低"}
                      </span>
                      <span className="font-medium text-ink">{issue.title}</span>
                    </div>
                    <p className="text-[11px] text-muted">{issue.detail}</p>
                    {issue.affectedTables.length > 0 ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <p className="line-clamp-2 break-all font-mono text-[11px] text-inksoft">
                            涉及表：{issue.affectedTables.slice(0, 6).join(", ")}
                            {issue.affectedTables.length > 6 ? " 等" : ""}
                          </p>
                        </TooltipTrigger>
                        <TooltipContent side="top" className="font-mono">
                          {issue.affectedTables.join(", ")}
                        </TooltipContent>
                      </Tooltip>
                    ) : null}
                  </div>
                  {(() => {
                    const actionLabel = issueActionLabel(issue.suggestedAction);
                    return actionLabel ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleIssueAction(issue)}
                      >
                        {actionLabel}
                      </Button>
                    ) : null;
                  })()}
                </div>
              ))}
            </div>
          ) : null}

          {health.readiness.priorityTables && health.readiness.priorityTables.length > 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-line/70 bg-canvas px-3 py-2 text-xs">
              <span className="mr-1 text-[11px] font-medium text-inksoft">
                优先完善的核心表（按数据量与缺注释数排序）：
              </span>
              {health.readiness.priorityTables.slice(0, 6).map((pt) => (
                <Tooltip key={pt.name}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => setAssistModal({ kind: "comments", tables: [pt.name] })}
                      className="inline-flex max-w-[220px] items-center gap-1 rounded-full border border-line bg-subtle/60 px-2.5 py-0.5 text-[11px] text-ink transition-colors hover:border-brand hover:bg-brandsoft hover:text-brandtext"
                    >
                      <span className="truncate font-mono font-medium">{pt.name}</span>
                      {pt.missingComments > 0 ? (
                        <span className="shrink-0 text-[10px] text-muted">
                          缺{pt.missingComments}列注释
                        </span>
                      ) : null}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    {pt.comment ? `${pt.name} - ${pt.comment}` : pt.name}
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>
          ) : null}

          {staleTotal > 0 && stale ? (
            <div className="mt-3 rounded-lg border border-danger/25 bg-dangersoft/40 p-3 text-xs">
              <div className="mb-1.5 flex items-center gap-1.5 font-medium text-danger">
                <AlertTriangle className="h-3.5 w-3.5" />
                Schema 漂移联动预警：以下 {staleTotal} 条语义知识疑似过期，建议核对后更新
              </div>
              <ul className="space-y-1 text-[11px] text-ink">
                {stale.metrics.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-2">
                    <span>
                      [指标] <strong>{m.label}</strong> — {m.reason}
                    </span>
                    <button
                      type="button"
                      className="text-brandtext hover:underline"
                      onClick={() => onSwitchTab("metrics")}
                    >
                      去核对
                    </button>
                  </li>
                ))}
                {stale.relations.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2">
                    <span>
                      [关联] <strong>{r.label}</strong> — {r.reason}
                    </span>
                    <button
                      type="button"
                      className="text-brandtext hover:underline"
                      onClick={() => onSwitchTab("relations")}
                    >
                      去核对
                    </button>
                  </li>
                ))}
                {stale.examples.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-2">
                    <span>
                      [SQL 示例] <strong>{e.label}</strong> — {e.reason}
                    </span>
                    <button
                      type="button"
                      className="text-brandtext hover:underline"
                      onClick={() => onSwitchTab("examples")}
                    >
                      去核对
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Section 2: Zero-SQL Online Golden Benchmarks */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-4 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-muted">金标状态：</span>
            {(
              [
                { value: "all", label: "全部" },
                { value: "draft", label: "待确认草稿" },
                { value: "verified", label: "已核验金标" },
                { value: "drifted", label: "Schema 漂移" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setStatusFilter(opt.value)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs transition-colors",
                  statusFilter === opt.value
                    ? "bg-brandsoft font-medium text-brandtext"
                    : "text-muted hover:bg-subtle hover:text-ink",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditorModal({ mode: "new", item: null })}
            >
              <Plus className="h-3.5 w-3.5" />
              手动新建金标
            </Button>
            {activeRun ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => cancelEvalMutation.mutate(activeRun.id)}
              >
                <Square className="h-3.5 w-3.5" />
                停止评测 ({activeRun.passedCases + activeRun.failedCases + activeRun.driftedCases}/
                {activeRun.totalCases})
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={() =>
                  startEvalMutation.mutate((health?.benchmarks.verified ?? 0) === 0)
                }
                disabled={
                  startEvalMutation.isPending ||
                  ((health?.benchmarks.verified ?? 0) === 0 && (health?.benchmarks.draft ?? 0) === 0)
                }
              >
                <Play className="h-3.5 w-3.5" />
                {startEvalMutation.isPending ? "启动中…" : "立即回归评测"}
              </Button>
            )}
          </div>
        </div>

        {benchmarksQuery.isLoading ? (
          <div className="flex justify-center py-8">
            <PageSpinner />
          </div>
        ) : benchmarks.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-surface px-6 py-10 text-center">
            <p className="text-sm font-medium text-ink">当前筛选下还没有在线金标用例</p>
            <p className="mt-1 text-xs text-muted">
              无需手写 SQL，点击「AI 生成体检题」，对照大白话口径与真实数字勾选确认即可建立金标。
            </p>
            <Button
              size="sm"
              className="mt-3"
              onClick={onGenerateCheckup}
              disabled={generating}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {generating ? "正在生成…" : "AI 生成体检题"}
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            {benchmarks.map((item) => {
              const sBadge = benchmarkStatusBadge(item.status);
              const eBadge = evalStatusBadge(item.lastEvalStatus);
              return (
                <div
                  key={item.id}
                  className="rounded-xl border border-line bg-surface p-4 space-y-2.5"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[11px] font-medium",
                            sBadge.className,
                          )}
                        >
                          {sBadge.label}
                        </span>
                        <span className="rounded-full bg-subtle px-2 py-0.5 text-[11px] text-inksoft">
                          {benchmarkSourceLabel(item.source)}
                        </span>
                        {eBadge ? (
                          <span
                            className={cn(
                              "rounded-full px-2 py-0.5 text-[11px] font-medium",
                              eBadge.className,
                            )}
                          >
                            最近评测：{eBadge.label}
                          </span>
                        ) : null}
                        {item.sourceExampleId ? (
                          <span className="rounded-full bg-brandsoft/70 px-2 py-0.5 text-[11px] text-brandtext">
                            防作弊隔离
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.status !== "verified" ? (
                          <Button
                            size="sm"
                            onClick={() => verifyMutation.mutate(item.id)}
                            disabled={verifyMutation.isPending}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            确认转正为金标
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setRefineTarget(item);
                            setRefineInstruction("");
                          }}
                        >
                          <MessageSquareText className="h-3.5 w-3.5" />
                          大白话纠偏
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => previewMutation.mutate(item.id)}
                          disabled={previewMutation.isPending}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          刷新数字
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            onPromoteToMetricFromSql(item.referenceSql, item.question)
                          }
                        >
                          <BookOpen className="h-3.5 w-3.5" />
                          沉淀为指标
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setEditorModal({ mode: "edit", item })}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          编辑
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => deleteMutation.mutate(item.id)}
                          disabled={deleteMutation.isPending}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          删除
                        </Button>
                      </div>
                    </div>

                    <h3 className="text-sm font-medium text-ink">{item.question}</h3>
                    {item.explanation ? (
                      <p className="rounded-md bg-subtle/60 px-3 py-2 text-xs leading-relaxed text-inksoft">
                        <span className="font-medium text-ink">口径说明：</span>
                        {item.explanation}
                      </p>
                    ) : null}
                  </div>

                  {item.lastPreview ? <PreviewTable preview={item.lastPreview} /> : null}

                  <details className="rounded-lg border border-line/70 bg-canvas px-3 py-2 text-xs">
                    <summary className="cursor-pointer select-none font-medium text-inksoft">
                      <Code2 className="mr-1 inline h-3.5 w-3.5" />
                      查看参考 SQL（技术详情 · {item.tables.join(", ") || "未解析表"}）
                    </summary>
                    <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-[11px] text-ink">
                      {item.referenceSql}
                    </pre>
                  </details>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: Eval Runs History & Diff */}
      <section className="rounded-xl border border-line bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-medium text-ink">回归评测历史与效果对比</h2>
            <p className="text-xs text-muted">
              每次回归均以实时运行参考 SQL 的结果集作为真值，并自动屏蔽同源 SQL 示例防止开卷抄题。
            </p>
          </div>
          {health && health.recentTrend.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <TrendingUp className="h-3.5 w-3.5 text-muted" />
              {health.recentTrend.map((point) => (
                <span
                  key={point.evalRunId}
                  className="rounded-md border border-line bg-canvas px-2 py-0.5 tabular-nums text-inksoft"
                >
                  {point.passRate !== null ? `${Math.round(point.passRate * 100)}%` : "—"}
                </span>
              ))}
            </div>
          ) : null}
        </div>

        {evalRuns.length === 0 ? (
          <p className="text-xs text-muted">
            暂无历史回归评测记录，核验至少 1 道金标后点击「立即回归评测」即可查看准确率趋势与逐题对比。
          </p>
        ) : (
          <div className="grid gap-3 lg:grid-cols-12">
            <div className="space-y-1.5 lg:col-span-4">
              {evalRuns.map((run: DatasourceEvalRun) => {
                const selected = run.id === effectiveSelectedRunId;
                return (
                  <button
                    key={run.id}
                    type="button"
                    onClick={() => setSelectedEvalRunId(run.id)}
                    className={cn(
                      "w-full rounded-lg border px-3 py-2 text-left text-xs transition-colors",
                      selected
                        ? "border-brand bg-brandsoft/40"
                        : "border-line bg-canvas hover:bg-subtle",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold tabular-nums text-ink">
                        {run.passRate !== null ? `${Math.round(run.passRate * 100)}%` : run.status === "running" ? "评测中…" : "—"}
                      </span>
                      <span className="text-[11px] text-muted">{formatClock(run.startedAt)}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted tabular-nums">
                      <span>
                        对 {run.passedCases} / 错 {run.failedCases}
                        {run.driftedCases > 0 ? ` / 漂移 ${run.driftedCases}` : ""}
                      </span>
                      {run.improvedCount > 0 ? (
                        <span className="text-success">+{run.improvedCount} 新修好</span>
                      ) : null}
                      {run.regressedCount > 0 ? (
                        <span className="text-danger">-{run.regressedCount} 新退化</span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="space-y-2 lg:col-span-8">
              {evalDetailQuery.isLoading ? (
                <div className="flex justify-center py-6">
                  <PageSpinner />
                </div>
              ) : evalDetailQuery.data ? (
                evalDetailQuery.data.results.map((res: DatasourceEvalResult) => {
                  const badge = evalStatusBadge(res.status);
                  const improved =
                    res.status === "passed" &&
                    (res.prevStatus === "failed" || res.prevStatus === "error");
                  const regressed =
                    res.status !== "passed" &&
                    res.status !== "drifted" &&
                    res.prevStatus === "passed";
                  return (
                    <div
                      key={res.id}
                      className="rounded-lg border border-line bg-canvas p-3 text-xs space-y-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {badge ? (
                              <span
                                className={cn(
                                  "rounded-full px-2 py-0.5 text-[11px] font-medium",
                                  badge.className,
                                )}
                              >
                                {badge.label}
                              </span>
                            ) : null}
                            {improved ? (
                              <span className="rounded-full bg-successsoft px-2 py-0.5 text-[11px] font-medium text-success">
                                新修好
                              </span>
                            ) : null}
                            {regressed ? (
                              <span className="rounded-full bg-dangersoft px-2 py-0.5 text-[11px] font-medium text-danger">
                                新退化
                              </span>
                            ) : null}
                            <span className="text-[11px] text-muted tabular-nums">
                              {(res.durationMs / 1000).toFixed(1)}s
                            </span>
                          </div>
                          <p className="font-medium text-ink">{res.question}</p>
                        </div>

                        {res.status !== "passed" ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                onPromoteToMetricFromSql(res.referenceSql, res.question)
                              }
                            >
                              <BookOpen className="h-3 w-3" />
                              沉淀为指标
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={onOpenRelationModal}
                            >
                              <GitFork className="h-3 w-3" />
                              补充关联
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                onOpenExampleFromBenchmark({
                                  question: res.question,
                                  sqlText: res.referenceSql,
                                  notes: res.errorMessage ?? undefined,
                                })
                              }
                            >
                              <Code2 className="h-3 w-3" />
                              沉淀为示例
                            </Button>
                          </div>
                        ) : null}
                      </div>

                      {res.errorMessage ? (
                        <p className="rounded-md bg-dangersoft/60 px-2.5 py-1.5 text-[11px] text-danger">
                          {res.errorMessage}
                        </p>
                      ) : null}

                      <details className="text-[11px] text-muted">
                        <summary className="cursor-pointer select-none font-medium text-inksoft">
                          对比参考 SQL 与模型生成 SQL
                        </summary>
                        <div className="mt-2 grid gap-2 md:grid-cols-2">
                          <div>
                            <div className="mb-1 font-medium text-inksoft">标准参考 SQL</div>
                            <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-subtle p-2 font-mono text-ink">
                              {res.referenceSql}
                            </pre>
                          </div>
                          <div>
                            <div className="mb-1 font-medium text-inksoft">模型生成 SQL</div>
                            <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-subtle p-2 font-mono text-ink">
                              {res.generatedSql ?? "（未生成可执行 SQL）"}
                            </pre>
                          </div>
                        </div>
                      </details>
                    </div>
                  );
                })
              ) : null}
            </div>
          </div>
        )}
      </section>

      {editorModal ? (
        <BenchmarkEditorDialog
          benchmark={editorModal.item}
          saving={saveBenchmarkMutation.isPending}
          error={actionError}
          onSave={(input) =>
            saveBenchmarkMutation.mutate({
              id: editorModal.item?.id ?? null,
              input,
            })
          }
          onClose={() => {
            setEditorModal(null);
            setActionError(null);
          }}
        />
      ) : null}

      {refineTarget ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !refineMutation.isPending) {
              setRefineTarget(null);
              setActionError(null);
            }
          }}
        >
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>大白话纠偏金标口径</DialogTitle>
              <DialogDescription>
                无需修改 SQL，直接用自然语言告诉 AI 哪里不对，系统会自动重写参考 SQL 并重新查出新数字供您核对。
              </DialogDescription>
            </DialogHeader>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!refineInstruction.trim()) return;
                refineMutation.mutate({
                  id: refineTarget.id,
                  instruction: refineInstruction.trim(),
                });
              }}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <DialogBody className="space-y-3">
                <div className="rounded-md bg-subtle px-3 py-2 text-xs text-ink">
                  <div className="font-medium">{refineTarget.question}</div>
                  {refineTarget.explanation ? (
                    <div className="mt-1 text-[11px] text-muted">{refineTarget.explanation}</div>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="refine-instruction" className="text-xs font-medium text-inksoft">
                    纠偏要求 *
                  </label>
                  <Textarea
                    id="refine-instruction"
                    autoFocus
                    rows={3}
                    value={refineInstruction}
                    onChange={(e) => setRefineInstruction(e.target.value)}
                    placeholder="例如：金额字段单位是分要除以 100，并且排除测试账号（is_test = 1）"
                  />
                </div>
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setRefineTarget(null)}
                  disabled={refineMutation.isPending}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={refineMutation.isPending || !refineInstruction.trim()}
                >
                  {refineMutation.isPending ? "重写并重算中…" : "AI 修正并刷新数字"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}

      {assistModal ? (
        <ReadinessAssistDialog
          datasourceId={datasourceId}
          initialKind={assistModal.kind}
          initialTables={assistModal.tables}
          priorityTables={health?.readiness.priorityTables ?? []}
          allTables={tables}
          onEditMetricDraft={(draft) => {
            setAssistModal(null);
            onOpenMetricFromAssist(draft);
          }}
          onEditRelationDraft={(draft) => {
            setAssistModal(null);
            onOpenRelationFromAssist(draft);
          }}
          onClose={() => setAssistModal(null)}
        />
      ) : null}
    </div>
  );
}
