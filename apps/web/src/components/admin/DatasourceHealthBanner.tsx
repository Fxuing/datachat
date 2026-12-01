import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Play,
  ShieldAlert,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import type { DatasourceHealthOverview } from "../../lib/api";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

export interface DatasourceHealthBannerProps {
  health: DatasourceHealthOverview | undefined;
  isLoading: boolean;
  runningEval: boolean;
  generating: boolean;
  onOpenHealthTab: () => void;
  onOpenFeedbackTab: () => void;
  onGenerateCheckup: () => void;
  onRunEval: () => void;
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return `${Math.round(value * 100)}%`;
}

function gradeBadge(score: number): { label: string; className: string } {
  if (score >= 85) return { label: "优秀", className: "bg-successsoft text-success" };
  if (score >= 70) return { label: "良好", className: "bg-brandsoft text-brandtext" };
  if (score >= 50) return { label: "待完善", className: "bg-warningsoft text-warning" };
  return { label: "高风险", className: "bg-dangersoft text-danger" };
}

export function DatasourceHealthBanner({
  health,
  isLoading,
  runningEval,
  generating,
  onOpenHealthTab,
  onOpenFeedbackTab,
  onGenerateCheckup,
  onRunEval,
}: DatasourceHealthBannerProps) {
  if (isLoading && !health) {
    return (
      <div className="mb-4 rounded-xl border border-line bg-surface px-4 py-3 text-xs text-muted">
        正在加载数据源健康监测摘要…
      </div>
    );
  }

  if (!health) return null;

  const { readiness, benchmarks, latestEvalRun, latestCompletedEvalRun, previousCompletedEvalRun, runtime, staleKnowledge } =
    health;
  const badge = gradeBadge(readiness.score);
  const currentPassRate = latestCompletedEvalRun?.passRate ?? null;
  const prevPassRate = previousCompletedEvalRun?.passRate ?? null;
  const deltaPp =
    currentPassRate !== null && prevPassRate !== null
      ? Math.round((currentPassRate - prevPassRate) * 100)
      : null;

  const staleCount =
    staleKnowledge.metrics.length +
    staleKnowledge.relations.length +
    staleKnowledge.examples.length;
  const isEvaluating = runningEval || latestEvalRun?.status === "running";

  return (
    <div className="mb-5 space-y-2.5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-line bg-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted">数据就绪度体检</span>
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", badge.className)}>
              {badge.label}
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-ink">{readiness.score}</span>
            <span className="text-xs text-muted">/ 100</span>
          </div>
          <p className="mt-1 text-[11px] text-muted">
            {readiness.issues.length > 0
              ? `${readiness.issues.length} 项待优化提示`
              : "Schema 与语义覆盖良好"}
          </p>
        </div>

        <div className="rounded-xl border border-line bg-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted">在线金标准确率</span>
            {deltaPp !== null && deltaPp !== 0 ? (
              <span
                className={cn(
                  "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium",
                  deltaPp > 0 ? "bg-successsoft text-success" : "bg-dangersoft text-danger",
                )}
              >
                {deltaPp > 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                {deltaPp > 0 ? `+${deltaPp}%` : `${deltaPp}%`}
              </span>
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 text-muted" />
            )}
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-ink">
              {currentPassRate !== null ? formatPercent(currentPassRate) : "未评测"}
            </span>
            {latestCompletedEvalRun ? (
              <span className="text-xs text-muted tabular-nums">
                ({latestCompletedEvalRun.passedCases}/
                {latestCompletedEvalRun.passedCases + latestCompletedEvalRun.failedCases})
              </span>
            ) : null}
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted">
            <span>
              已核验 {benchmarks.verified} · 草稿 {benchmarks.draft}
            </span>
            {benchmarks.verified === 0 ? (
              <button
                type="button"
                onClick={onGenerateCheckup}
                disabled={generating}
                className="inline-flex items-center gap-1 font-medium text-brandtext hover:underline disabled:opacity-50"
              >
                <Sparkles className="h-3 w-3" />
                {generating ? "生成中…" : "生成体检题"}
              </button>
            ) : (
              <button
                type="button"
                onClick={onRunEval}
                disabled={isEvaluating}
                className="inline-flex items-center gap-1 font-medium text-brandtext hover:underline disabled:opacity-50"
              >
                <Play className="h-3 w-3" />
                {isEvaluating ? "评测中…" : "立即回归"}
              </button>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-line bg-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted">近 {health.range.days} 天线上顺畅度</span>
            <Activity className="h-3.5 w-3.5 text-muted" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums text-ink">
              {runtime.queries.total > 0 ? formatPercent(runtime.queries.firstPassSqlRate) : "—"}
            </span>
            <span className="text-xs text-muted">SQL 一次过率</span>
          </div>
          <p className="mt-1 text-[11px] text-muted tabular-nums">
            共 {runtime.runs.total} 轮 · 空结果率{" "}
            {runtime.queries.ok > 0 ? formatPercent(runtime.queries.emptyResultRate) : "—"} ·
            平均 {runtime.queries.avgSqlPerRun.toFixed(1)} SQL/问
          </p>
        </div>

        <div className="rounded-xl border border-line bg-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted">飞轮治理与漂移</span>
            <ShieldAlert
              className={cn(
                "h-3.5 w-3.5",
                benchmarks.drifted > 0 || staleCount > 0 ? "text-danger" : "text-muted",
              )}
            />
          </div>
          <div className="mt-1.5 flex items-baseline gap-3">
            <button
              type="button"
              onClick={onOpenFeedbackTab}
              className="text-left hover:underline"
            >
              <span className="text-2xl font-semibold tabular-nums text-ink">
                {runtime.feedback.pendingNegative}
              </span>
              <span className="ml-1 text-xs text-muted">待审差评</span>
            </button>
            {benchmarks.drifted > 0 || staleCount > 0 ? (
              <button
                type="button"
                onClick={onOpenHealthTab}
                className="text-xs font-medium text-danger hover:underline"
              >
                {benchmarks.drifted} 漂移 / {staleCount} 疑似过期
              </button>
            ) : null}
          </div>
          <p className="mt-1 text-[11px] text-muted tabular-nums">
            近 {health.range.days} 天 👍 {runtime.feedback.positive} / 👎 {runtime.feedback.negative}
          </p>
        </div>
      </div>

      {health.semanticStaleSinceLastEval && benchmarks.verified > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/35 bg-warningsoft/60 px-4 py-2 text-xs text-ink">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 text-warning" />
            语义层（指标/关联/示例）在上次评测后有更新，建议运行一次金标回归验证是否提准或误伤老题。
          </span>
          <Button size="sm" variant="outline" onClick={onRunEval} disabled={isEvaluating}>
            <Play className="h-3.5 w-3.5" />
            {isEvaluating ? "评测运行中…" : `立即回归 (${benchmarks.verified} 题)`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
