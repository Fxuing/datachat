import { useState } from "react";
import type { SqlExample, SqlExampleInput, SqlExampleSource } from "../../lib/api";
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
import { Textarea } from "../ui/textarea";

export interface SqlExamplePrefill {
  question: string;
  sqlText: string;
  notes?: string;
  source?: SqlExampleSource;
  sourceRunId?: string;
}

export interface SqlExampleDialogProps {
  example: SqlExample | null;
  prefill?: SqlExamplePrefill | null;
  saving: boolean;
  error: string | null;
  onSave: (input: SqlExampleInput) => void;
  onClose: () => void;
}

export function SqlExampleDialog({
  example,
  prefill,
  saving,
  error,
  onSave,
  onClose,
}: SqlExampleDialogProps) {
  const initialQuestion = example?.question ?? prefill?.question ?? "";
  const initialSqlText = example?.sqlText ?? prefill?.sqlText ?? "";
  const initialNotes = example?.notes ?? prefill?.notes ?? "";

  const [question, setQuestion] = useState(initialQuestion);
  const [sqlText, setSqlText] = useState(initialSqlText);
  const [notes, setNotes] = useState(initialNotes);
  const [alsoAddBenchmark, setAlsoAddBenchmark] = useState(false);
  const [benchmarkQuestion, setBenchmarkQuestion] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const isDirty =
    question !== initialQuestion ||
    sqlText !== initialSqlText ||
    notes !== initialNotes ||
    alsoAddBenchmark ||
    benchmarkQuestion.length > 0;

  const requestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const isPromoting = !example && Boolean(prefill?.sourceRunId);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!question.trim()) {
      setLocalError("请输入对应的业务提问。");
      return;
    }
    if (!sqlText.trim()) {
      setLocalError("请输入经过验证的只读 SQL。");
      return;
    }
    setLocalError(null);
    onSave({
      question: question.trim(),
      sqlText: sqlText.trim(),
      notes: notes.trim() || null,
      ...(!example && prefill?.source ? { source: prefill.source } : {}),
      ...(!example && prefill?.sourceRunId ? { sourceRunId: prefill.sourceRunId } : {}),
      ...(!example && alsoAddBenchmark
        ? {
            alsoAddBenchmark: true,
            ...(benchmarkQuestion.trim() ? { benchmarkQuestion: benchmarkQuestion.trim() } : {}),
          }
        : {}),
    });
  };

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open) requestClose(); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {example ? "编辑 SQL 示例" : isPromoting ? "沉淀为验证 SQL 示例" : "新建 SQL 示例"}
            </DialogTitle>
            <DialogDescription>
              系统会在保存前校验 SQL 是否为安全的只读查询；后续遇到相似提问时会自动召回作为 Few-Shot 参考。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DialogBody className="space-y-3.5">
              {localError || error ? (
                <p role="alert" className="rounded-md border border-danger/25 bg-dangersoft px-3 py-2 text-xs text-danger">
                  {localError ?? error}
                </p>
              ) : null}

              <div className="space-y-1.5">
                <label htmlFor="ex-question" className="text-xs font-medium text-inksoft">
                  典型业务提问 *
                </label>
                <Input
                  id="ex-question"
                  autoFocus
                  value={question}
                  maxLength={500}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="例如：按城市统计最近 30 天已支付订单的复购客户数"
                />
              </div>

            <div className="space-y-1.5">
              <label htmlFor="ex-sql" className="text-xs font-medium text-inksoft">
                标准只读 SQL *
              </label>
              <Textarea
                id="ex-sql"
                rows={7}
                value={sqlText}
                onChange={(e) => setSqlText(e.target.value)}
                className="font-mono text-xs"
                placeholder="SELECT c.city, COUNT(*) AS buyers FROM orders o JOIN customers c ON o.customer_id = c.id WHERE o.status = 'paid' GROUP BY c.city LIMIT 50"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ex-notes" className="text-xs font-medium text-inksoft">
                口径 / 避坑说明（可选）
              </label>
              <Textarea
                id="ex-notes"
                rows={2}
                value={notes}
                maxLength={500}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="例如：复购客户需按 HAVING COUNT(*) >= 2 过滤，且排除取消单。"
              />
            </div>

            {!example ? (
              <div className="space-y-2 rounded-lg border border-line bg-subtle/50 p-3">
                <label className="flex items-start gap-2 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={alsoAddBenchmark}
                    onChange={(e) => setAlsoAddBenchmark(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="font-medium">同步加入本数据源金标回归集</span>
                    <span className="block text-[11px] text-muted">
                      防复发机制：在线回归评测该金标时会自动屏蔽本示例，验证模型是否真正学会了口径而非抄原题。
                    </span>
                  </span>
                </label>
                {alsoAddBenchmark ? (
                  <div className="space-y-1 pl-5">
                    <label htmlFor="ex-bm-question" className="text-[11px] font-medium text-inksoft">
                      回归考题问法（可选，留空则由 AI 自动换种等价问法）
                    </label>
                    <Input
                      id="ex-bm-question"
                      value={benchmarkQuestion}
                      maxLength={500}
                      onChange={(e) => setBenchmarkQuestion(e.target.value)}
                      placeholder="例如：各城市近一个月已付款的复购买家分别有多少人？"
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
            </DialogBody>

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={requestClose} disabled={saving}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? "校验并保存中…" : "校验并保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {confirmDiscard ? (
        <ConfirmDialog
          title="放弃未保存的修改？"
          description="当前编辑的 SQL 示例内容尚未保存，关闭后将丢失。"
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
