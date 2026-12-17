import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import type { AppConfig } from "../../config.js";
import type { Db } from "../../db/client.js";
import type { ArtifactStore } from "../../services/artifacts.js";
import type { ScopeDepartmentOverride } from "../../services/data-scope.js";
import type { QueryLimitsOverride } from "../../services/query-service.js";
import type { DriverRegistry } from "../../drivers/registry.js";
import type { PoolRegistry } from "../datasource/pool.js";
import type { ScriptSandboxRunner } from "../skill-sandbox.js";
import type { VisualCaptureBridge } from "../visual-capture-bridge.js";

/**
 * Everything a tool may touch. The ids are captured from the conversation/run
 * that built the tool set, so the model can never choose a datasource itself.
 */
export interface AgentToolContext {
  db: Db;
  config: AppConfig;
  pools: PoolRegistry;
  artifacts: ArtifactStore;
  drivers?: DriverRegistry;
  /** Isolated Python sandbox runner; present only when enabled and configured. */
  sandboxRunner?: ScriptSandboxRunner;
  /** Optional bridge for requesting browser-rendered visual captures mid-run. */
  visualCaptureBridge?: VisualCaptureBridge;
  userId: string;
  conversationId: string;
  datasourceId: string | null;
  sourceKind?: "datasource" | "file";
  runId: string;
  /** Per-conversation materialized skills (`data/skills/<conversationId>`). */
  skillsDir: string;
  /** True when the active session model accepts image input blocks. */
  modelSupportsVision?: boolean;
  /** True when `python_analyze` is enabled for this session. */
  canRunCodeAnalysis?: boolean;
  /** Per-run department scope override (Open Platform endUser context). */
  scopeDepartmentOverride?: ScopeDepartmentOverride;
  /** Per-run tighter query limits override (Open Platform app policy). */
  queryLimitsOverride?: QueryLimitsOverride;
}

export function isFileToolContext(ctx: AgentToolContext): boolean {
  return ctx.sourceKind === "file" || ctx.datasourceId === null;
}

export function textResult<TDetails>(text: string, details: TDetails): AgentToolResult<TDetails> {
  return { content: [{ type: "text", text }], details };
}

/**
 * Tool failures are part of the model-visible conversation, so they are
 * returned as `isError` content instead of being thrown into the agent loop.
 */
export function errorResult<TDetails>(
  code: string,
  message: string,
  details: TDetails,
): AgentToolResult<TDetails> {
  return {
    content: [{ type: "text", text: safeJsonStringify({ code, message }) }],
    details,
    isError: true,
  };
}

/** JSON.stringify with the driver values that would otherwise throw or lose meaning. */
export function safeJsonStringify(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") return item.toString();
    if (item instanceof Date) return item.toISOString();
    if (Buffer.isBuffer(item)) return item.toString("base64");
    return item;
  });
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
