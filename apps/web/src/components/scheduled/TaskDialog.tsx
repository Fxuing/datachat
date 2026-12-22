import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DatasourceSummary, ScheduledTaskInput, ScheduledTaskSummary } from "../../lib/api";
import { listModels } from "../../lib/api";
import { queryKeys } from "../../lib/query";
import { ConfirmDialog } from "../admin/ConfirmDialog";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { TimePicker } from "../ui/time-picker";

type Frequency = "daily" | "weekly" | "monthly" | "custom";

interface TaskDialogProps {
  open: boolean;
  task: ScheduledTaskSummary | null;
  datasources: DatasourceSummary[];
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (input: ScheduledTaskInput) => void;
}

function inferFrequency(cron: string): Frequency {
  const parts = cron.split(" ");
  if (parts.length < 5) return "custom";
  const [, , day, month, weekday] = parts;
  if (month === "*" && weekday === "*" && day === "*") return "daily";
  if (month === "*" && weekday === "1" && day === "*") return "weekly";
  if (month === "*" && weekday === "*" && day === "1") return "monthly";
  return "custom";
}

function timeFromCron(cron: string): string {
  const [minute, hour] = cron.split(" ");
  if (minute === undefined || hour === undefined) return "09:00";
  return `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
}

function buildCron(frequency: Frequency, time: string, custom: string): string {
  if (frequency === "custom") return custom.trim();
  const [hour, minute] = time.split(":");
  if (hour === undefined || minute === undefined) return custom.trim();
  if (frequency === "daily") return `${Number(minute)} ${Number(hour)} * * *`;
  if (frequency === "weekly") return `${Number(minute)} ${Number(hour)} * * 1`;
  return `${Number(minute)} ${Number(hour)} 1 * *`;
}

export function TaskDialog({
  open,
  task,
  datasources,
  saving,
  error,
  onClose,
  onSave,
}: TaskDialogProps) {
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [datasourceId, setDatasourceId] = useState("");
  const [frequency, setFrequency] = useState<Frequency>("daily");
  const [time, setTime] = useState("09:00");
  const [customCron, setCustomCron] = useState("0 9 * * *");
  const [timezone, setTimezone] = useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai",
  );
  const [modelId, setModelId] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const modelsQuery = useQuery({ queryKey: queryKeys.models, queryFn: listModels, enabled: open });

  const defaultTimezone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai",
    [],
  );

  const initialName = task?.name ?? "";
  const initialPrompt = task?.prompt ?? "";
  const initialDatasourceId = task?.datasourceId ?? datasources[0]?.id ?? "";
  const initialFrequency: Frequency = task ? inferFrequency(task.cronExpression) : "daily";
  const initialTime = task ? timeFromCron(task.cronExpression) : "09:00";
  const initialCustomCron = task?.cronExpression ?? "0 9 * * *";
  const initialTimezone = task?.timezone ?? defaultTimezone;
  const initialModelId = task?.modelId ?? "";
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setPrompt(initialPrompt);
    setDatasourceId(initialDatasourceId);
    setFrequency(initialFrequency);
    setTime(initialTime);
    setCustomCron(initialCustomCron);
    setTimezone(initialTimezone);
    setModelId(initialModelId);
    setLocalError(null);
    setConfirmDiscard(false);
  }, [
    open,
    initialName,
    initialPrompt,
    initialDatasourceId,
    initialFrequency,
    initialTime,
    initialCustomCron,
    initialTimezone,
    initialModelId,
  ]);

  const isDirty =
    name !== initialName ||
    prompt !== initialPrompt ||
    datasourceId !== initialDatasourceId ||
    frequency !== initialFrequency ||
    time !== initialTime ||
    customCron !== initialCustomCron ||
    timezone !== initialTimezone ||
    modelId !== initialModelId;

  const requestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const submit = () => {
    if (!name.trim() || !prompt.trim() || !datasourceId) {
      setLocalError("请填写名称、问题并选择数据源");
      return;
    }
    const cron = buildCron(frequency, time, customCron);
    if (cron.split(" ").length !== 5) {
      setLocalError("cron 必须是 5 段表达式，例如 0 9 * * *");
      return;
    }
    setLocalError(null);
    onSave({
      name: name.trim(),
      prompt: prompt.trim(),
      datasourceId,
      cronExpression: cron,
      timezone: timezone.trim(),
      modelId: modelId || null,
    });
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(value) => { if (!value) requestClose(); }}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{task ? "编辑定时任务" : "新建定时任务"}</DialogTitle>
            <DialogDescription>自动执行问题并生成报告，结果发送到站内信。</DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-3">
            <label className="block">
              <span className="mb-1 block text-[12px] font-medium text-ink">名称</span>
              <Input
                autoFocus
                value={name}
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
              />
            </label>

          <div className="block">
            <span className="mb-1 block text-[12px] font-medium text-ink">数据源</span>
            <Select value={datasourceId || undefined} onValueChange={setDatasourceId}>
              <SelectTrigger aria-label="数据源" className="h-9 text-[13px]">
                <SelectValue placeholder="请选择数据源" />
              </SelectTrigger>
              <SelectContent>
                {datasources.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name} · {item.type}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-ink">问题</span>
            <Textarea
              className="min-h-20 resize-y text-[13px]"
              value={prompt}
              maxLength={1000}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="例如：统计昨天的订单量和金额"
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="block">
              <span className="mb-1 block text-[12px] font-medium text-ink">频率</span>
              <Select
                value={frequency}
                onValueChange={(value) => setFrequency(value as Frequency)}
              >
                <SelectTrigger aria-label="频率" className="h-9 text-[13px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily">每天</SelectItem>
                  <SelectItem value="weekly">每周一</SelectItem>
                  <SelectItem value="monthly">每月 1 日</SelectItem>
                  <SelectItem value="custom">自定义 cron</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {frequency === "custom" ? (
              <label className="block">
                <span className="mb-1 block text-[12px] font-medium text-ink">cron</span>
                <Input
                  value={customCron}
                  onChange={(event) => setCustomCron(event.target.value)}
                  placeholder="0 9 * * *"
                />
              </label>
            ) : (
              <div className="block">
                <span className="mb-1 block text-[12px] font-medium text-ink">时间</span>
                <TimePicker ariaLabel="时间" value={time} onChange={setTime} />
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[12px] font-medium text-ink">时区</span>
              <Input value={timezone} onChange={(event) => setTimezone(event.target.value)} />
            </label>
            <div className="block">
              <span className="mb-1 block text-[12px] font-medium text-ink">模型</span>
              <Select
                value={modelId || "__default__"}
                onValueChange={(value) => setModelId(value === "__default__" ? "" : value)}
              >
                <SelectTrigger aria-label="模型" className="h-9 text-[13px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__default__">跟随系统默认</SelectItem>
                  {(modelsQuery.data?.models ?? []).map((model) => (
                    <SelectItem key={model.id} value={model.id}>
                      {model.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {localError || error ? (
            <p className="rounded-lg border border-danger/20 bg-danger/5 px-3 py-2 text-[12px] text-danger">
              {localError ?? error}
            </p>
          ) : null}
          </DialogBody>

          <DialogFooter>
            <Button variant="ghost" disabled={saving} onClick={requestClose}>
              取消
            </Button>
            <Button disabled={saving} onClick={submit}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {confirmDiscard ? (
        <ConfirmDialog
          title="放弃未保存的修改？"
          description="当前编辑的定时任务内容尚未保存，关闭后将丢失。"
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
