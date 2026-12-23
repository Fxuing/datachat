import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowDown,
  ArrowUpRight,
  Check,
  ChevronRight,
  Menu,
  Mic,
  SendHorizontal,
  Square,
  SquarePen,
} from "lucide-react";
import {
  formatRecordingDuration,
  isAudioRecordingSupported,
  mergeTranscriptText,
  pickSupportedAudioMimeType,
  prepareAudioUploadFile,
} from "@datachat/client-core";
import {
  answerQuestion,
  createConversation,
  deleteRunFeedback,
  getAsrConfig,
  getConversation,
  getRunSuggestions,
  listDatasources,
  retryRun,
  saveRunFeedback,
  sendMessage,
  transcribeAudio,
  type ChatArtifact,
  type ChatMessage,
} from "../lib/api";
import { mobileQueryKeys } from "../lib/query";
import { cn } from "../lib/utils";
import { useRunStream } from "../hooks/useRunStream";
import { useBranding } from "../components/BrandingProvider";
import {
  ChatMessageBubble,
  type TurnDisplayData,
} from "../components/ChatMessageBubble";
import {
  FullscreenViewer,
  type FullscreenPayload,
} from "../components/FullscreenViewer";
import { useMobileDrawer } from "../components/MobileDrawerShell";
import { BottomSheet } from "../components/ui/bottom-sheet";
import { Spinner } from "../components/ui/spinner";
import { useToast } from "../components/ui/toast";

const STARTER_EXAMPLES = [
  {
    title: "先了解数据结构",
    body: "这个库有哪些表？分别做什么？",
  },
  {
    title: "抽查核心数据",
    body: "找出数据量最大的 3 张表，各看 5 行样例",
  },
  {
    title: "做一个趋势分析",
    body: "选一个关键指标，看看最近的变化趋势",
  },
];

function messageToTurn(message: ChatMessage): TurnDisplayData {
  return {
    runId: message.runId,
    status: message.status,
    userText: message.user.content,
    assistantText: message.assistant?.content ?? "",
    thinkingText: message.thinking ?? null,
    tools: message.tools,
    sqls: message.sqls,
    results: message.results,
    reports: message.reports,
    feedback: message.feedback ?? null,
    suggestions: message.suggestions ?? null,
    error: message.error,
  };
}

export default function ChatPage() {
  const { conversationId } = useParams<{ conversationId?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const branding = useBranding();
  const { openDrawer } = useMobileDrawer();
  const { showToast } = useToast();

  const [dsSheetOpen, setDsSheetOpen] = useState(false);
  const [selectedDsId, setSelectedDsId] = useState<string>("");
  const [input, setInput] = useState("");
  const [liveRunId, setLiveRunId] = useState<string | null>(null);
  const [livePrompt, setLivePrompt] = useState<string>("");
  const [viewerPayload, setViewerPayload] = useState<FullscreenPayload | null>(null);
  const [nearBottom, setNearBottom] = useState(true);

  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const datasourcesQuery = useQuery({
    queryKey: mobileQueryKeys.datasources,
    queryFn: listDatasources,
  });
  const datasources = useMemo(
    () => datasourcesQuery.data?.datasources ?? [],
    [datasourcesQuery.data],
  );

  const detailQuery = useQuery({
    queryKey: mobileQueryKeys.conversation(conversationId ?? ""),
    queryFn: () => getConversation(conversationId!),
    enabled: Boolean(conversationId),
  });

  const asrQuery = useQuery({
    queryKey: mobileQueryKeys.asrConfig,
    queryFn: getAsrConfig,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const activeDsId =
    detailQuery.data?.conversation.datasourceId ??
    selectedDsId ??
    datasources[0]?.id ??
    "";
  const resolvedDsId = activeDsId || datasources[0]?.id || "";
  const activeDs = datasources.find((ds) => ds.id === resolvedDsId);

  useEffect(() => {
    if (!selectedDsId && datasources[0]?.id) {
      setSelectedDsId(datasources[0].id);
    }
  }, [datasources, selectedDsId]);

  useEffect(() => {
    const activeRun = detailQuery.data?.activeRun;
    if (activeRun && !liveRunId) {
      setLiveRunId(activeRun.id);
    }
  }, [detailQuery.data?.activeRun, liveRunId]);

  const stream = useRunStream({
    runId: liveRunId,
    conversationId: conversationId ?? null,
  });

  const messages = useMemo(
    () => detailQuery.data?.messages ?? [],
    [detailQuery.data?.messages],
  );

  // Keep the finished live run on screen until the refetched history includes it,
  // preventing a brief blank flash between stream end and history reload.
  useEffect(() => {
    if (
      liveRunId &&
      (stream.state.status === "ok" ||
        stream.state.status === "error" ||
        stream.state.status === "aborted") &&
      messages.some(
        (m) => m.runId === liveRunId && m.status !== "queued" && m.status !== "running",
      )
    ) {
      setLiveRunId(null);
      setLivePrompt("");
    }
  }, [liveRunId, stream.state.status, messages]);

  // Auto-fit composer textarea height cleanly.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) {
      el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
    }
  }, [input]);
  const lastFinishedRun = useMemo(() => {
    const last = messages[messages.length - 1];
    if (!last || last.status !== "ok" || liveRunId) return null;
    if (last.suggestions && last.suggestions.length > 0) return null;
    return last.runId;
  }, [messages, liveRunId]);

  const suggestionsQuery = useQuery({
    queryKey: mobileQueryKeys.runSuggestions(lastFinishedRun ?? ""),
    queryFn: () => getRunSuggestions(lastFinishedRun!),
    enabled: Boolean(lastFinishedRun),
    staleTime: 60_000,
    retry: false,
  });

  const artifactsById = useMemo(() => {
    const map = new Map<string, ChatArtifact>();
    for (const art of detailQuery.data?.artifacts ?? []) {
      map.set(art.id, art);
    }
    return map;
  }, [detailQuery.data?.artifacts]);

  const turns = useMemo<TurnDisplayData[]>(() => {
    const items = messages.map((msg, idx) => {
      const turn = messageToTurn(msg);
      if (
        idx === messages.length - 1 &&
        (!turn.suggestions || turn.suggestions.length === 0) &&
        suggestionsQuery.data?.suggestions?.length
      ) {
        turn.suggestions = suggestionsQuery.data.suggestions;
      }
      return turn;
    });

    if (liveRunId && !items.some((t) => t.runId === liveRunId)) {
      items.push({
        runId: liveRunId,
        status: stream.state.status === "idle" ? "queued" : stream.state.status,
        userText: livePrompt || "提问中…",
        assistantText: stream.state.text || stream.state.finalText || "",
        thinkingText: stream.state.thinkingSegments.filter(Boolean).join("\n\n"),
        tools: stream.state.tools,
        sqls: stream.state.sqls,
        results: stream.state.results,
        charts: stream.state.charts,
        reports: stream.state.reports,
        questions: stream.state.questions,
        error: stream.state.error,
        transportBadge: stream.activeTransport === "poll" ? "poll" : null,
      });
    }
    return items;
  }, [messages, liveRunId, livePrompt, stream.state, stream.activeTransport, suggestionsQuery.data]);

  // Smart sticky scroll: follow only when already near the bottom.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !nearBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [turns.length, stream.state.text, nearBottom]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setNearBottom(distance < 96);
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setNearBottom(true);
  };

  const sendMutation = useMutation({
    mutationFn: async (text: string) => {
      let targetConversationId = conversationId;
      if (!targetConversationId) {
        if (!resolvedDsId) throw new Error("请先选择数据源");
        const created = await createConversation({ datasourceId: resolvedDsId });
        targetConversationId = created.conversation.id;
        navigate(`/chat/${targetConversationId}`, { replace: true });
      }
      const res = await sendMessage(targetConversationId, text);
      return { conversationId: targetConversationId, runId: res.runId, text };
    },
    onSuccess: ({ conversationId: nextId, runId, text }) => {
      setInput("");
      setNearBottom(true);
      setLivePrompt(text);
      setLiveRunId(runId);
      void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.conversations });
      void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.conversation(nextId) });
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : "发送失败", "error");
    },
  });

  const handleSend = (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || sendMutation.isPending || stream.active) return;
    sendMutation.mutate(text);
  };

  const handleFeedback = async (runId: string, rating: 1 | -1 | null) => {
    try {
      if (rating === null) await deleteRunFeedback(runId);
      else await saveRunFeedback(runId, { rating });
      if (conversationId) {
        void queryClient.invalidateQueries({
          queryKey: mobileQueryKeys.conversation(conversationId),
        });
      }
    } catch {
      showToast("提交反馈失败", "error");
    }
  };

  const handleRetry = async (runId: string) => {
    try {
      const res = await retryRun(runId);
      setNearBottom(true);
      setLiveRunId(res.runId);
      if (conversationId) {
        void queryClient.invalidateQueries({
          queryKey: mobileQueryKeys.conversation(conversationId),
        });
      }
    } catch {
      showToast("重试失败", "error");
    }
  };

  const handleAnswerQuestion = async (
    toolCallId: string,
    optionIndex: number,
    questionIndex: number,
  ) => {
    if (!conversationId) return;
    try {
      await answerQuestion(conversationId, toolCallId, {
        answers: [{ questionIndex, optionIndexes: [optionIndex] }],
      });
    } catch {
      showToast("提交选择失败", "error");
    }
  };

  const stopRecordingTimer = () => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
  };

  const toggleRecording = async () => {
    if (isTranscribing) return;
    if (isRecording) {
      recorderRef.current?.stop();
      setIsRecording(false);
      stopRecordingTimer();
      return;
    }

    try {
      const mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = pickSupportedAudioMimeType();
      const recorder = mimeType
        ? new MediaRecorder(mediaStream, { mimeType })
        : new MediaRecorder(mediaStream);
      recordChunksRef.current = [];
      recorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordChunksRef.current.push(event.data);
      };

      recorder.onstop = () => {
        mediaStream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(recordChunksRef.current, {
          type: recorder.mimeType || mimeType || "audio/webm",
        });
        recordChunksRef.current = [];
        if (blob.size === 0) return;

        setIsTranscribing(true);
        void prepareAudioUploadFile(blob)
          .then((file) => transcribeAudio(file))
          .then((res) => {
            if (res.text?.trim()) {
              setInput((prev) => mergeTranscriptText(prev, res.text));
            }
          })
          .catch(() => showToast("语音识别失败，请重试", "error"))
          .finally(() => setIsTranscribing(false));
      };

      recorder.start();
      setRecordSeconds(0);
      setIsRecording(true);
      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1_000);
    } catch {
      showToast("无法访问麦克风，请检查权限", "error");
    }
  };

  useEffect(() => {
    return () => {
      stopRecordingTimer();
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
    };
  }, []);

  const canUseVoice = Boolean(asrQuery.data?.enabled) && isAudioRecordingSupported();

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col bg-canvas">
      {/* Doubao-inspired clean header */}
      <header className="shrink-0 border-b border-line/80 bg-surface/95 backdrop-blur-md pt-safe">
        <div className="flex h-[52px] items-center justify-between gap-2 px-3">
          <div className="flex w-[72px] shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={openDrawer}
              aria-label="打开侧边栏"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-ink transition hover:bg-subtle active:bg-subtle"
            >
              <Menu className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setLiveRunId(null);
                navigate("/chat");
              }}
              aria-label="新建对话"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-ink transition hover:bg-subtle active:bg-subtle"
            >
              <SquarePen className="h-[18px] w-[18px]" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setDsSheetOpen(true)}
            className="flex min-w-0 flex-1 flex-col items-center justify-center rounded-lg px-2 py-1 transition active:bg-subtle"
          >
            <span className="flex max-w-full items-center gap-0.5 text-[14.5px] font-semibold leading-tight text-ink">
              <span className="truncate">{activeDs?.name ?? "选择数据源"}</span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />
            </span>
            <span className="mt-0.5 truncate text-[10px] leading-none text-muted">
              只读查询 · AI 生成结果请核实
            </span>
          </button>

          <div className="w-[72px] shrink-0" aria-hidden="true" />
        </div>
      </header>

      {/* Scrollable message canvas */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-5 space-y-6"
        >
          {detailQuery.isPending && conversationId && turns.length === 0 ? (
            <div className="flex h-40 items-center justify-center gap-2 text-xs text-muted">
              <Spinner className="h-4 w-4 text-brand" />
              <span>正在加载会话…</span>
            </div>
          ) : turns.length === 0 ? (
            <div className="flex flex-col items-center pt-8 text-center">
              <div className="relative">
                <span
                  aria-hidden="true"
                  className="absolute inset-0 -z-10 rounded-full bg-brand/15 blur-2xl"
                />
                <img
                  src={branding.iconUrl}
                  alt={branding.title}
                  className="h-12 w-12 rounded-[13px] shadow-card"
                />
              </div>
              <h1 className="mt-4 text-[17px] font-semibold tracking-tight text-ink">
                开始新的对话
              </h1>
              <p className="mt-1.5 max-w-[260px] text-[13px] leading-relaxed text-muted">
                {activeDs
                  ? `已连接「${activeDs.name}」，直接提问或用下面的示例开始`
                  : "请先在顶部选择一个可用数据源"}
              </p>

              <div className="mt-6 w-full space-y-2.5 text-left">
                {STARTER_EXAMPLES.map((example) => (
                  <button
                    key={example.title}
                    type="button"
                    onClick={() => handleSend(example.body)}
                    disabled={!resolvedDsId || sendMutation.isPending}
                    className="panel flex w-full items-start justify-between gap-3 px-3.5 py-3 text-left transition active:bg-subtle disabled:opacity-50"
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-ink">
                        {example.title}
                      </div>
                      <div className="mt-0.5 text-[12px] text-muted">{example.body}</div>
                    </div>
                    <ArrowUpRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            turns.map((turn, idx) => (
              <ChatMessageBubble
                key={turn.runId}
                turn={turn}
                artifactsById={artifactsById}
                isLatest={idx === turns.length - 1}
                onOpenFullscreen={setViewerPayload}
                onFeedback={(runId, rating) => void handleFeedback(runId, rating)}
                onRetry={(runId) => void handleRetry(runId)}
                onSuggestionClick={(text) => handleSend(text)}
                onAnswerQuestion={(toolCallId, optionIndex, questionIndex) =>
                  void handleAnswerQuestion(toolCallId, optionIndex, questionIndex)
                }
              />
            ))
          )}
        </div>

        {!nearBottom && turns.length > 0 ? (
          <button
            type="button"
            onClick={scrollToBottom}
            aria-label="回到底部"
            className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-line bg-surface/95 px-3 py-1 text-[11px] font-medium text-inksoft shadow-pop backdrop-blur-sm"
          >
            <ArrowDown className="h-3 w-3" />
            <span>回到底部</span>
          </button>
        ) : null}
      </div>

      {/* Floating workbench composer matching PC */}
      <div className="shrink-0 bg-canvas pb-safe">
        <div className="px-3 pt-1.5 pb-2.5">
        {isRecording ? (
          <div className="mb-1.5 flex items-center justify-between rounded-xl border border-danger/20 bg-dangersoft px-3 py-1.5 text-xs text-danger">
            <span>正在录音 {formatRecordingDuration(recordSeconds)}… 再次点击结束</span>
            <span className="h-2 w-2 animate-pulse rounded-full bg-danger" />
          </div>
        ) : null}

        <div className="rounded-2xl border border-line bg-surface shadow-card transition focus-within:border-brand/50 focus-within:ring-2 focus-within:ring-ring/15">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                handleSend();
              }
            }}
            rows={1}
            placeholder={
              resolvedDsId ? "输入你想查询的问题…" : "请先在顶部选择数据源"
            }
            className="max-h-28 min-h-[42px] w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1 text-[14px] leading-relaxed text-ink placeholder:text-muted outline-none"
          />

          <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              {canUseVoice ? (
                <button
                  type="button"
                  onClick={() => void toggleRecording()}
                  disabled={isTranscribing}
                  aria-label={isRecording ? "停止录音" : "语音输入"}
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition",
                    isRecording
                      ? "bg-danger text-white"
                      : "text-inksoft hover:bg-subtle active:bg-subtle",
                  )}
                >
                  {isTranscribing ? (
                    <Spinner className="h-3.5 w-3.5 text-brand" />
                  ) : (
                    <Mic className="h-4 w-4" />
                  )}
                </button>
              ) : null}
              <span className="truncate text-[11px] text-muted">
                {activeDs ? "只读查询 · 安全可控" : "未选择数据源"}
              </span>
            </div>

            {stream.active ? (
              <button
                type="button"
                onClick={stream.stop}
                aria-label="停止生成"
                className="flex h-8 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 text-xs font-medium text-ink shadow-sm active:bg-subtle"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleSend()}
                disabled={!input.trim() || !resolvedDsId || sendMutation.isPending}
                aria-label="发送"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand text-brandink shadow-sm transition hover:bg-brandhover disabled:opacity-40"
              >
                {sendMutation.isPending ? (
                  <Spinner className="h-3.5 w-3.5 text-white" />
                ) : (
                  <SendHorizontal className="h-4 w-4" />
                )}
              </button>
            )}
          </div>
        </div>
        </div>
      </div>

      {/* Datasource selector sheet */}
      <BottomSheet
        open={dsSheetOpen}
        title="选择数据源"
        description="新建对话或当前分析所使用的只读数据库"
        onClose={() => setDsSheetOpen(false)}
      >
        <div className="space-y-2">
          {datasourcesQuery.isPending ? (
            <div className="flex h-24 items-center justify-center">
              <Spinner className="h-4 w-4 text-brand" />
            </div>
          ) : datasources.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted">
              当前账号暂无可用数据源，请联系管理员授权
            </p>
          ) : (
            datasources.map((ds) => {
              const selected = ds.id === resolvedDsId;
              return (
                <button
                  key={ds.id}
                  type="button"
                  onClick={() => {
                    setSelectedDsId(ds.id);
                    setDsSheetOpen(false);
                    if (conversationId && detailQuery.data?.conversation.datasourceId !== ds.id) {
                      navigate("/chat");
                    }
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left transition",
                    selected
                      ? "border-brand/40 bg-brandsoft/60"
                      : "border-line bg-surface active:bg-subtle",
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-ink">{ds.name}</div>
                    <div className="mt-0.5 text-[11px] text-muted">
                      {ds.driverLabel ?? ds.type.toUpperCase()}
                    </div>
                  </div>
                  {selected ? <Check className="h-4 w-4 shrink-0 text-brandtext" /> : null}
                </button>
              );
            })
          )}
        </div>
      </BottomSheet>

      <FullscreenViewer
        payload={viewerPayload}
        onClose={() => setViewerPayload(null)}
      />
    </div>
  );
}
