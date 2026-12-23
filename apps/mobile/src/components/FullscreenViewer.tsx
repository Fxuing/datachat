import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  Code2,
  Minus,
  Plus,
  RotateCw,
  Table2,
  X,
} from "lucide-react";
import {
  extractChartTable,
  type ChartOption,
} from "@datachat/client-core";
import { getArtifactRows } from "../lib/api";
import { mobileQueryKeys } from "../lib/query";
import { cn } from "../lib/utils";
import { MobileChart } from "./MobileChart";
import { MobileMermaid } from "./MobileMermaid";
import { Spinner } from "./ui/spinner";

export type FullscreenPayload =
  | {
      kind: "table";
      artifactId: string;
      title?: string;
      sql?: string;
    }
  | {
      kind: "chart";
      title: string;
      option: ChartOption;
    }
  | {
      kind: "mermaid";
      title?: string;
      source: string;
    };

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function FullscreenViewer({
  payload,
  onClose,
}: {
  payload: FullscreenPayload | null;
  onClose: () => void;
}) {
  const [landscape, setLandscape] = useState(false);
  const [showSql, setShowSql] = useState(false);
  const [chartTab, setChartTab] = useState<"chart" | "table">("chart");
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState(0);
  const [extraRows, setExtraRows] = useState<unknown[][]>([]);

  useEffect(() => {
    setLandscape(false);
    setShowSql(false);
    setChartTab("chart");
    setZoom(1);
    setOffset(0);
    setExtraRows([]);
  }, [payload]);

  const pageSize = 50;
  const tableId = payload?.kind === "table" ? payload.artifactId : "";
  const rowsQuery = useQuery({
    queryKey: mobileQueryKeys.artifactRows(tableId, offset),
    queryFn: () => getArtifactRows(tableId, { offset, limit: pageSize }),
    enabled: payload?.kind === "table" && Boolean(tableId),
    staleTime: 60_000,
  });

  const firstQuery = useQuery({
    queryKey: mobileQueryKeys.artifactRows(tableId, 0),
    queryFn: () => getArtifactRows(tableId, { offset: 0, limit: pageSize }),
    enabled: payload?.kind === "table" && Boolean(tableId),
    staleTime: 60_000,
  });

  useEffect(() => {
    if (offset > 0 && rowsQuery.data?.rows) {
      setExtraRows((prev) => [...prev, ...rowsQuery.data.rows]);
    }
  }, [offset, rowsQuery.data]);

  if (!payload) return null;

  const title =
    payload.kind === "table"
      ? payload.title ?? "查询结果"
      : payload.kind === "chart"
        ? payload.title || "图表"
        : payload.title ?? "示意图";

  const columns = firstQuery.data?.columns ?? [];
  const total = firstQuery.data?.total ?? 0;
  const allRows = [...(firstQuery.data?.rows ?? []), ...extraRows];
  const hasMore = allRows.length < total;
  const chartTable = payload.kind === "chart" ? extractChartTable(payload.option) : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className={cn(
        "z-[60] flex flex-col bg-surface",
        landscape ? "fixed inset-0" : "absolute inset-0",
      )}
    >
      <div
        className={cn(
          "flex h-full w-full flex-col bg-surface pt-safe pb-safe",
          landscape &&
            "fixed left-1/2 top-1/2 h-[100vw] w-[100dvh] -translate-x-1/2 -translate-y-1/2 rotate-90",
        )}
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <div className="min-w-0">
            <h2 className="truncate text-[14px] font-semibold text-ink">{title}</h2>
            {payload.kind === "table" && total > 0 ? (
              <p className="text-[11px] tabular-nums text-muted">
                已加载 {allRows.length} / {total} 行
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {payload.kind === "table" && payload.sql ? (
              <button
                type="button"
                onClick={() => setShowSql((prev) => !prev)}
                aria-label="查看 SQL"
                className={cn(
                  "flex h-8 w-8 items-center justify-center rounded-lg border transition",
                  showSql
                    ? "border-brand/30 bg-brandsoft text-brandtext"
                    : "border-line bg-subtle text-inksoft",
                )}
              >
                <Code2 className="h-3.5 w-3.5" />
              </button>
            ) : null}

            {payload.kind === "table" || payload.kind === "chart" ? (
              <button
                type="button"
                onClick={() => setLandscape((prev) => !prev)}
                aria-label={landscape ? "切换竖屏" : "横屏查看"}
                className={cn(
                  "flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition",
                  landscape
                    ? "border-brand/30 bg-brandsoft text-brandtext"
                    : "border-line bg-subtle text-inksoft",
                )}
              >
                <RotateCw className="h-3 w-3" />
                <span>{landscape ? "竖屏" : "横屏"}</span>
              </button>
            ) : null}

            {payload.kind === "chart" && chartTable ? (
              <div className="flex rounded-lg border border-line bg-subtle p-0.5">
                <button
                  type="button"
                  onClick={() => setChartTab("chart")}
                  className={cn(
                    "flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium",
                    chartTab === "chart" ? "bg-surface text-ink shadow-sm" : "text-muted",
                  )}
                >
                  <BarChart3 className="h-3 w-3" />
                  图
                </button>
                <button
                  type="button"
                  onClick={() => setChartTab("table")}
                  className={cn(
                    "flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium",
                    chartTab === "table" ? "bg-surface text-ink shadow-sm" : "text-muted",
                  )}
                >
                  <Table2 className="h-3 w-3" />
                  表
                </button>
              </div>
            ) : null}

            {payload.kind === "mermaid" ? (
              <div className="flex items-center gap-0.5 rounded-lg border border-line bg-subtle px-1 py-0.5">
                <button
                  type="button"
                  aria-label="缩小"
                  onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.2).toFixed(1))))}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-inksoft"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <span className="min-w-[36px] text-center text-[10.5px] font-medium tabular-nums text-inksoft">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  aria-label="放大"
                  onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.2).toFixed(1))))}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-inksoft"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            ) : null}

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭全屏"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-subtle hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto bg-canvas p-3">
          {payload.kind === "table" ? (
            <div className="space-y-3">
              {showSql && payload.sql ? (
                <pre className="panel overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-ink">
                  {payload.sql}
                </pre>
              ) : null}

              {firstQuery.isPending ? (
                <div className="flex h-44 items-center justify-center gap-2 text-xs text-muted">
                  <Spinner className="h-4 w-4 text-brand" />
                  <span>正在加载数据…</span>
                </div>
              ) : firstQuery.isError ? (
                <div className="rounded-xl border border-danger/25 bg-dangersoft p-4 text-xs text-danger">
                  加载结果失败，请稍后重试
                </div>
              ) : (
                <>
                  <div className="panel overflow-x-auto">
                    <table className="min-w-full border-collapse text-xs">
                      <thead className="sticky top-0 z-10 bg-subtle">
                        <tr>
                          <th className="border-b border-r border-line px-2.5 py-2 text-left font-medium text-muted">
                            #
                          </th>
                          {columns.map((col) => (
                            <th
                              key={col.name}
                              className="whitespace-nowrap border-b border-r border-line px-3 py-2 text-left font-semibold text-inksoft last:border-r-0"
                            >
                              {col.name}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {allRows.map((row, rowIndex) => (
                          <tr
                            key={rowIndex}
                            className={rowIndex % 2 === 1 ? "bg-canvas/70" : "bg-surface"}
                          >
                            <td className="border-b border-r border-line/60 px-2.5 py-2 tabular-nums text-muted">
                              {rowIndex + 1}
                            </td>
                            {columns.map((col, colIndex) => (
                              <td
                                key={col.name}
                                className={cn(
                                  "whitespace-nowrap border-b border-r border-line/60 px-3 py-2 text-inksoft last:border-r-0",
                                  col.type === "number" && "text-right font-mono tabular-nums",
                                )}
                              >
                                {formatCell(row[colIndex])}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {hasMore ? (
                    <button
                      type="button"
                      disabled={rowsQuery.isFetching}
                      onClick={() => setOffset((prev) => prev + pageSize)}
                      className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-line bg-surface text-xs font-medium text-inksoft shadow-sm active:bg-subtle disabled:opacity-60"
                    >
                      {rowsQuery.isFetching ? <Spinner className="h-3.5 w-3.5" /> : null}
                      <span className="tabular-nums">
                        加载更多（剩余 {Math.max(0, total - allRows.length)} 行）
                      </span>
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {payload.kind === "chart" ? (
            chartTab === "chart" ? (
              <div className="panel p-3">
                <MobileChart
                  option={payload.option}
                  ariaLabel={payload.title}
                  className={landscape ? "h-[calc(100vw-110px)]" : "h-[60dvh]"}
                />
              </div>
            ) : chartTable ? (
              <div className="panel overflow-x-auto">
                <table className="min-w-full border-collapse text-xs">
                  <thead className="bg-subtle">
                    <tr>
                      {chartTable.columns.map((col, idx) => (
                        <th
                          key={idx}
                          className="whitespace-nowrap border-b border-r border-line px-3 py-2 text-left font-semibold text-inksoft last:border-r-0"
                        >
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {chartTable.rows.map((row, rIdx) => (
                      <tr key={rIdx} className={rIdx % 2 === 1 ? "bg-canvas/70" : "bg-surface"}>
                        {row.map((cell, cIdx) => (
                          <td
                            key={cIdx}
                            className={cn(
                              "whitespace-nowrap border-b border-r border-line/60 px-3 py-2 text-inksoft last:border-r-0",
                              chartTable.columns[cIdx]?.numeric && "text-right font-mono tabular-nums",
                            )}
                          >
                            {formatCell(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null
          ) : null}

          {payload.kind === "mermaid" ? (
            <div className="panel flex min-h-full items-center justify-center overflow-auto p-3">
              <div
                style={{ transform: `scale(${zoom})`, transformOrigin: "top center" }}
                className="transition-transform"
              >
                <MobileMermaid source={payload.source} />
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
