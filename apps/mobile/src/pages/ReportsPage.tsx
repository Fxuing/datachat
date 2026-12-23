import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Database, FileText, Menu, Search } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { listReports } from "../lib/api";
import { mobileQueryKeys } from "../lib/query";
import { formatDateTime } from "../lib/utils";
import { useMobileDrawer } from "../components/MobileDrawerShell";
import { Input } from "../components/ui/input";
import { Spinner } from "../components/ui/spinner";

export default function ReportsPage() {
  const navigate = useNavigate();
  const { openDrawer } = useMobileDrawer();
  const [q, setQ] = useState("");

  const reportsQuery = useQuery({
    queryKey: mobileQueryKeys.reports(q.trim()),
    queryFn: () => listReports({ q: q.trim() || undefined, limit: 50 }),
  });

  const reports = reportsQuery.data?.reports ?? [];

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col bg-canvas">
      <header className="shrink-0 border-b border-line bg-surface/95 backdrop-blur-md pt-safe">
        <div className="px-3.5 py-2.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={openDrawer}
                aria-label="打开侧边栏"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-ink transition hover:bg-subtle active:bg-subtle"
              >
                <Menu className="h-5 w-5" />
              </button>
              <h1 className="text-[16px] font-semibold tracking-tight text-ink">分析报告</h1>
            </div>
            {reports.length > 0 ? (
              <span className="text-[11px] tabular-nums text-muted">
                共 {reportsQuery.data?.total ?? reports.length} 份
              </span>
            ) : null}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <Input
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="搜索报告标题…"
              className="h-9 bg-subtle/60 pl-8 text-xs shadow-none"
            />
          </div>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto pb-safe">
        <div className="px-3.5 py-3 space-y-2">
        {reportsQuery.isPending ? (
          <div className="flex h-40 items-center justify-center gap-2 text-xs text-muted">
            <Spinner className="h-4 w-4 text-brand" />
            <span>正在加载报告…</span>
          </div>
        ) : reportsQuery.isError ? (
          <div
            role="alert"
            className="rounded-xl border border-danger/25 bg-dangersoft p-4 text-center text-xs text-danger"
          >
            加载报告列表失败，请稍后重试
          </div>
        ) : reports.length === 0 ? (
          <div className="flex flex-col items-center py-16 text-center text-muted">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-subtle text-muted">
              <FileText className="h-5 w-5" />
            </span>
            <p className="mt-3 text-sm font-medium text-inksoft">暂无分析报告</p>
            <p className="mt-1 text-xs">在问数对话或定时任务中生成的报告会展示在这里</p>
          </div>
        ) : (
          reports.map((report) => (
            <button
              key={report.id}
              type="button"
              onClick={() => navigate(`/reports/${report.id}`)}
              className="panel flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left transition active:bg-subtle"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-subtle text-inksoft">
                  <FileText className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-semibold text-ink">
                    {report.title}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
                    <span
                      className={
                        report.source === "scheduled"
                          ? "rounded-md bg-brandsoft px-1.5 py-0.5 font-medium text-brandtext"
                          : "rounded-md bg-subtle px-1.5 py-0.5 font-medium text-inksoft"
                      }
                    >
                      {report.source === "scheduled" ? "定时报告" : "对话报告"}
                    </span>
                    {report.datasourceName ? (
                      <span className="inline-flex items-center gap-1 truncate">
                        <Database className="h-3 w-3 shrink-0" />
                        {report.datasourceName}
                      </span>
                    ) : null}
                    <span className="tabular-nums">{formatDateTime(report.updatedAt)}</span>
                  </div>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
            </button>
          ))
        )}
        </div>
      </main>
    </div>
  );
}
