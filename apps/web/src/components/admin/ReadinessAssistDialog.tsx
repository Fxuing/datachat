import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BookOpen,
  Check,
  Copy,
  GitFork,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  assistDatasourceHealth,
  createSemanticMetric,
  createSemanticRelation,
  type MetricAssistDraft,
  type ReadinessAssistKind,
  type ReadinessAssistResult,
  type ReadinessPriorityTable,
  type RelationAssistDraft,
  type SemanticMetricInput,
  type SemanticRelationInput,
  type SemanticSchemaTableOption,
} from "../../lib/api";
import { copyToClipboard } from "../../lib/clipboard";
import { describeApiError } from "../../lib/errors";
import { queryKeys } from "../../lib/query";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { PageSpinner } from "../ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

export interface ReadinessAssistDialogProps {
  datasourceId: string;
  initialKind: ReadinessAssistKind;
  initialTables?: string[];
  priorityTables: ReadinessPriorityTable[];
  allTables: SemanticSchemaTableOption[];
  onEditMetricDraft: (draft: MetricAssistDraft) => void;
  onEditRelationDraft: (draft: RelationAssistDraft) => void;
  onClose: () => void;
}

const KIND_OPTIONS: Array<{ value: ReadinessAssistKind; label: string; description: string }> = [
  {
    value: "comments",
    label: "补全表/列注释",
    description: "结合只读行采样检查缺失或含糊的表/字段注释，自动生成可核对复制的 COMMENT DDL 脚本。",
  },
  {
    value: "enum_audit",
    label: "核查枚举与注释",
    description: "采样编码/状态列与数值列的真实分布，排查注释与实际值矛盾或缺失枚举说明的问题并给出修正 DDL。",
  },
  {
    value: "metrics",
    label: "推荐指标口径",
    description: "基于核心业务表、多时间列及真实状态枚举分布，推荐 1-4 条核心业务指标口径草稿（支持一键采纳）。",
  },
  {
    value: "relations",
    label: "推荐表关联",
    description: "分析全库表结构与外键线索，发现孤岛表并推荐标准表关联（支持一键采纳）。",
  },
];

export function ReadinessAssistDialog({
  datasourceId,
  initialKind,
  initialTables,
  priorityTables,
  allTables,
  onEditMetricDraft,
  onEditRelationDraft,
  onClose,
}: ReadinessAssistDialogProps) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<ReadinessAssistKind>(initialKind);
  const [selectedTables, setSelectedTables] = useState<string[]>(
    () => (initialTables ?? []).slice(0, 5),
  );
  const [tableSearch, setTableSearch] = useState("");
  const [resultsByKind, setResultsByKind] = useState<
    Partial<Record<ReadinessAssistKind, ReadinessAssistResult>>
  >({});
  const result = resultsByKind[kind] ?? null;
  const [isRunning, setIsRunning] = useState(false);
  const [assistError, setAssistError] = useState<string | null>(null);
  const [copiedDdl, setCopiedDdl] = useState(false);
  const [adoptedKeys, setAdoptedKeys] = useState<Set<string>>(() => new Set());
  const [adoptError, setAdoptError] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);

  const cancelActiveDiagnosis = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    runSeqRef.current += 1;
    setIsRunning(false);
  };

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const startDiagnosis = async (targetKind: ReadinessAssistKind = kind) => {
    cancelActiveDiagnosis();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++runSeqRef.current;
    setIsRunning(true);
    setAssistError(null);

    try {
      const data = await assistDatasourceHealth(
        datasourceId,
        {
          kind: targetKind,
          ...(selectedTables.length > 0 ? { tables: selectedTables } : {}),
        },
        controller.signal,
      );
      if (seq !== runSeqRef.current || controller.signal.aborted) return;
      setResultsByKind((prev) => ({ ...prev, [data.kind]: data }));
      setCopiedDdl(false);
      if (selectedTables.length === 0 && data.analyzedTables.length > 0) {
        setSelectedTables(data.analyzedTables.slice(0, 5));
      }
    } catch (err) {
      if (
        seq !== runSeqRef.current ||
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      setAssistError(describeApiError(err, "AI 诊断分析失败，请稍后重试"));
    } finally {
      if (seq === runSeqRef.current) {
        abortControllerRef.current = null;
        setIsRunning(false);
      }
    }
  };

  const adoptMetricMutation = useMutation({
    mutationFn: (vars: { key: string; input: SemanticMetricInput }) =>
      createSemanticMetric(datasourceId, vars.input),
    onSuccess: (_data, vars) => {
      setAdoptError(null);
      setAdoptedKeys((prev) => new Set(prev).add(vars.key));
      void queryClient.invalidateQueries({ queryKey: queryKeys.semanticLayer(datasourceId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.datasourceHealthAll(datasourceId) });
    },
    onError: (err) => setAdoptError(describeApiError(err, "保存指标失败")),
  });

  const adoptRelationMutation = useMutation({
    mutationFn: (vars: { key: string; input: SemanticRelationInput }) =>
      createSemanticRelation(datasourceId, vars.input),
    onSuccess: (_data, vars) => {
      setAdoptError(null);
      setAdoptedKeys((prev) => new Set(prev).add(vars.key));
      void queryClient.invalidateQueries({ queryKey: queryKeys.semanticLayer(datasourceId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.datasourceHealthAll(datasourceId) });
    },
    onError: (err) => setAdoptError(describeApiError(err, "保存关联失败")),
  });

  const allTableChoices = (() => {
    const seen = new Set<string>();
    const list: Array<{ name: string; comment?: string | null; hint?: string }> = [];
    const schemaByName = new Map(allTables.map((t) => [t.name, t]));
    for (const pt of priorityTables) {
      if (seen.has(pt.name)) continue;
      seen.add(pt.name);
      list.push({
        name: pt.name,
        comment: pt.comment ?? schemaByName.get(pt.name)?.comment ?? null,
        hint: pt.missingComments > 0 ? `缺 ${pt.missingComments} 列注释` : undefined,
      });
    }
    for (const name of selectedTables) {
      if (seen.has(name)) continue;
      seen.add(name);
      list.push({
        name,
        comment: schemaByName.get(name)?.comment ?? null,
      });
    }
    for (const t of allTables) {
      if (seen.has(t.name)) continue;
      seen.add(t.name);
      list.push({ name: t.name, comment: t.comment });
    }
    return list;
  })();

  const trimmedSearch = tableSearch.trim().toLowerCase();
  const matchedChoices = trimmedSearch
    ? allTableChoices.filter(
        (choice) =>
          choice.name.toLowerCase().includes(trimmedSearch) ||
          (choice.comment?.toLowerCase().includes(trimmedSearch) ?? false),
      )
    : allTableChoices;
  const visibleChoices = trimmedSearch ? matchedChoices.slice(0, 30) : allTableChoices.slice(0, 8);
  const currentKindOption = KIND_OPTIONS.find((opt) => opt.value === kind) ?? KIND_OPTIONS[0];

  const toggleTable = (name: string) => {
    setSelectedTables((prev) => {
      if (prev.includes(name)) return prev.filter((item) => item !== name);
      if (prev.length >= 5) return [...prev.slice(1), name];
      return [...prev, name];
    });
  };

  const handleTabSwitch = (nextKind: ReadinessAssistKind) => {
    if (isRunning) {
      cancelActiveDiagnosis();
    }
    setAssistError(null);
    setCopiedDdl(false);
    setKind(nextKind);
  };

  const handleClose = () => {
    cancelActiveDiagnosis();
    onClose();
  };

  const handleCopyDdl = async () => {
    if (!result?.combinedDdl) return;
    const ok = await copyToClipboard(result.combinedDdl);
    if (ok) {
      setCopiedDdl(true);
      setTimeout(() => setCopiedDdl(false), 2000);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) handleClose(); }}>
      <DialogContent className="max-w-4xl">
        <DialogHeader className="px-5 py-3.5">
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-brand" />
            AI 就绪度诊断与完善助手
          </DialogTitle>
          <DialogDescription>
            自动通过只读采样检查真实数据与字段注释是否一致，产出可复制的 DDL 注释脚本，并推荐核心指标口径与表关联。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[72vh] space-y-4 overflow-y-auto px-5 py-4 text-xs">
          {/* Controls */}
          <div className="space-y-2.5 rounded-lg border border-line bg-subtle/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {KIND_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleTabSwitch(opt.value)}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-xs transition-colors",
                      kind === opt.value
                        ? "bg-brandsoft font-medium text-brandtext"
                        : "bg-canvas text-muted hover:bg-subtle hover:text-ink",
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {isRunning ? (
                <Button size="sm" variant="outline" onClick={cancelActiveDiagnosis}>
                  <Square className="h-3.5 w-3.5" />
                  中止诊断
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant={result ? "outline" : "primary"}
                  onClick={() => void startDiagnosis(kind)}
                >
                  {result ? (
                    <RefreshCw className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  {result ? "重新诊断" : "开始诊断"}
                </Button>
              )}
            </div>

            {allTableChoices.length > 0 ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-muted">
                    重点诊断表（已选 {selectedTables.length}/5，全库 {allTableChoices.length} 张表）
                  </span>
                  <div className="relative w-full sm:w-72">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                    <Input
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      placeholder="搜索表名或注释筛选（不选默认前5优先表）"
                      aria-label="筛选诊断表"
                      className="h-7 pl-7 pr-7 text-[11px]"
                    />
                    {tableSearch ? (
                      <button
                        type="button"
                        onClick={() => setTableSearch("")}
                        aria-label="清空筛选"
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    ) : null}
                  </div>
                </div>

                {selectedTables.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-inksoft">已选：</span>
                    {selectedTables.map((name) => (
                      <Tooltip key={name}>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => toggleTable(name)}
                            className="inline-flex max-w-[200px] items-center gap-1 rounded-full border border-brand bg-brandsoft px-2 py-0.5 text-[11px] text-brandtext"
                          >
                            <span className="truncate font-mono">{name}</span>
                            <X className="h-3 w-3 shrink-0" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="top" className="font-mono">
                          {name}
                        </TooltipContent>
                      </Tooltip>
                    ))}
                    <button
                      type="button"
                      onClick={() => setSelectedTables([])}
                      className="text-[11px] text-muted hover:text-ink"
                    >
                      清空
                    </button>
                  </div>
                ) : null}

                <div className="max-h-28 overflow-y-auto rounded-md border border-line/70 bg-canvas p-1.5">
                  {visibleChoices.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {visibleChoices.map((choice) => {
                        const active = selectedTables.includes(choice.name);
                        return (
                          <Tooltip key={choice.name}>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                onClick={() => toggleTable(choice.name)}
                                className={cn(
                                  "inline-flex max-w-[220px] items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                                  active
                                    ? "border-brand bg-brandsoft text-brandtext"
                                    : "border-line bg-subtle/40 text-inksoft hover:bg-subtle",
                                )}
                              >
                                <span className="truncate font-mono">{choice.name}</span>
                                {choice.hint ? (
                                  <span className="shrink-0 text-[10px] opacity-80">
                                    ({choice.hint})
                                  </span>
                                ) : null}
                              </button>
                            </TooltipTrigger>
                            <TooltipContent side="top">
                              {choice.comment ? `${choice.name} - ${choice.comment}` : choice.name}
                            </TooltipContent>
                          </Tooltip>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="py-1 text-center text-[11px] text-muted">
                      未找到匹配「{tableSearch.trim()}」的表
                    </p>
                  )}
                </div>

                {!trimmedSearch && allTableChoices.length > 8 ? (
                  <p className="text-[11px] text-muted">
                    仅展示前 8 张优先表，其余 {allTableChoices.length - 8} 张请通过上方搜索筛选
                  </p>
                ) : trimmedSearch && matchedChoices.length > 30 ? (
                  <p className="text-[11px] text-muted">
                    共匹配 {matchedChoices.length} 张表，仅展示前 30 张，请输入更精确关键词
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>

          {assistError ? (
            <p role="alert" className="rounded-md border border-danger/25 bg-dangersoft px-3 py-2 text-danger">
              {assistError}
            </p>
          ) : null}

          {adoptError ? (
            <p role="alert" className="rounded-md border border-danger/25 bg-dangersoft px-3 py-2 text-danger">
              {adoptError}
            </p>
          ) : null}

          {isRunning ? (
            <div className="py-10">
              <PageSpinner label="正在通过只读查询采样真实数据并生成诊断建议…（可直接切换 Tab 中止当前诊断）" />
            </div>
          ) : result ? (
            <div className="space-y-4">
              {/* Summary */}
              <div className="rounded-lg border border-line bg-surface p-3 space-y-1.5">
                <div className="font-medium text-ink">{result.summary}</div>
                {result.analyzedTables.length > 0 ? (
                  <p className="text-[11px] text-muted">
                    本次重点分析表：{result.analyzedTables.join("、")}
                  </p>
                ) : null}
                {result.priorityNotes.length > 0 ? (
                  <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-inksoft">
                    {result.priorityNotes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                ) : null}
              </div>

              {/* Enum Audit: Comment Mismatches */}
              {kind === "enum_audit" && result.commentMismatches.length > 0 ? (
                <div className="space-y-2 rounded-lg border border-danger/30 bg-dangersoft/40 p-3">
                  <div className="flex items-center gap-1.5 font-medium text-danger">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    发现 {result.commentMismatches.length} 处「字段注释与真实数据不一致」
                  </div>
                  <div className="space-y-2">
                    {result.commentMismatches.map((item, idx) => (
                      <div
                        key={`${item.table}-${item.column}-${idx}`}
                        className="rounded-md border border-danger/20 bg-canvas p-2.5 space-y-1"
                      >
                        <div className="font-mono font-medium text-ink">
                          {item.table}.{item.column}
                        </div>
                        <div className="text-[11px] text-muted">
                          原注释：{item.currentComment ?? "（空）"}
                          {item.observedValues.length > 0
                            ? ` ｜ 真实采样值：${item.observedValues.join(", ")}`
                            : ""}
                        </div>
                        <div className="text-danger">{item.issue}</div>
                        <div className="text-inksoft">建议：{item.suggestion}</div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Table & Column Comment Suggestions + Deterministic DDL (for comments & enum_audit tabs) */}
              {(kind === "comments" &&
                (result.tableSuggestions.length > 0 || result.columnSuggestions.length > 0)) ||
              (kind === "enum_audit" && result.columnSuggestions.length > 0) ? (
                <div className="space-y-2.5 rounded-lg border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-medium text-ink">
                      {kind === "enum_audit"
                        ? `编码/异常字段注释修正建议（${result.columnSuggestions.length} 个字段）`
                        : `表与字段注释建议（${result.tableSuggestions.length} 张表 / ${result.columnSuggestions.length} 个字段）`}
                    </h3>
                    {result.combinedDdl ? (
                      <Button size="sm" variant="outline" onClick={handleCopyDdl}>
                        {copiedDdl ? (
                          <Check className="h-3.5 w-3.5 text-success" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedDdl ? "已复制 DDL 脚本" : "复制全部 DDL 脚本"}
                      </Button>
                    ) : null}
                  </div>

                  {kind === "comments" && result.tableSuggestions.length > 0 ? (
                    <div className="space-y-1">
                      {result.tableSuggestions.map((item) => (
                        <div
                          key={item.table}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line/70 bg-canvas px-2.5 py-1.5"
                        >
                          <span>
                            表 <strong className="font-mono">{item.table}</strong>：
                            <span className="text-muted">
                              {item.currentComment ?? "无注释"} →{" "}
                            </span>
                            <span className="font-medium text-ink">{item.suggestedComment}</span>
                          </span>
                          <span className="text-[11px] text-muted">{item.reason}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {result.columnSuggestions.length > 0 ? (
                    <div className="overflow-x-auto rounded-md border border-line bg-canvas">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-line bg-subtle/70">
                            <th className="px-2.5 py-1.5 font-medium text-inksoft">字段</th>
                            <th className="px-2.5 py-1.5 font-medium text-inksoft">原注释</th>
                            <th className="px-2.5 py-1.5 font-medium text-inksoft">真实采样值</th>
                            <th className="px-2.5 py-1.5 font-medium text-inksoft">AI 建议注释</th>
                          </tr>
                        </thead>
                        <tbody>
                          {result.columnSuggestions.map((col) => (
                            <tr
                              key={`${col.table}.${col.column}`}
                              className="border-b border-line/60 last:border-b-0"
                            >
                              <td className="px-2.5 py-1.5 font-mono text-[11px] text-ink">
                                {col.table}.{col.column}
                                <span className="ml-1 text-muted">({col.columnType})</span>
                              </td>
                              <td className="px-2.5 py-1.5 text-[11px] text-muted">
                                {col.currentComment ?? "—"}
                              </td>
                              <td className="max-w-[180px] truncate px-2.5 py-1.5 font-mono text-[11px] text-inksoft">
                                {col.observedSample.length > 0
                                  ? col.observedSample.join(", ")
                                  : "—"}
                              </td>
                              <td className="px-2.5 py-1.5 text-[11px] text-ink">
                                <div className="font-medium">{col.suggestedComment}</div>
                                <div className="text-muted">{col.reason}</div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}

                  {result.combinedDdl ? (
                    <pre className="max-h-56 overflow-auto rounded-md border border-line bg-subtle/60 p-3 font-mono text-[11px] leading-relaxed text-ink whitespace-pre-wrap">
                      {result.combinedDdl}
                    </pre>
                  ) : null}
                </div>
              ) : kind === "comments" ? (
                <div className="rounded-lg border border-dashed border-line bg-canvas p-4 text-center text-muted">
                  当前选中表的表名与字段注释已较完整，可选择其他表后点击「重新诊断」。
                </div>
              ) : kind === "enum_audit" && result.commentMismatches.length === 0 ? (
                <div className="rounded-lg border border-dashed border-line bg-canvas p-4 text-center text-muted">
                  当前采样编码/状态字段未发现注释与真实数据矛盾或缺失枚举说明。
                </div>
              ) : null}

              {/* Metric Drafts */}
              {kind === "metrics" ? (
                result.metricDrafts.length > 0 ? (
                  <div className="space-y-2 rounded-lg border border-line bg-surface p-3">
                    <h3 className="flex items-center gap-1.5 font-medium text-ink">
                      <BookOpen className="h-3.5 w-3.5 text-brand" />
                      推荐业务指标口径（可一键采纳进语义层飞轮）
                    </h3>
                    <div className="space-y-2">
                      {result.metricDrafts.map((draft, idx) => {
                        const key = `metric:${draft.name}:${idx}`;
                        const adopted = adoptedKeys.has(key);
                        return (
                          <div
                            key={key}
                            className="rounded-md border border-line/70 bg-canvas p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-medium text-ink">{draft.name}</span>
                                  {draft.unit ? (
                                    <span className="rounded bg-subtle px-1.5 py-0.5 text-[10px] text-muted">
                                      单位：{draft.unit}
                                    </span>
                                  ) : null}
                                  {draft.tableName ? (
                                    <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[10px] text-inksoft">
                                      {draft.tableName}
                                    </span>
                                  ) : null}
                                </div>
                                <p className="mt-1 font-mono text-[11px] text-inksoft">
                                  公式：{draft.sqlExpression}
                                </p>
                                {draft.defaultFilters.length > 0 ? (
                                  <p className="font-mono text-[11px] text-muted">
                                    默认过滤：{draft.defaultFilters.join(" AND ")}
                                  </p>
                                ) : null}
                                {draft.timeColumn ? (
                                  <p className="text-[11px] text-muted">
                                    统计时间列：{draft.timeColumn}
                                  </p>
                                ) : null}
                                <p className="text-[11px] text-muted">{draft.reason}</p>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => onEditMetricDraft(draft)}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                  编辑后保存
                                </Button>
                                <Button
                                  size="sm"
                                  disabled={adopted || adoptMetricMutation.isPending}
                                  onClick={() =>
                                    adoptMetricMutation.mutate({
                                      key,
                                      input: {
                                        name: draft.name,
                                        synonyms: draft.synonyms,
                                        description: draft.description,
                                        sqlExpression: draft.sqlExpression,
                                        tableName: draft.tableName,
                                        defaultFilters: draft.defaultFilters,
                                        timeColumn: draft.timeColumn,
                                        unit: draft.unit,
                                      },
                                    })
                                  }
                                >
                                  <Check className="h-3.5 w-3.5" />
                                  {adopted ? "已采纳" : "一键采纳"}
                                </Button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-line bg-canvas p-4 text-center text-muted">
                    暂未发现急需补充的新业务指标口径，可切换重点诊断表后点击「重新诊断」。
                  </div>
                )
              ) : null}

              {/* Relation Drafts */}
              {kind === "relations" ? (
                result.relationDrafts.length > 0 ? (
                  <div className="space-y-2 rounded-lg border border-line bg-surface p-3">
                    <h3 className="flex items-center gap-1.5 font-medium text-ink">
                      <GitFork className="h-3.5 w-3.5 text-brand" />
                      推荐标准表关联
                    </h3>
                    <div className="space-y-2">
                      {result.relationDrafts.map((draft, idx) => {
                        const key = `rel:${draft.leftTable}.${draft.leftColumn}->${draft.rightTable}.${draft.rightColumn}:${idx}`;
                        const adopted = adoptedKeys.has(key);
                        return (
                          <div
                            key={key}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line/70 bg-canvas p-2.5"
                          >
                            <div className="space-y-0.5">
                              <div className="font-mono text-ink">
                                {draft.leftTable}.{draft.leftColumn}{" "}
                                <span className="text-brandtext">
                                  {draft.joinType.toUpperCase()} JOIN
                                </span>{" "}
                                {draft.rightTable}.{draft.rightColumn}
                              </div>
                              <div className="text-[11px] text-muted">
                                {draft.description ?? draft.reason}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => onEditRelationDraft(draft)}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                                编辑后保存
                              </Button>
                              <Button
                                size="sm"
                                disabled={adopted || adoptRelationMutation.isPending}
                                onClick={() =>
                                  adoptRelationMutation.mutate({
                                    key,
                                    input: {
                                      leftTable: draft.leftTable,
                                      leftColumn: draft.leftColumn,
                                      rightTable: draft.rightTable,
                                      rightColumn: draft.rightColumn,
                                      joinType: draft.joinType,
                                      description: draft.description,
                                    },
                                  })
                                }
                              >
                                <Check className="h-3.5 w-3.5" />
                                {adopted ? "已采纳" : "一键采纳"}
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-line bg-canvas p-4 text-center text-muted">
                    当前表结构外键与已配置关联已较完整，暂未发现明显遗漏的关联路径。
                  </div>
                )
              ) : null}
            </div>
          ) : (
            <div className="space-y-2 rounded-lg border border-dashed border-line bg-surface p-6 text-center">
              <div className="font-medium text-ink">{currentKindOption?.label}</div>
              <p className="mx-auto max-w-xl text-muted">{currentKindOption?.description}</p>
              <p className="text-[11px] text-inksoft">
                {selectedTables.length > 0
                  ? `已指定重点表（${selectedTables.length} 张）：${selectedTables.join("、")}。点击右上方「开始诊断」开始采样分析。`
                  : "未指定重点表时默认按优先级分析前 5 张核心表，点击右上方「开始诊断」即可开始。"}
              </p>
            </div>
          )}
        </div>

        <DialogFooter className="px-5 py-3">
          <Button variant="outline" size="sm" onClick={handleClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
