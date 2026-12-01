import { useEffect, useRef, useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";
import type { ChatCodeAnalysis, ChatResult } from "../../lib/api";
import { copyToClipboard } from "../../lib/clipboard";
import { cn } from "../../lib/utils";
import { ImageCard } from "./ImageCard";
import { ResultCard } from "./ResultCard";

const STATUS_LABELS: Record<ChatCodeAnalysis["status"], string> = {
  ok: "已执行",
  error: "执行失败",
  timeout: "已超时",
  rejected: "已拒绝",
};

export interface CodeAnalysisImageItem {
  artifactId: string;
  title: string;
}

export function CodeAnalysisCard({
  analysis,
  result,
  images = [],
  onCreateReport,
  creatingReport,
  canExport = true,
  flat = false,
}: {
  analysis: ChatCodeAnalysis;
  result?: ChatResult;
  images?: CodeAnalysisImageItem[];
  onCreateReport?: (artifactId: string) => void;
  creatingReport?: boolean;
  canExport?: boolean;
  flat?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const codeText = analysis.code ?? "";
  const copy = async () => {
    if (!codeText || !(await copyToClipboard(codeText))) return;
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1_500);
  };

  const modeLabel = analysis.mode === "skill_script" ? "技能脚本" : "PYTHON";
  const headerTitle =
    analysis.title ||
    (analysis.skill && analysis.script ? `${analysis.skill} / ${analysis.script}` : undefined);

  const summaryText =
    analysis.summary !== undefined
      ? typeof analysis.summary === "string"
        ? analysis.summary
        : JSON.stringify(analysis.summary, null, 2)
      : "";

  return (
    <div
      className={cn(
        "overflow-hidden bg-surface",
        !flat && "rounded-md border border-line",
      )}
    >
      <div className="overflow-hidden bg-[#0b0e14]">
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-3 py-1.5">
          <span className="text-[11px] font-medium uppercase tracking-[0.12em] text-white/60">
            {modeLabel}
          </span>
          <span
            className={cn(
              "rounded px-1.5 py-0.5 text-[10px]",
              analysis.status === "ok"
                ? "bg-emerald-400/10 text-emerald-300 ring-1 ring-inset ring-emerald-400/20"
                : analysis.status === "rejected" || analysis.status === "timeout"
                  ? "bg-amber-400/10 text-amber-300 ring-1 ring-inset ring-amber-400/20"
                  : "bg-red-400/10 text-red-300 ring-1 ring-inset ring-red-400/20",
            )}
          >
            {STATUS_LABELS[analysis.status]}
          </span>
          {headerTitle ? (
            <span className="min-w-0 truncate text-[11px] text-white/75">{headerTitle}</span>
          ) : null}
          {analysis.inputArtifactIds.length > 0 ? (
            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/60">
              输入 {analysis.inputArtifactIds.length} 份
            </span>
          ) : null}
          {codeText ? (
            <button
              type="button"
              onClick={() => void copy()}
              className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-white/55 transition-colors hover:bg-white/10 hover:text-white"
              aria-label={copied ? "已复制代码" : "复制代码"}
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "已复制" : "复制"}
            </button>
          ) : null}
        </div>
        {codeText ? (
          <pre className="max-h-64 overflow-auto px-3 py-2 text-[11px] leading-relaxed text-neutral-100/90">
            {codeText}
          </pre>
        ) : null}
      </div>

      {analysis.error ? (
        <div className="border-t border-line bg-dangersoft px-3 py-2 text-xs text-danger">
          {analysis.error}
        </div>
      ) : null}

      {summaryText ? (
        <div className="border-t border-line bg-subtle/60 px-3 py-2">
          <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted">
            输出摘要
          </div>
          <pre className="max-h-40 overflow-auto text-[11px] leading-relaxed text-inksoft">
            {summaryText}
          </pre>
        </div>
      ) : null}

      {analysis.stdout || analysis.stderr ? (
        <div className="border-t border-line bg-subtle/40 px-3 py-2">
          <div className="mb-1 flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-muted">
            <Terminal className="h-3 w-3" />
            控制台输出
          </div>
          {analysis.stdout ? (
            <pre className="max-h-36 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-inksoft">
              {analysis.stdout}
            </pre>
          ) : null}
          {analysis.stderr ? (
            <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-danger">
              {analysis.stderr}
            </pre>
          ) : null}
        </div>
      ) : null}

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

      {images.length > 0 ? (
        <div className="flex flex-col gap-2 border-t border-line p-2">
          {images.map((img) => (
            <ImageCard
              key={img.artifactId}
              artifactId={img.artifactId}
              title={img.title}
              compact
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
