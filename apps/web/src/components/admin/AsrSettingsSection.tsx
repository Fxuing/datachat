import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Keyboard, PlugZap, RotateCcw, Save } from "lucide-react";
import {
  DEFAULT_ASR_HOTKEY,
  formatAsrHotkey,
  keyboardEventToAsrHotkey,
} from "@datachat/shared";
import { ConfirmDialog } from "./ConfirmDialog";
import { Button } from "../ui/button";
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
import {
  getAdminAsr,
  resetAdminAsr,
  testAdminAsr,
  updateAdminAsr,
  type AdminAsrConfig,
  type AdminAsrTestResult,
  type AsrMode,
} from "../../lib/api";
import { describeApiError } from "../../lib/errors";
import { queryKeys } from "../../lib/query";

interface Draft {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  clearApiKey: boolean;
  model: string;
  language: string;
  prompt: string;
  hotkey: string;
  mode: AsrMode;
}

function isMacPlatform(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /mac/i.test(navigator.platform || navigator.userAgent)
  );
}

function toDraft(asr: AdminAsrConfig): Draft {
  return {
    enabled: asr.enabled,
    baseUrl: asr.baseUrl,
    apiKey: "",
    clearApiKey: false,
    model: asr.model,
    language: asr.language,
    prompt: asr.prompt,
    hotkey: asr.hotkey,
    mode: asr.mode,
  };
}

function previewEndpoint(baseUrl: string, mode: AsrMode): string {
  let normalized = baseUrl.trim().replace(/\/+$/, "");
  if (mode === "realtime") {
    if (!normalized) return "ws://localhost:8000/v1/realtime";
    if (normalized.endsWith("/audio/transcriptions")) {
      normalized = normalized.slice(0, -"/audio/transcriptions".length);
    }
    if (!normalized.endsWith("/realtime")) {
      normalized = `${normalized}/realtime`;
    }
    if (normalized.startsWith("https://")) return `wss://${normalized.slice("https://".length)}`;
    if (normalized.startsWith("http://")) return `ws://${normalized.slice("http://".length)}`;
    return normalized;
  }
  if (!normalized) return "http://localhost:8000/v1/audio/transcriptions";
  return normalized.endsWith("/audio/transcriptions")
    ? normalized
    : `${normalized}/audio/transcriptions`;
}

const ASR_MODEL_HINT_RE = /asr|whisper|sensevoice|paraformer|audio|speech|transcri|voice/i;
const MAX_SUGGESTED_MODELS = 6;

function pickSuggestedModels(models: string[]): string[] {
  const asrLike = models.filter((id) => ASR_MODEL_HINT_RE.test(id));
  if (asrLike.length > 0) return asrLike.slice(0, MAX_SUGGESTED_MODELS);
  return models.slice(0, MAX_SUGGESTED_MODELS);
}

export function AsrSettingsSection() {
  const queryClient = useQueryClient();
  const asrQuery = useQuery({
    queryKey: queryKeys.adminAsr,
    queryFn: getAdminAsr,
  });

  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<AdminAsrTestResult | null>(null);
  const [showAllModels, setShowAllModels] = useState(false);
  const [capturingHotkey, setCapturingHotkey] = useState(false);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const isMac = isMacPlatform();

  useEffect(() => {
    if (asrQuery.data && draft === null) {
      setDraft(toDraft(asrQuery.data.asr));
    }
  }, [asrQuery.data, draft]);

  useEffect(() => {
    if (!capturingHotkey) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === "Escape") {
        setCapturingHotkey(false);
        setHotkeyError(null);
        return;
      }
      const parsed = keyboardEventToAsrHotkey(event);
      if (!parsed.ok) {
        if (!parsed.ignore) {
          setHotkeyError(parsed.message);
        }
        return;
      }
      setCapturingHotkey(false);
      setHotkeyError(null);
      setNotice(null);
      setError(null);
      setDraft((current) => (current ? { ...current, hotkey: parsed.canonical } : current));
    };
    const onBlur = () => setCapturingHotkey(false);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [capturingHotkey]);

  const invalidate = (next: { asr: AdminAsrConfig }) => {
    setDraft(toDraft(next.asr));
    queryClient.setQueryData(queryKeys.adminAsr, next);
    void queryClient.invalidateQueries({ queryKey: queryKeys.asrConfig });
  };

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!draft) throw new Error("draft missing");
      const trimmedBaseUrl = draft.baseUrl.trim();
      const trimmedModel = draft.model.trim();
      return updateAdminAsr({
        enabled: draft.enabled,
        baseUrl: trimmedBaseUrl || null,
        ...(draft.clearApiKey
          ? { apiKey: null }
          : draft.apiKey.trim()
            ? { apiKey: draft.apiKey.trim() }
            : {}),
        model: trimmedModel || null,
        language: draft.language.trim() || null,
        prompt: draft.prompt.trim() || null,
        hotkey: draft.hotkey,
        mode: draft.mode,
      });
    },
    onSuccess: (data) => {
      invalidate(data);
      setError(null);
      setNotice("语音识别设置已保存");
    },
    onError: (mutationError) => {
      setNotice(null);
      setError(describeApiError(mutationError, "保存失败，请稍后重试"));
    },
  });

  const resetMutation = useMutation({
    mutationFn: resetAdminAsr,
    onSuccess: (data) => {
      setConfirmReset(false);
      setTestResult(null);
      invalidate(data);
      setError(null);
      setNotice("已恢复环境变量默认配置");
    },
    onError: (mutationError) => {
      setConfirmReset(false);
      setNotice(null);
      setError(describeApiError(mutationError, "恢复默认失败，请稍后重试"));
    },
  });

  const testMutation = useMutation({
    mutationFn: () => {
      if (!draft) throw new Error("draft missing");
      return testAdminAsr({
        baseUrl: draft.baseUrl.trim() || undefined,
        apiKey: draft.apiKey.trim() || undefined,
        useStoredKey: !draft.clearApiKey,
        model: draft.model.trim() || undefined,
        mode: draft.mode,
      });
    },
    onSuccess: (data) => {
      setError(null);
      setNotice(null);
      setShowAllModels(false);
      setTestResult(data);
    },
    onError: (mutationError) => {
      setTestResult(null);
      setShowAllModels(false);
      setNotice(null);
      setError(describeApiError(mutationError, "连接测试失败"));
    },
  });

  const stored = asrQuery.data?.asr;
  const busy = saveMutation.isPending || resetMutation.isPending || testMutation.isPending;
  const suggestedModels = useMemo(
    () => (testResult ? pickSuggestedModels(testResult.models) : []),
    [testResult],
  );

  if (asrQuery.isPending) return <PageSpinner />;
  if (asrQuery.isError || !draft || !stored) {
    return (
      <div className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-xs text-danger">
        <p role="alert">{describeApiError(asrQuery.error, "加载语音识别设置失败")}</p>
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          onClick={() => void asrQuery.refetch()}
        >
          重试
        </Button>
      </div>
    );
  }

  const update = (patch: Partial<Draft>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current));
    setNotice(null);
    setError(null);
    setTestResult(null);
    setShowAllModels(false);
  };

  const submit = () => {
    if (busy) return;
    const trimmedUrl = draft.baseUrl.trim();
    if (trimmedUrl && !/^https?:\/\/\S+$/i.test(trimmedUrl)) {
      setError("服务地址必须以 http:// 或 https:// 开头");
      return;
    }
    if (draft.enabled && !trimmedUrl) {
      setError("启用语音输入前请填写有效的服务地址");
      return;
    }
    setError(null);
    saveMutation.mutate();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="max-w-xl text-xs text-muted">
          对接遵循 OpenAI 规范的语音转写接口（POST /audio/transcriptions），支持 vLLM 部署的
          qwen3-asr-1.7b 及其他兼容服务。
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={busy}
          onClick={() => setConfirmReset(true)}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          恢复默认
        </Button>
      </div>

      {notice ? (
        <p
          role="status"
          className="rounded-md border border-success/20 bg-successsoft px-3 py-2 text-xs text-success"
        >
          {notice}
        </p>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-xs text-danger"
        >
          {error}
        </p>
      ) : null}

      {testResult ? (
        <div
          role="status"
          className={`space-y-2 rounded-md border px-3 py-2 text-xs ${
            testResult.modelFound === false
              ? "border-warning/30 bg-warningsoft/70 text-ink"
              : "border-success/20 bg-successsoft text-success"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">
              {testResult.modelFound === false
                ? `服务连通，但未找到模型「${draft.model.trim() || stored.model}」`
                : testResult.modelFound === true
                  ? `连接成功，已匹配模型「${draft.model.trim() || stored.model}」`
                  : "连接成功"}
              {testResult.models.length > 0 ? (
                <span className="ml-1.5 font-normal opacity-80">
                  （共 {testResult.models.length} 个模型）
                </span>
              ) : null}
            </p>
            {testResult.models.length > 0 ? (
              <button
                type="button"
                className="inline-flex items-center gap-0.5 text-[11px] font-medium opacity-85 hover:opacity-100 hover:underline"
                onClick={() => setShowAllModels((open) => !open)}
              >
                {showAllModels ? "收起模型列表" : `查看全部 ${testResult.models.length} 个`}
                {showAllModels ? (
                  <ChevronUp className="h-3 w-3" />
                ) : (
                  <ChevronDown className="h-3 w-3" />
                )}
              </button>
            ) : null}
          </div>

          <p className="truncate font-mono text-[11px] opacity-80">{testResult.endpoint}</p>

          {testResult.modelFound === false && suggestedModels.length > 0 && !showAllModels ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-[11px] text-muted">推荐模型（点击填入）：</span>
              {suggestedModels.map((modelId) => (
                <button
                  key={modelId}
                  type="button"
                  className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[11px] text-ink hover:border-brand/50 hover:text-brandtext"
                  onClick={() => update({ model: modelId })}
                >
                  {modelId}
                </button>
              ))}
            </div>
          ) : testResult.models.length === 0 ? (
            <p className="text-[11px] opacity-85">上游未返回模型列表，请确认模型名称与部署一致。</p>
          ) : null}

          {showAllModels && testResult.models.length > 0 ? (
            <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded border border-line/70 bg-surface/80 p-2">
              {testResult.models.map((modelId) => (
                <button
                  key={modelId}
                  type="button"
                  className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[11px] text-inksoft hover:border-brand/50 hover:text-brandtext"
                  onClick={() => update({ model: modelId })}
                >
                  {modelId}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <form
        noValidate
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-subtle/40 px-3 py-2.5">
          <input
            type="checkbox"
            className="mt-0.5 h-3.5 w-3.5 accent-brand"
            checked={draft.enabled}
            disabled={busy}
            onChange={(event) => update({ enabled: event.target.checked })}
          />
          <span>
            <span className="block text-sm font-medium text-inksoft">启用语音输入</span>
            <span className="mt-0.5 block text-xs text-muted">
              开启后，拥有对话权限的用户可在聊天输入框点击麦克风录音转写。
            </span>
          </span>
        </label>

        <div className="space-y-1.5">
          <label htmlFor="asr-mode" className="text-sm font-medium text-inksoft">
            转写模式
          </label>
          <Select
            value={draft.mode}
            disabled={busy || !draft.enabled}
            onValueChange={(value) => update({ mode: value as AsrMode })}
          >
            <SelectTrigger id="asr-mode" aria-label="转写模式">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="chunked">分片预览（兼容所有 OpenAI 服务）</SelectItem>
              <SelectItem value="batch">整段转写（单次请求，省算力）</SelectItem>
              <SelectItem value="realtime">
                实时流式（WebSocket /v1/realtime，私有化 vLLM）
              </SelectItem>
            </SelectContent>
          </Select>
          <p className="text-xs text-muted">
            {draft.mode === "realtime"
              ? "通过服务端 WebSocket 代理直连上游 /v1/realtime（需 vLLM 启用 Qwen3ASRRealtimeGeneration 或 Voxtral-Mini-4B-Realtime 等支持模型）；托管 REST 服务请选择「分片预览」。"
              : draft.mode === "chunked"
                ? "说话期间按停顿与间隔自动分段调用转写接口实时上屏，兼容 SiliconFlow、vLLM 及所有 OpenAI 规范服务；会增加请求次数。"
                : "录音结束后一次性上传整段 16 kHz WAV 转写，请求最少、费用最低。"}
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label htmlFor="asr-base-url" className="text-sm font-medium text-inksoft">
              服务地址（Base URL）
            </label>
            <Input
              id="asr-base-url"
              aria-label="服务地址（Base URL）"
              type="url"
              placeholder="http://localhost:8000/v1"
              className="mt-1.5 font-mono text-xs"
              value={draft.baseUrl}
              disabled={busy}
              onChange={(event) => update({ baseUrl: event.target.value })}
            />
            <p className="mt-1 text-xs text-muted">
              实际请求地址：
              <span className="font-mono">{previewEndpoint(draft.baseUrl, draft.mode)}</span>
            </p>
          </div>

          <div>
            <label htmlFor="asr-model" className="text-sm font-medium text-inksoft">
              模型名称
            </label>
            <Input
              id="asr-model"
              aria-label="模型名称"
              placeholder="qwen3-asr-1.7b"
              className="mt-1.5 font-mono text-xs"
              value={draft.model}
              disabled={busy}
              onChange={(event) => update({ model: event.target.value })}
            />
            <p className="mt-1 text-xs text-muted">
              留空默认使用 qwen3-asr-1.7b；vLLM 若未指定 --served-model-name 需填写完整模型 ID。
            </p>
          </div>

          <div>
            <label htmlFor="asr-language" className="text-sm font-medium text-inksoft">
              语言（可选）
            </label>
            <Input
              id="asr-language"
              aria-label="语言（可选）"
              placeholder="留空自动检测，如 zh / en"
              className="mt-1.5"
              value={draft.language}
              disabled={busy}
              onChange={(event) => update({ language: event.target.value })}
            />
            <p className="mt-1 text-xs text-muted">ISO-639-1 语言代码，留空由模型自动识别。</p>
          </div>

          <div className="sm:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="asr-api-key" className="text-sm font-medium text-inksoft">
                API Key（可选）
              </label>
              {stored.apiKeySource === "db" && !draft.clearApiKey ? (
                <button
                  type="button"
                  className="text-xs text-danger hover:underline"
                  disabled={busy}
                  onClick={() => update({ clearApiKey: true, apiKey: "" })}
                >
                  清除已保存密钥
                </button>
              ) : draft.clearApiKey ? (
                <button
                  type="button"
                  className="text-xs text-brandtext hover:underline"
                  disabled={busy}
                  onClick={() => update({ clearApiKey: false })}
                >
                  撤销清除
                </button>
              ) : null}
            </div>
            <Input
              id="asr-api-key"
              aria-label="API Key（可选）"
              type="password"
              autoComplete="new-password"
              placeholder={
                draft.clearApiKey
                  ? "保存后将清除数据库密钥"
                  : stored.hasApiKey
                    ? "留空保留当前密钥"
                    : "无鉴权 vLLM 部署可留空"
              }
              className="mt-1.5"
              value={draft.apiKey}
              disabled={busy || draft.clearApiKey}
              onChange={(event) => update({ apiKey: event.target.value })}
            />
            <p className="mt-1 text-xs text-muted">
              {stored.hasApiKey
                ? `当前已配置：${stored.maskedKey || "••••"}（${
                    stored.apiKeySource === "db" ? "后台加密存储" : "环境变量"
                  }）。保存后仅在服务端使用，绝不下发给前端。`
                : "密钥在服务端加密存储；本地或内网免鉴权 vLLM 服务可留空。"}
            </p>
          </div>

          <div className="sm:col-span-2" role="group" aria-labelledby="asr-hotkey-label">
            <span id="asr-hotkey-label" className="block text-sm font-medium text-inksoft">
              按住说话快捷键（可选）
            </span>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <div
                aria-label="当前快捷键"
                className={`inline-flex h-8 min-w-[7.5rem] items-center justify-center rounded-md border px-2.5 text-xs ${
                  capturingHotkey
                    ? "border-brand bg-brandsoft text-brandtext"
                    : draft.hotkey
                      ? "border-line bg-subtle font-mono font-medium text-ink"
                      : "border-dashed border-linestrong bg-surface text-muted"
                }`}
              >
                {capturingHotkey
                  ? "请按下快捷键…"
                  : draft.hotkey
                    ? formatAsrHotkey(draft.hotkey, isMac)
                    : "已禁用（仅点击按钮）"}
              </div>
              <Button
                type="button"
                variant={capturingHotkey ? "secondary" : "outline"}
                size="sm"
                className="gap-1.5"
                disabled={busy}
                onClick={() => {
                  setHotkeyError(null);
                  setCapturingHotkey((active) => !active);
                }}
              >
                <Keyboard className="h-3.5 w-3.5" />
                {capturingHotkey ? "取消录制（Esc）" : "录制快捷键"}
              </Button>
              {draft.hotkey ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setCapturingHotkey(false);
                    setHotkeyError(null);
                    update({ hotkey: "" });
                  }}
                >
                  禁用
                </Button>
              ) : null}
              {draft.hotkey !== DEFAULT_ASR_HOTKEY ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setCapturingHotkey(false);
                    setHotkeyError(null);
                    update({ hotkey: DEFAULT_ASR_HOTKEY });
                  }}
                >
                  设为默认（{formatAsrHotkey(DEFAULT_ASR_HOTKEY, isMac)}）
                </Button>
              ) : null}
            </div>
            {hotkeyError ? (
              <p role="alert" className="mt-1 text-xs text-danger">
                {hotkeyError}
              </p>
            ) : (
              <p className="mt-1 text-xs text-muted">
                按住该快捷键说话、松开结束转写；仅在聊天输入框或非输入焦点生效。禁用后仍可点击麦克风按钮录音。
              </p>
            )}
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="asr-prompt" className="text-sm font-medium text-inksoft">
              识别提示词（可选）
            </label>
            <Textarea
              id="asr-prompt"
              aria-label="识别提示词（可选）"
              rows={2}
              maxLength={1000}
              placeholder="可填写业务术语、指标名或表名，透传给 OpenAI prompt 参数以提升专有名词识别率"
              className="mt-1.5"
              value={draft.prompt}
              disabled={busy}
              onChange={(event) => update({ prompt: event.target.value })}
            />
          </div>
        </div>

        <p className="text-xs text-muted">
          当前限制：单次录音最长 {stored.maxDurationSeconds} 秒，音频上限{" "}
          {Math.floor(stored.maxSizeBytes / (1024 * 1024))} MB，请求超时{" "}
          {Math.round(stored.timeoutMs / 1000)} 秒。
        </p>

        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <Button type="submit" size="sm" className="gap-1.5" disabled={busy}>
            <Save className="h-3.5 w-3.5" />
            {saveMutation.isPending ? "保存中…" : "保存设置"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5"
            disabled={busy || !draft.baseUrl.trim()}
            onClick={() => testMutation.mutate()}
          >
            <PlugZap className="h-3.5 w-3.5" />
            {testMutation.isPending ? "测试中…" : "测试连接"}
          </Button>
        </div>
      </form>

      {confirmReset ? (
        <ConfirmDialog
          title="恢复「语音识别」默认设置"
          description="将清除后台保存的语音识别覆盖配置（含加密存储的密钥），回退至环境变量默认值。"
          confirmLabel={resetMutation.isPending ? "恢复中…" : "确认恢复"}
          pending={resetMutation.isPending}
          onConfirm={() => resetMutation.mutate()}
          onCancel={() => {
            if (!resetMutation.isPending) setConfirmReset(false);
          }}
        />
      ) : null}
    </div>
  );
}
