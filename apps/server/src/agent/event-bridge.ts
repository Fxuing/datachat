import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { excelWorkbookSpecSchema, type Column, type RunEvent } from "@datachat/shared";
import type { Db } from "../db/client.js";
import { appendRunEvent } from "../db/repositories/run-events.js";

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const DEFAULT_DELTA_FLUSH_MS = 80;
const MAX_COALESCED_DELTA_CHARS = 512;

export interface EventBridgeInput {
  db: Db;
  runId: string;
  conversationId: string;
  session: AgentSession;
  emit: (event: RunEvent & { seq: number }) => void;
  /** Coalescing window for text/thinking deltas in ms; 0 flushes synchronously per event. */
  deltaFlushMs?: number;
}

export interface EventBridge {
  usage: UsageTotals;
  stop: () => void;
}


interface ToolDetails {
  artifactId?: unknown;
  columns?: unknown;
  rowCount?: unknown;
  truncated?: unknown;
  previewRows?: unknown;
  auditId?: unknown;
  sql?: unknown;
  guard?: unknown;
  code?: unknown;
  message?: unknown;
  durationMs?: unknown;
  chartArtifactId?: unknown;
  points?: unknown;
  title?: unknown;
  spec?: unknown;
  excelArtifactId?: unknown;
  filename?: unknown;
  sheets?: unknown;
  totalRows?: unknown;
  reportId?: unknown;
  url?: unknown;
  skill?: unknown;
  script?: unknown;
  codeText?: unknown;
  inputArtifactIds?: unknown;
  status?: unknown;
  exitCode?: unknown;
  stdout?: unknown;
  stderr?: unknown;
  summary?: unknown;
  images?: unknown;
}

const MAX_TRACE_STDIO = 4_000;
const MAX_TRACE_CODE = 32_768;

function capText(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return value.length > limit ? `${value.slice(0, limit)}\n...[truncated]` : value;
}

function toCodeAnalysisStatus(
  details: ToolDetails | undefined,
  isError: boolean,
): "ok" | "error" | "timeout" | "rejected" {
  const s = details?.status;
  if (s === "ok" || s === "error" || s === "timeout" || s === "rejected") {
    return s;
  }
  if (!isError) return "ok";
  return details?.code === "SANDBOX_TIMEOUT" ? "timeout" : "error";
}

interface ToolResultLike {
  content?: unknown;
  details?: unknown;
}

const MAX_SUMMARY = 200;

function truncate(text: string): string {
  return text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY)}…` : text;
}

function asDetails(value: unknown): ToolDetails | undefined {
  return value !== null && typeof value === "object" ? (value as ToolDetails) : undefined;
}

function toolResultText(result: unknown): string {
  const content = (result as ToolResultLike | undefined)?.content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (part && typeof part === "object") {
      const block = part as { type?: unknown; text?: unknown };
      if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    }
  }
  return parts.join("\n");
}

function summarizeToolResult(result: unknown): string {
  const details = asDetails((result as ToolResultLike | undefined)?.details);
  if (details) {
    if (typeof details.message === "string" && details.message) return truncate(details.message);
    if (typeof details.rowCount === "number") return `${details.rowCount} 行`;
  }
  return truncate(toolResultText(result));
}

function sqlStatus(details: ToolDetails): "ok" | "rejected" | "error" {
  if (details.guard === "ok") return "ok";
  const code = typeof details.code === "string" ? details.code : "";
  return code === "SQL_ERROR" || code === "SQL_TIMEOUT" || code === "SQL_ABORTED" || code === "TOOL_ERROR"
    ? "error"
    : "rejected";
}

function previewRowsFromResult(result: unknown): unknown[][] {
  const text = toolResultText(result);
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return [];
    const rows = (parsed as { previewRows?: unknown }).previewRows;
    if (!Array.isArray(rows)) return [];
    return rows.filter((row): row is unknown[] => Array.isArray(row));
  } catch {
    return [];
  }
}

function assistantText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (part && typeof part === "object") {
      const block = part as { type?: unknown; text?: unknown };
      if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    }
  }
  return parts.join("\n");
}

/**
 * Translate one Pi session's events into the shared RunEvent union, persisting every
 * event before it reaches the live subscriber. A failed append is deliberately
 * swallowed: losing a stream frame is preferable to killing the agent run.
 */
export function bridgeSessionEvents(input: EventBridgeInput): EventBridge {
  const usage: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let streamedText = "";
  let completedText = "";
  // Reasoning arrives in stretches: the model thinks, calls a tool, then thinks
  // again. Each stretch is its own segment so the transcript keeps that shape.
  let thinkingSegments: string[] = [""];
  let ended = false;

  const flushMs = Math.max(0, input.deltaFlushMs ?? DEFAULT_DELTA_FLUSH_MS);
  let pendingDeltaType: "text_delta" | "thinking_delta" | null = null;
  let pendingDeltaText = "";
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const clearFlushTimer = (): void => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
  };

  const persistImmediate = (event: RunEvent): void => {
    try {
      const { seq } = appendRunEvent(input.db, {
        runId: input.runId,
        conversationId: input.conversationId,
        type: event.type,
        payload: event.payload,
      });
      if (event.type === "run_end") ended = true;
      input.emit({ ...event, seq } as RunEvent & { seq: number });
    } catch {
      // Persistence/streaming must never abort the run.
    }
  };

  const flushPendingDelta = (): void => {
    clearFlushTimer();
    if (!pendingDeltaType || !pendingDeltaText) {
      pendingDeltaType = null;
      pendingDeltaText = "";
      return;
    }
    const type = pendingDeltaType;
    const text = pendingDeltaText;
    pendingDeltaType = null;
    pendingDeltaText = "";
    persistImmediate({ type, payload: { text } });
  };

  const enqueueDelta = (type: "text_delta" | "thinking_delta", delta: string): void => {
    if (!delta) return;
    if (flushMs === 0) {
      persistImmediate({ type, payload: { text: delta } });
      return;
    }
    if (pendingDeltaType !== null && pendingDeltaType !== type) {
      flushPendingDelta();
    }
    pendingDeltaType = type;
    pendingDeltaText += delta;
    if (pendingDeltaText.length >= MAX_COALESCED_DELTA_CHARS) {
      flushPendingDelta();
      return;
    }
    if (flushTimer === undefined) {
      flushTimer = setTimeout(() => {
        flushTimer = undefined;
        flushPendingDelta();
      }, flushMs);
      flushTimer.unref?.();
    }
  };

  const persist = (event: RunEvent): void => {
    flushPendingDelta();
    persistImmediate(event);
  };

  const handle = (event: AgentSessionEvent): void => {
    switch (event.type) {
      case "message_update": {
        const update = event.assistantMessageEvent;
        if (update.type === "text_delta") {
          streamedText += update.delta;
          enqueueDelta("text_delta", update.delta);
        } else if (update.type === "thinking_delta") {
          const last = thinkingSegments.length - 1;
          thinkingSegments[last] = `${thinkingSegments[last] ?? ""}${update.delta}`;
          enqueueDelta("thinking_delta", update.delta);
        }
        return;
      }
      case "message_end": {
        const message = event.message;
        if (message.role !== "assistant") return;
        const text = assistantText(message);
        if (text) completedText += completedText ? `\n\n${text}` : text;
        usage.input += message.usage.input;
        usage.output += message.usage.output;
        usage.cacheRead += message.usage.cacheRead;
        usage.cacheWrite += message.usage.cacheWrite;
        const contextUsage = input.session.getContextUsage();
        if (contextUsage) {
          persist({
            type: "context_usage",
            payload: {
              tokens: contextUsage.tokens,
              contextWindow: contextUsage.contextWindow,
              percent: contextUsage.percent,
            },
          });
        }
        return;
      }
      case "tool_execution_start": {
        // Anything the model reasons next belongs to a new stretch.
        thinkingSegments.push("");
        persist({
          type: "tool_start",
          payload: { toolCallId: event.toolCallId, name: event.toolName, args: event.args },
        });
        return;
      }
      case "tool_execution_end": {
        const details = asDetails(event.result?.details);
        const durationMs = Math.max(0, Math.round(event.durationMs ?? Number(details?.durationMs ?? 0)));
        persist({
          type: "tool_end",
          payload: {
            toolCallId: event.toolCallId,
            name: event.toolName,
            isError: event.isError,
            durationMs,
            summary: summarizeToolResult(event.result),
            ...(details && typeof details.url === "string" ? { url: details.url } : {}),
          },
        });

        if (event.toolName === "make_chart") {
          if (
            !event.isError &&
            details &&
            typeof details.chartArtifactId === "string" &&
            details.chartArtifactId &&
            typeof details.points === "number" &&
            typeof details.title === "string" &&
            details.spec !== null &&
            typeof details.spec === "object" &&
            !Array.isArray(details.spec)
          ) {
            persist({
              type: "chart",
              payload: {
                chartArtifactId: details.chartArtifactId,
                spec: details.spec as Record<string, unknown>,
                points: details.points,
                title: details.title,
              },
            });
          }
          return;
        }

        if (event.toolName === "create_excel") {
          if (
            !event.isError &&
            details &&
            typeof details.excelArtifactId === "string" &&
            details.excelArtifactId
          ) {
            const parsed = excelWorkbookSpecSchema.safeParse({
              filename: details.filename,
              sheets: details.sheets,
              totalRows: details.totalRows,
            });
            if (parsed.success) {
              persist({
                type: "excel",
                payload: {
                  excelArtifactId: details.excelArtifactId,
                  filename: parsed.data.filename,
                  sheets: parsed.data.sheets,
                  totalRows: parsed.data.totalRows,
                },
              });
            }
          }
          return;
        }

        if (event.toolName === "create_report") {
          if (
            !event.isError &&
            details &&
            typeof details.reportId === "string" &&
            details.reportId &&
            typeof details.title === "string" &&
            details.title
          ) {
            persist({
              type: "report",
              payload: {
                reportId: details.reportId,
                title: details.title,
              },
            });
          }
          return;
        }

        if (event.toolName === "run_skill_script" || event.toolName === "python_analyze") {
          const isSkillScript = event.toolName === "run_skill_script";
          const inputIds = Array.isArray(details?.inputArtifactIds)
            ? details.inputArtifactIds.filter((v): v is string => typeof v === "string")
            : [];
          const imageArtifactIds: string[] = [];

          if (
            !event.isError &&
            details &&
            typeof details.artifactId === "string" &&
            details.artifactId &&
            typeof details.rowCount === "number" &&
            typeof details.truncated === "boolean"
          ) {
            const columns = Array.isArray(details.columns) ? details.columns : [];
            const rows = previewRowsFromResult(event.result);
            persist({
              type: "result",
              payload: {
                artifactId: details.artifactId,
                columns: columns as Column[],
                rows,
                rowCount: details.rowCount,
                truncated: details.truncated,
              },
            });
          }

          if (!event.isError && Array.isArray(details?.images)) {
            for (const rawImg of details.images) {
              if (!rawImg || typeof rawImg !== "object") continue;
              const img = rawImg as Record<string, unknown>;
              if (
                typeof img.artifactId !== "string" ||
                !img.artifactId ||
                typeof img.title !== "string" ||
                typeof img.sizeBytes !== "number"
              ) {
                continue;
              }
              imageArtifactIds.push(img.artifactId);
              persist({
                type: "image",
                payload: {
                  imageArtifactId: img.artifactId,
                  title: img.title,
                  mimeType: "image/png",
                  sizeBytes: img.sizeBytes,
                  ...(typeof img.width === "number" ? { width: img.width } : {}),
                  ...(typeof img.height === "number" ? { height: img.height } : {}),
                },
              });
            }
          }

          const stdout = capText(details?.stdout, MAX_TRACE_STDIO);
          const stderr = capText(details?.stderr, MAX_TRACE_STDIO);
          const code = capText(details?.codeText, MAX_TRACE_CODE);
          const errMsg = event.isError
            ? typeof details?.message === "string" && details.message
              ? details.message
              : summarizeToolResult(event.result)
            : undefined;

          persist({
            type: "code_analysis",
            payload: {
              toolCallId: event.toolCallId,
              mode: isSkillScript ? "skill_script" : "python",
              ...(typeof details?.title === "string" && details.title
                ? { title: details.title }
                : {}),
              ...(typeof details?.skill === "string" && details.skill
                ? { skill: details.skill }
                : {}),
              ...(typeof details?.script === "string" && details.script
                ? { script: details.script }
                : {}),
              ...(code ? { code } : {}),
              inputArtifactIds: inputIds,
              status: toCodeAnalysisStatus(details, event.isError),
              durationMs,
              ...(details && (typeof details.exitCode === "number" || details.exitCode === null)
                ? { exitCode: details.exitCode }
                : {}),
              ...(stdout ? { stdout } : {}),
              ...(stderr ? { stderr } : {}),
              ...(details?.summary !== undefined ? { summary: details.summary } : {}),
              ...(typeof details?.artifactId === "string" && details.artifactId
                ? { resultArtifactId: details.artifactId }
                : {}),
              ...(imageArtifactIds.length > 0 ? { imageArtifactIds } : {}),
              ...(typeof details?.auditId === "string" && details.auditId
                ? { auditId: details.auditId }
                : {}),
              ...(errMsg ? { error: errMsg } : {}),
            },
          });
          return;
        }

        if (event.toolName !== "db_query") return;
        if (!event.isError && details && details.guard === "ok") {
          const columns = Array.isArray(details.columns) ? details.columns : [];
          const rows = previewRowsFromResult(event.result);
          if (
            typeof details.artifactId === "string" &&
            typeof details.rowCount === "number" &&
            typeof details.truncated === "boolean"
          ) {
            persist({
              type: "result",
              payload: {
                artifactId: details.artifactId,
                columns: columns as Column[],
                rows,
                rowCount: details.rowCount,
                truncated: details.truncated,
                ...(typeof details.sql === "string" ? { sql: details.sql } : {}),
              },
            });
          }
        }
        if (typeof details?.sql === "string" && typeof details.auditId === "string" && details.auditId) {
          persist({
            type: "sql",
            payload: {
              sql: details.sql,
              auditId: details.auditId,
              status: sqlStatus(details),
            },
          });
        }
        return;
      }
      case "auto_retry_start": {
        // Flush any buffered deltas from the failed attempt before emitting retry.
        flushPendingDelta();
        // A retried attempt starts from scratch: the previous attempt's partial text
        // must not leak into the final assistant message or the live stream.
        streamedText = "";
        completedText = "";
        thinkingSegments = [""];
        persist({
          type: "retry",
          payload: {
            attempt: event.attempt,
            delayMs: event.delayMs,
            message: event.errorMessage,
          },
        });
        return;
      }
      case "compaction_end": {
        persist({
          type: "compaction",
          payload: {
            reason: event.reason,
            tokensBefore: event.result?.tokensBefore,
            tokensAfter: event.result?.estimatedTokensAfter,
          },
        });
        return;
      }
      case "agent_end": {
        const lastAssistant = [...event.messages]
          .reverse()
          .find((message) => message.role === "assistant");
        const fallback = lastAssistant?.role === "assistant" ? assistantText(lastAssistant) : "";
        const content = completedText || streamedText || fallback;
        // A failed attempt that will be retried is not part of the transcript: only the
        // final attempt's assistant_message is stored.
        const segments = thinkingSegments.map((segment) => segment.trim()).filter(Boolean);
        if (!event.willRetry && segments.length > 0) {
          persist({
            type: "thinking",
            payload: { content: segments.join("\n\n"), segments },
          });
        }
        if (!event.willRetry && content) {
          persist({ type: "assistant_message", payload: { content } });
        }
        persist({ type: "usage", payload: { ...usage } });
        if (event.willRetry) return;

        const stopReason = lastAssistant?.role === "assistant" ? lastAssistant.stopReason : undefined;
        const errorMessage =
          lastAssistant?.role === "assistant" ? lastAssistant.errorMessage : undefined;
        const status =
          stopReason === "aborted"
            ? "aborted"
            : stopReason === "error" || errorMessage
              ? "error"
              : "ok";
        persist({
          type: "run_end",
          payload: errorMessage ? { status, error: errorMessage } : { status },
        });
        return;
      }
      case "agent_settled": {
        if (event.aborted && !ended) {
          persist({ type: "run_end", payload: { status: "aborted" } });
        }
        return;
      }
      default:
        return;
    }
  };

  const unsubscribe = input.session.subscribe(handle);
  return {
    usage,
    stop: () => {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      flushPendingDelta();
    },
  };
}
