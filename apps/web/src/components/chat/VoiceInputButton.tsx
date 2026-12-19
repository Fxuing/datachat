import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Loader2, Mic, Square, X } from "lucide-react";
import {
  formatAsrHotkey,
  matchesAsrHotkeyDown,
  matchesAsrHotkeyRelease,
  parseAsrHotkey,
} from "@datachat/shared";
import { Button } from "../ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { VoiceWaveform } from "./VoiceWaveform";
import {
  SPEECH_RMS_THRESHOLD,
  WAVEFORM_BAR_COUNT,
  createLiveAudioSession,
  formatRecordingDuration,
  isAudioRecordingSupported,
  mergeTranscriptText,
  pickSupportedAudioMimeType,
  prepareAudioUploadFile,
  resamplePcmToInt16Base64,
  type LiveAudioSession,
} from "../../lib/audio-recorder";
import { transcribeAudio, type AsrMode } from "../../lib/api";
import { describeApiError } from "../../lib/errors";

export type VoiceInputState = "idle" | "requesting" | "recording" | "transcribing";

const VOICE_HOTKEY_MIN_HOLD_MS = 250;
const STREAM_PREVIEW_INTERVAL_MS = 1_800;
const STREAM_MIN_PREVIEW_MS = 700;
const STREAM_MIN_COMMIT_MS = 1_200;
const STREAM_COMMIT_SILENCE_MS = 750;
const STREAM_MAX_SEGMENT_MS = 12_000;
const REALTIME_COMMIT_TIMEOUT_MS = 10_000;
const REALTIME_MAX_PENDING_CHUNKS = 64;
const RESTING_WAVEFORM: number[] = Array.from({ length: WAVEFORM_BAR_COUNT }, () => 0);

function isMacPlatform(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /mac/i.test(navigator.platform || navigator.userAgent)
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function buildRealtimeWsUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/asr/realtime`;
}

export interface VoiceInputButtonProps {
  disabled: boolean;
  maxDurationSeconds?: number;
  modelName?: string | null;
  /** Canonical push-to-talk hotkey (e.g. `"alt+v"`). Empty string disables keyboard shortcut. */
  hotkey?: string;
  /** Transcription mode: `"batch"`, `"chunked"`, or `"realtime"` (WebSocket `/api/asr/realtime`). */
  mode?: AsrMode;
  /** Backwards-compatible flag: enables chunked preview when `mode` is omitted. */
  streaming?: boolean;
  /** Optional chat textarea ref so hold-to-talk works while typing there without hijacking other inputs. */
  targetInputRef?: RefObject<HTMLTextAreaElement | null>;
  onStateChange?: (state: VoiceInputState) => void;
  onPartialTranscript?: (text: string) => void;
  onCancelTranscript?: () => void;
  onTranscribed: (text: string) => void;
  onError: (message: string | null) => void;
}

function describeMicError(error: unknown): string {
  const name = error instanceof Error ? error.name : (error as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "未获得麦克风权限，请在浏览器设置中允许访问麦克风";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "未检测到可用的麦克风设备";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "麦克风正被其他应用占用，请关闭后重试";
  }
  return "无法启动麦克风录音，请检查浏览器权限与设备";
}

function isForeignEditableTarget(
  target: EventTarget | null,
  allowedInput?: HTMLTextAreaElement | null,
): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (allowedInput && target === allowedInput) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function VoiceInputButton({
  disabled,
  maxDurationSeconds = 120,
  modelName,
  hotkey = "",
  mode,
  streaming = false,
  targetInputRef,
  onStateChange,
  onPartialTranscript,
  onCancelTranscript,
  onTranscribed,
  onError,
}: VoiceInputButtonProps) {
  const effectiveMode: AsrMode = mode ?? (streaming ? "chunked" : "batch");
  const [state, setState] = useState<VoiceInputState>("idle");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [waveformLevels, setWaveformLevels] = useState<number[]>(RESTING_WAVEFORM);
  const supported = isAudioRecordingSupported();
  const isMac = isMacPlatform();
  const parsedHotkey = useMemo(() => parseAsrHotkey(hotkey), [hotkey]);
  const hotkeyLabel = parsedHotkey ? formatAsrHotkey(parsedHotkey.canonical, isMac) : "";

  const stateRef = useRef<VoiceInputState>("idle");
  const triggerModeRef = useRef<"click" | "hotkey">("click");
  const pendingHotkeyReleaseRef = useRef(false);
  const recordingStartedAtRef = useRef(0);
  const disabledRef = useRef(disabled);
  const supportedRef = useRef(supported);
  const modePropRef = useRef<AsrMode>(effectiveMode);
  const parsedHotkeyRef = useRef(parsedHotkey);
  const hotkeyLabelRef = useRef(hotkeyLabel);
  const maxDurationRef = useRef(maxDurationSeconds);
  const targetInputRefRef = useRef(targetInputRef);

  const streamRef = useRef<MediaStream | null>(null);
  const liveSessionRef = useRef<LiveAudioSession | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const stopModeRef = useRef<"transcribe" | "cancel">("transcribe");
  const mountedRef = useRef(true);

  const sessionSeqRef = useRef(0);
  const committedTextRef = useRef("");
  const segmentStartSampleRef = useRef(0);
  const lastPartialEndSampleRef = useRef(0);
  const lastSpeechAtRef = useRef(0);
  const lastPreviewSentAtRef = useRef(0);
  const previewInFlightRef = useRef(false);
  const previewAbortRef = useRef<AbortController | null>(null);

  const realtimeWsRef = useRef<WebSocket | null>(null);
  const realtimeReadyRef = useRef(false);
  const realtimeTextRef = useRef("");
  const realtimePendingChunksRef = useRef<string[]>([]);
  const realtimeCommitPendingRef = useRef(false);
  const realtimeFinishedRef = useRef(false);
  const realtimeCommitTimerRef = useRef<number | null>(null);

  const onStateChangeRef = useRef(onStateChange);
  const onPartialTranscriptRef = useRef(onPartialTranscript);
  const onCancelTranscriptRef = useRef(onCancelTranscript);
  const onTranscribedRef = useRef(onTranscribed);
  const onErrorRef = useRef(onError);

  disabledRef.current = disabled;
  supportedRef.current = supported;
  modePropRef.current = effectiveMode;
  parsedHotkeyRef.current = parsedHotkey;
  hotkeyLabelRef.current = hotkeyLabel;
  maxDurationRef.current = maxDurationSeconds;
  targetInputRefRef.current = targetInputRef;
  onStateChangeRef.current = onStateChange;
  onPartialTranscriptRef.current = onPartialTranscript;
  onCancelTranscriptRef.current = onCancelTranscript;
  onTranscribedRef.current = onTranscribed;
  onErrorRef.current = onError;

  const updateState = useCallback((next: VoiceInputState) => {
    stateRef.current = next;
    if (!mountedRef.current) return;
    setState(next);
    onStateChangeRef.current?.(next);
  }, []);

  const stopWaveformLoop = useCallback(() => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (mountedRef.current) {
      setWaveformLevels(RESTING_WAVEFORM);
    }
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearRealtimeCommitTimer = useCallback(() => {
    if (realtimeCommitTimerRef.current !== null) {
      window.clearTimeout(realtimeCommitTimerRef.current);
      realtimeCommitTimerRef.current = null;
    }
  }, []);

  const closeRealtimeSocket = useCallback(
    (sendCancel: boolean) => {
      clearRealtimeCommitTimer();
      realtimePendingChunksRef.current = [];
      realtimeReadyRef.current = false;
      realtimeCommitPendingRef.current = false;
      const ws = realtimeWsRef.current;
      realtimeWsRef.current = null;
      if (!ws) return;
      try {
        if (sendCancel && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "cancel" }));
        }
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // Ignore socket teardown errors.
      }
    },
    [clearRealtimeCommitTimer],
  );

  const abortPreview = useCallback(() => {
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    previewInFlightRef.current = false;
  }, []);

  const releaseStreamAndSession = useCallback(() => {
    stopWaveformLoop();
    const session = liveSessionRef.current;
    liveSessionRef.current = null;
    if (session) {
      void session.close();
    }
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }
  }, [stopWaveformLoop]);

  const finishRealtime = useCallback(
    (outcome: { text?: string; error?: string; canceled?: boolean }) => {
      if (realtimeFinishedRef.current) return;
      realtimeFinishedRef.current = true;
      sessionSeqRef.current += 1;
      clearTimer();
      closeRealtimeSocket(Boolean(outcome.canceled));
      releaseStreamAndSession();
      if (!mountedRef.current) return;

      const text = outcome.text?.trim() ?? "";
      if (outcome.canceled) {
        onCancelTranscriptRef.current?.();
      } else if (text) {
        onTranscribedRef.current(text);
        if (outcome.error) onErrorRef.current(outcome.error);
      } else {
        onCancelTranscriptRef.current?.();
        if (outcome.error) onErrorRef.current(outcome.error);
        else onErrorRef.current("未识别到有效语音，请重试");
      }
      setElapsedSeconds(0);
      updateState("idle");
    },
    [clearTimer, closeRealtimeSocket, releaseStreamAndSession, updateState],
  );

  const stopRecording = useCallback(
    (stopAction: "transcribe" | "cancel") => {
      stopModeRef.current = stopAction;
      clearTimer();
      stopWaveformLoop();
      if (stateRef.current === "requesting") {
        pendingHotkeyReleaseRef.current = true;
        return;
      }

      if (realtimeWsRef.current) {
        const ws = realtimeWsRef.current;
        const heldMs = Date.now() - recordingStartedAtRef.current;
        if (stopAction === "cancel") {
          finishRealtime({ canceled: true });
          return;
        }
        if (triggerModeRef.current === "hotkey" && heldMs < VOICE_HOTKEY_MIN_HOLD_MS) {
          finishRealtime({ canceled: true });
          onErrorRef.current(
            hotkeyLabelRef.current
              ? `按住时间太短，请按住 ${hotkeyLabelRef.current} 说话后松开`
              : "按住时间太短，请重试",
          );
          return;
        }

        releaseStreamAndSession();
        updateState("transcribing");
        realtimeCommitPendingRef.current = true;
        if (realtimeReadyRef.current && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "commit" }));
        }
        clearRealtimeCommitTimer();
        realtimeCommitTimerRef.current = window.setTimeout(() => {
          finishRealtime({
            text: realtimeTextRef.current,
            ...(realtimeTextRef.current.trim() ? {} : { error: "语音实时识别超时，请重试" }),
          });
        }, REALTIME_COMMIT_TIMEOUT_MS);
        return;
      }

      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          sessionSeqRef.current += 1;
          abortPreview();
          releaseStreamAndSession();
          recorderRef.current = null;
          chunksRef.current = [];
          if (stopAction === "cancel") onCancelTranscriptRef.current?.();
          setElapsedSeconds(0);
          updateState("idle");
        }
      } else {
        sessionSeqRef.current += 1;
        abortPreview();
        releaseStreamAndSession();
        recorderRef.current = null;
        chunksRef.current = [];
        if (stopAction === "cancel") onCancelTranscriptRef.current?.();
        setElapsedSeconds(0);
        updateState("idle");
      }
    },
    [
      abortPreview,
      clearRealtimeCommitTimer,
      clearTimer,
      finishRealtime,
      releaseStreamAndSession,
      stopWaveformLoop,
      updateState,
    ],
  );

  const runPreviewChunk = useCallback((seq: number, shouldCommit: boolean) => {
    const session = liveSessionRef.current;
    if (!session || previewInFlightRef.current || stateRef.current !== "recording") return;
    const segStart = segmentStartSampleRef.current;
    const segEnd = session.getTotalSamples();
    const file = session.exportWavFile(segStart, segEnd);
    if (!file) return;

    const controller = new AbortController();
    previewAbortRef.current = controller;
    previewInFlightRef.current = true;
    lastPreviewSentAtRef.current = Date.now();
    lastPartialEndSampleRef.current = segEnd;

    void transcribeAudio(file, { signal: controller.signal })
      .then((result) => {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          sessionSeqRef.current !== seq ||
          stateRef.current !== "recording"
        ) {
          return;
        }
        const chunkText = result.text.trim();
        if (shouldCommit) {
          if (chunkText) {
            committedTextRef.current = mergeTranscriptText(committedTextRef.current, chunkText);
          }
          segmentStartSampleRef.current = segEnd;
          lastPartialEndSampleRef.current = segEnd;
          lastSpeechAtRef.current = 0;
          onPartialTranscriptRef.current?.(committedTextRef.current);
        } else if (segmentStartSampleRef.current === segStart && chunkText) {
          onPartialTranscriptRef.current?.(
            mergeTranscriptText(committedTextRef.current, chunkText),
          );
        }
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) return;
        // Transient preview errors are suppressed during live dictation; final pass reports real failures.
      })
      .finally(() => {
        if (previewAbortRef.current === controller) {
          previewAbortRef.current = null;
          previewInFlightRef.current = false;
        }
      });
  }, []);

  const startWaveformLoop = useCallback((session: LiveAudioSession) => {
    if (typeof requestAnimationFrame !== "function") return;
    let smoothed = [...RESTING_WAVEFORM];
    const tick = () => {
      if (!mountedRef.current || stateRef.current !== "recording" || liveSessionRef.current !== session) {
        return;
      }
      const next = session.getLevels(WAVEFORM_BAR_COUNT);
      smoothed = next.map((value, idx) => (smoothed[idx] ?? 0) * 0.42 + value * 0.58);
      setWaveformLevels(smoothed);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, []);

  const startRealtimeSession = useCallback(
    (stream: MediaStream, seq: number): boolean => {
      if (typeof WebSocket === "undefined") {
        for (const track of stream.getTracks()) track.stop();
        updateState("idle");
        onErrorRef.current("当前环境不支持 WebSocket 实时语音识别");
        return false;
      }

      realtimeFinishedRef.current = false;
      realtimeReadyRef.current = false;
      realtimeCommitPendingRef.current = false;
      realtimeTextRef.current = "";
      realtimePendingChunksRef.current = [];

      let ws: WebSocket;
      try {
        ws = new WebSocket(buildRealtimeWsUrl());
      } catch {
        for (const track of stream.getTracks()) track.stop();
        updateState("idle");
        onErrorRef.current("无法建立实时语音识别连接");
        return false;
      }

      const sendAudioChunk = (base64: string) => {
        if (!base64 || realtimeFinishedRef.current) return;
        if (realtimeReadyRef.current && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "audio", audio: base64 }));
        } else if (realtimePendingChunksRef.current.length < REALTIME_MAX_PENDING_CHUNKS) {
          realtimePendingChunksRef.current.push(base64);
        }
      };

      const liveSession = createLiveAudioSession(stream, {
        onPcmChunk: (samples, sampleRate) => {
          if (sessionSeqRef.current !== seq || realtimeFinishedRef.current) return;
          sendAudioChunk(resamplePcmToInt16Base64(samples, sampleRate));
        },
      });
      if (!liveSession) {
        try {
          ws.close();
        } catch {
          // Ignore close error.
        }
        for (const track of stream.getTracks()) track.stop();
        updateState("idle");
        onErrorRef.current("当前浏览器不支持实时 PCM 采集，请在后台切换为「分片预览」模式");
        return false;
      }

      realtimeWsRef.current = ws;
      liveSessionRef.current = liveSession;
      streamRef.current = stream;
      recordingStartedAtRef.current = Date.now();
      setElapsedSeconds(0);
      setWaveformLevels(RESTING_WAVEFORM);

      ws.onmessage = (event) => {
        if (sessionSeqRef.current !== seq || realtimeFinishedRef.current) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = typeof msg.type === "string" ? msg.type : "";
        if (type === "ready") {
          realtimeReadyRef.current = true;
          while (realtimePendingChunksRef.current.length > 0 && ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: "audio",
                audio: realtimePendingChunksRef.current.shift()!,
              }),
            );
          }
          if (realtimeCommitPendingRef.current && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "commit" }));
          }
          return;
        }
        if (type === "delta") {
          const delta = typeof msg.text === "string" ? msg.text : "";
          if (delta) {
            realtimeTextRef.current += delta;
            onPartialTranscriptRef.current?.(realtimeTextRef.current);
          }
          return;
        }
        if (type === "done") {
          const text = typeof msg.text === "string" ? msg.text : realtimeTextRef.current;
          finishRealtime({ text });
          return;
        }
        if (type === "error") {
          const message = typeof msg.message === "string" ? msg.message : "实时语音识别失败";
          finishRealtime({ text: realtimeTextRef.current, error: message });
        }
      };

      ws.onerror = () => {
        if (sessionSeqRef.current !== seq || realtimeFinishedRef.current) return;
        finishRealtime({
          text: realtimeTextRef.current,
          error: "无法连接实时语音识别服务，请检查服务状态",
        });
      };

      ws.onclose = () => {
        if (sessionSeqRef.current !== seq || realtimeFinishedRef.current) return;
        if (realtimeCommitPendingRef.current && realtimeTextRef.current.trim()) {
          finishRealtime({ text: realtimeTextRef.current });
          return;
        }
        finishRealtime({
          text: realtimeTextRef.current,
          error: "实时语音识别连接已断开",
        });
      };

      updateState("recording");
      startWaveformLoop(liveSession);

      const startedAt = recordingStartedAtRef.current;
      timerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAt) / 1000);
        setElapsedSeconds(secs);
        if (secs >= maxDurationRef.current) {
          stopRecording("transcribe");
        }
      }, 250);
      return true;
    },
    [finishRealtime, startWaveformLoop, stopRecording, updateState],
  );

  const startRecording = useCallback(
    async (trigger: "click" | "hotkey") => {
      if (disabledRef.current || !supportedRef.current || stateRef.current !== "idle") return;
      triggerModeRef.current = trigger;
      pendingHotkeyReleaseRef.current = false;
      onErrorRef.current(null);
      updateState("requesting");

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (error) {
        pendingHotkeyReleaseRef.current = false;
        updateState("idle");
        onErrorRef.current(describeMicError(error));
        return;
      }

      if (!mountedRef.current || (trigger === "hotkey" && pendingHotkeyReleaseRef.current)) {
        pendingHotkeyReleaseRef.current = false;
        for (const track of stream.getTracks()) track.stop();
        if (mountedRef.current) {
          updateState("idle");
        }
        return;
      }

      const seq = ++sessionSeqRef.current;
      if (modePropRef.current === "realtime") {
        startRealtimeSession(stream, seq);
        return;
      }

      const mimeType = pickSupportedAudioMimeType();
      let recorder: MediaRecorder;
      try {
        recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      } catch (error) {
        for (const track of stream.getTracks()) track.stop();
        updateState("idle");
        onErrorRef.current(describeMicError(error));
        return;
      }

      const liveSession = createLiveAudioSession(stream);
      streamRef.current = stream;
      liveSessionRef.current = liveSession;
      recorderRef.current = recorder;
      chunksRef.current = [];
      stopModeRef.current = "transcribe";
      committedTextRef.current = "";
      segmentStartSampleRef.current = 0;
      lastPartialEndSampleRef.current = 0;
      lastSpeechAtRef.current = 0;
      lastPreviewSentAtRef.current = Date.now();
      recordingStartedAtRef.current = Date.now();
      setElapsedSeconds(0);
      setWaveformLevels(RESTING_WAVEFORM);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const stopAction = stopModeRef.current;
        const stoppedTrigger = triggerModeRef.current;
        const heldMs = Date.now() - recordingStartedAtRef.current;
        const recordedMime = recorder.mimeType || mimeType || "audio/webm";
        const chunks = chunksRef.current;
        chunksRef.current = [];
        recorderRef.current = null;
        pendingHotkeyReleaseRef.current = false;

        sessionSeqRef.current += 1;
        abortPreview();
        clearTimer();

        const committed = committedTextRef.current;
        const segStart = segmentStartSampleRef.current;
        const activeSession = liveSessionRef.current;
        const totalSamples = activeSession?.getTotalSamples() ?? 0;
        const hasCapturedPcm = Boolean(activeSession && totalSamples > 0);
        const tailHasSpeech = hasCapturedPcm
          ? activeSession!.hasSpeechInRange(segStart, totalSamples)
          : false;
        const finalWavFile =
          stopAction === "transcribe" && hasCapturedPcm
            ? committed
              ? tailHasSpeech
                ? activeSession!.exportWavFile(segStart, totalSamples)
                : null
              : activeSession!.exportWavFile(0, totalSamples)
            : null;

        releaseStreamAndSession();

        if (stopAction === "cancel" || !mountedRef.current) {
          setElapsedSeconds(0);
          onCancelTranscriptRef.current?.();
          updateState("idle");
          return;
        }

        if (stoppedTrigger === "hotkey" && heldMs < VOICE_HOTKEY_MIN_HOLD_MS) {
          setElapsedSeconds(0);
          onCancelTranscriptRef.current?.();
          updateState("idle");
          onErrorRef.current(
            hotkeyLabelRef.current
              ? `按住时间太短，请按住 ${hotkeyLabelRef.current} 说话后松开`
              : "按住时间太短，请重试",
          );
          return;
        }

        // All speech was already committed cleanly during pause detection.
        if (committed && hasCapturedPcm && !tailHasSpeech) {
          setElapsedSeconds(0);
          onTranscribedRef.current(committed);
          updateState("idle");
          return;
        }

        const fallbackBlob = new Blob(chunks, { type: recordedMime });
        if (!finalWavFile && fallbackBlob.size === 0) {
          setElapsedSeconds(0);
          if (committed) {
            onTranscribedRef.current(committed);
          } else {
            onCancelTranscriptRef.current?.();
            onErrorRef.current("未采集到音频数据，请重试");
          }
          updateState("idle");
          return;
        }

        updateState("transcribing");
        void (async () => {
          try {
            const file = finalWavFile ?? (await prepareAudioUploadFile(fallbackBlob));
            const result = await transcribeAudio(file);
            if (!mountedRef.current) return;
            const finalText = committed
              ? mergeTranscriptText(committed, result.text)
              : result.text.trim();
            if (!finalText) {
              onCancelTranscriptRef.current?.();
              onErrorRef.current("未识别到有效语音，请重试");
            } else {
              onTranscribedRef.current(finalText);
            }
          } catch (error) {
            if (!mountedRef.current) return;
            if (committed) {
              onTranscribedRef.current(committed);
            } else {
              onCancelTranscriptRef.current?.();
            }
            onErrorRef.current(describeApiError(error, "语音识别失败，请稍后重试"));
          } finally {
            if (mountedRef.current) {
              setElapsedSeconds(0);
              updateState("idle");
            }
          }
        })();
      };

      recorder.start();
      updateState("recording");
      if (liveSession) {
        startWaveformLoop(liveSession);
      }

      const startedAt = recordingStartedAtRef.current;
      timerRef.current = window.setInterval(() => {
        const now = Date.now();
        const secs = Math.floor((now - startedAt) / 1000);
        setElapsedSeconds(secs);
        if (secs >= maxDurationRef.current) {
          stopRecording("transcribe");
          return;
        }

        const session = liveSessionRef.current;
        if (modePropRef.current !== "chunked" || !session) return;

        if (session.getCurrentRms() >= SPEECH_RMS_THRESHOLD) {
          lastSpeechAtRef.current = now;
        }

        const segStart = segmentStartSampleRef.current;
        const total = session.getTotalSamples();
        if (total <= segStart || previewInFlightRef.current) return;

        const segDurationMs = ((total - segStart) / session.sampleRate) * 1000;
        const hasSpeech = session.hasSpeechInRange(segStart, total);
        if (!hasSpeech) return;

        const silenceMs = lastSpeechAtRef.current > 0 ? now - lastSpeechAtRef.current : 0;
        const shouldCommit =
          (segDurationMs >= STREAM_MIN_COMMIT_MS && silenceMs >= STREAM_COMMIT_SILENCE_MS) ||
          segDurationMs >= STREAM_MAX_SEGMENT_MS;
        if (shouldCommit) {
          runPreviewChunk(seq, true);
          return;
        }

        const minAdvanceSamples = Math.floor(session.sampleRate * 0.25);
        if (
          segDurationMs >= STREAM_MIN_PREVIEW_MS &&
          now - lastPreviewSentAtRef.current >= STREAM_PREVIEW_INTERVAL_MS &&
          total > lastPartialEndSampleRef.current + minAdvanceSamples
        ) {
          runPreviewChunk(seq, false);
        }
      }, 250);
    },
    [
      abortPreview,
      clearTimer,
      releaseStreamAndSession,
      runPreviewChunk,
      startRealtimeSession,
      startWaveformLoop,
      stopRecording,
      updateState,
    ],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === "Escape") {
        if (stateRef.current === "recording" || stateRef.current === "requesting") {
          event.preventDefault();
          stopRecording("cancel");
        }
        return;
      }
      const activeHotkey = parsedHotkeyRef.current;
      if (!activeHotkey || event.repeat) return;
      if (!matchesAsrHotkeyDown(event, activeHotkey)) return;
      if (disabledRef.current || !supportedRef.current) return;
      if (isForeignEditableTarget(event.target, targetInputRefRef.current?.current ?? null)) {
        return;
      }
      if (stateRef.current !== "idle") return;
      event.preventDefault();
      void startRecording("hotkey");
    };

    const onKeyUp = (event: KeyboardEvent) => {
      const activeHotkey = parsedHotkeyRef.current;
      if (!activeHotkey || triggerModeRef.current !== "hotkey") return;
      if (stateRef.current !== "recording" && stateRef.current !== "requesting") return;
      if (matchesAsrHotkeyRelease(event, activeHotkey)) {
        stopRecording("transcribe");
      }
    };

    const onBlur = () => {
      if (
        triggerModeRef.current === "hotkey" &&
        (stateRef.current === "recording" || stateRef.current === "requesting")
      ) {
        stopRecording("transcribe");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [startRecording, stopRecording]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopModeRef.current = "cancel";
      pendingHotkeyReleaseRef.current = true;
      sessionSeqRef.current += 1;
      realtimeFinishedRef.current = true;
      abortPreview();
      closeRealtimeSocket(true);
      clearTimer();
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Ignore teardown errors when unmounting.
        }
      }
      releaseStreamAndSession();
    };
  }, [abortPreview, clearTimer, closeRealtimeSocket, releaseStreamAndSession]);

  if (state === "recording") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-danger/30 bg-dangersoft/80 pl-2.5 pr-1 text-[11px] text-danger"
      >
        <span className="tabular-nums font-medium">{formatRecordingDuration(elapsedSeconds)}</span>
        <VoiceWaveform levels={waveformLevels} className="shrink-0 text-danger" />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="取消录音"
              onClick={() => stopRecording("cancel")}
              className="h-5 w-5 rounded-full text-danger/80 hover:bg-danger/10 hover:text-danger"
            >
              <X className="h-3 w-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" align="center">
            取消录音（Esc）
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon"
              aria-label="停止并识别"
              onClick={() => stopRecording("transcribe")}
              className="h-5 w-5 rounded-full bg-danger text-canvas hover:bg-danger/90"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" align="center">
            停止录音并转写
          </TooltipContent>
        </Tooltip>
      </div>
    );
  }

  if (state === "transcribing" || state === "requesting") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-line bg-subtle px-2.5 text-[11px] text-inksoft"
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin text-brand" aria-hidden />
        <span>{state === "requesting" ? "请求权限…" : "识别中…"}</span>
      </div>
    );
  }

  const actionText = hotkeyLabel
    ? `点击录音，或按住 ${hotkeyLabel} 说话、松开识别`
    : "点击开始录音";
  const tooltipText = !supported
    ? "当前浏览器或非 HTTPS 环境不支持麦克风录音"
    : modelName
      ? `${actionText}（${modelName}，最长 ${maxDurationSeconds} 秒）`
      : `${actionText}（最长 ${maxDurationSeconds} 秒）`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="语音输入"
            disabled={disabled || !supported}
            onClick={() => void startRecording("click")}
            className="h-7 w-7 shrink-0 rounded-lg text-inksoft hover:bg-subtle hover:text-ink"
          >
            <Mic className="h-4 w-4" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" align="start">
        {tooltipText}
      </TooltipContent>
    </Tooltip>
  );
}
