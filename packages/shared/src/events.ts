import { z } from "zod";

/**
 * Result/chart column metadata shared by the tool layer (Plan 1 `ColumnInfo`) and
 * the browser, so event payloads and artifact JSON use one vocabulary.
 */
export const columnTypeSchema = z.enum(["number", "string", "boolean", "date", "json", "unknown"]);
export type ColumnType = z.infer<typeof columnTypeSchema>;

export const columnSchema = z.object({
  name: z.string(),
  type: columnTypeSchema,
});
export type Column = z.infer<typeof columnSchema>;

export const EXCEL_MAX_SHEETS = 10;
export const EXCEL_MAX_FILENAME_LENGTH = 100;
export const EXCEL_MAX_SHEET_NAME_LENGTH = 31;

export const excelSheetSpecSchema = z.object({
  name: z.string(),
  artifactId: z.string(),
  rowCount: z.number().int().nonnegative(),
});
export type ExcelSheetSpec = z.infer<typeof excelSheetSpecSchema>;

export const excelWorkbookSpecSchema = z.object({
  filename: z.string(),
  sheets: z.array(excelSheetSpecSchema).min(1).max(EXCEL_MAX_SHEETS),
  totalRows: z.number().int().nonnegative(),
});
export type ExcelWorkbookSpec = z.infer<typeof excelWorkbookSpecSchema>;

export const imageArtifactSpecSchema = z.object({
  title: z.string(),
  mimeType: z.literal("image/png"),
  sizeBytes: z.number().int().nonnegative(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});
export type ImageArtifactSpec = z.infer<typeof imageArtifactSpecSchema>;

/**
 * Stream event model (spec §5.7). One event per run_events row; the server adds
 * `seq` when persisting (spec: `RunEvent & { seq: number }`), so it is not part of
 * this union. `assistant_message` is the history-aggregation event persisted when
 * a run finishes.
 */
/** One memory the agent was given for a turn. */
export const runMemorySchema = z.object({
  id: z.string(),
  kind: z.enum(["profile", "instruction", "preference", "fact"]),
  /** The memory text as it was injected; already capped by the recall budget. */
  content: z.string(),
  /** Always-on core memory, rather than one recalled for this question. */
  core: z.boolean(),
  /** Human label for the scope ("全局" or the datasource name), when known. */
  scope: z.string().optional(),
});

export type RunMemory = z.infer<typeof runMemorySchema>;

export const runSemanticMetricSchema = z.object({
  id: z.string(),
  name: z.string(),
  tableName: z.string().nullable().optional(),
  sqlExpression: z.string(),
  defaultFilters: z.array(z.string()).default([]),
  timeColumn: z.string().nullable().optional(),
  unit: z.string().nullable().optional(),
});
export type RunSemanticMetric = z.infer<typeof runSemanticMetricSchema>;

export const runSemanticRelationSchema = z.object({
  id: z.string(),
  leftTable: z.string(),
  leftColumn: z.string(),
  rightTable: z.string(),
  rightColumn: z.string(),
  joinType: z.enum(["inner", "left", "right"]),
});
export type RunSemanticRelation = z.infer<typeof runSemanticRelationSchema>;

export const runSemanticExampleSchema = z.object({
  id: z.string(),
  question: z.string(),
  tables: z.array(z.string()).default([]),
});
export type RunSemanticExample = z.infer<typeof runSemanticExampleSchema>;

/** Semantic context (metrics, relations & Few-Shot SQL examples) recalled into a turn. */
export const runSemanticContextSchema = z.object({
  metrics: z.array(runSemanticMetricSchema).default([]),
  relations: z.array(runSemanticRelationSchema).default([]),
  examples: z.array(runSemanticExampleSchema).default([]),
});
export type RunSemanticContext = z.infer<typeof runSemanticContextSchema>;

export const runAttachmentSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  fileType: z.enum(["docx", "pdf", "txt", "md", "image"]),
  sizeBytes: z.number().int().nonnegative(),
  pageCount: z.number().int().nonnegative().optional(),
  imageCount: z.number().int().nonnegative().optional(),
  scannedPagesCount: z.number().int().nonnegative().optional(),
  hasVisualContent: z.boolean().optional(),
});
export type RunAttachment = z.infer<typeof runAttachmentSchema>;

export const visualCaptureTargetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("artifact"),
    artifactId: z.string().min(1),
    artifactKind: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("mermaid"),
    source: z.string().min(1),
  }),
  z.object({
    kind: z.literal("report"),
    reportId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("custom"),
    renderer: z.string().min(1),
    payload: z.record(z.unknown()).optional(),
  }),
]);
export type VisualCaptureTarget = z.infer<typeof visualCaptureTargetSchema>;

export const visualCaptureRequestPayloadSchema = z.object({
  requestId: z.string().min(1),
  toolCallId: z.string().min(1),
  target: visualCaptureTargetSchema,
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  theme: z.enum(["light", "dark", "auto"]).optional(),
});
export type VisualCaptureRequestPayload = z.infer<typeof visualCaptureRequestPayloadSchema>;

export const runEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("run_queued"),
    payload: z.object({ position: z.number().int().min(1) }),
  }),
  z.object({
    type: z.literal("run_start"),
    payload: z.object({ startedAt: z.number().int() }),
  }),
  z.object({
    type: z.literal("user_message"),
    payload: z.object({
      content: z.string(),
      skill: z.string().optional(),
      attachments: z.array(runAttachmentSchema).optional(),
    }),
  }),
  z.object({
    type: z.literal("assistant_message"),
    payload: z.object({ content: z.string() }),
  }),
  z.object({
    type: z.literal("text_delta"),
    payload: z.object({ text: z.string() }),
  }),
  z.object({
    type: z.literal("thinking_delta"),
    payload: z.object({ text: z.string() }),
  }),
  /** Final thinking transcript, persisted once per run for reloaded histories. */
  z.object({
    type: z.literal("thinking"),
    payload: z.object({
      content: z.string(),
      /** The same text split where a tool call interrupted the reasoning.
       *
       * Absent on rows written before the split existed; readers fall back to
       * treating `content` as one segment. */
      segments: z.array(z.string()).optional(),
    }),
  }),
  /** Memories the memory extension put into this turn's system prompt. */
  z.object({
    type: z.literal("memory_used"),
    payload: z.object({ memories: z.array(runMemorySchema) }),
  }),
  /** Semantic layer context injected into this turn's system prompt. */
  z.object({
    type: z.literal("semantic_used"),
    payload: runSemanticContextSchema,
  }),
  z.object({
    type: z.literal("tool_start"),
    payload: z.object({
      toolCallId: z.string(),
      name: z.string(),
      args: z.unknown(),
    }),
  }),
  z.object({
    type: z.literal("tool_end"),
    payload: z.object({
      toolCallId: z.string(),
      name: z.string(),
      isError: z.boolean(),
      durationMs: z.number().int().nonnegative(),
      summary: z.string(),
      url: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal("question"),
    payload: z.object({
      toolCallId: z.string(),
      questions: z.array(
        z.object({
          question: z.string(),
          header: z.string(),
          multiSelect: z.boolean(),
          options: z.array(
            z.object({
              label: z.string(),
              description: z.string(),
              hasPreview: z.boolean().default(false),
            }),
          ),
        }),
      ),
    }),
  }),
  z.object({
    type: z.literal("question_resolved"),
    payload: z.object({
      toolCallId: z.string(),
      ok: z.boolean(),
      code: z.string().optional(),
      reason: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal("visual_capture_request"),
    payload: visualCaptureRequestPayloadSchema,
  }),
  z.object({
    type: z.literal("context_usage"),
    payload: z.object({
      tokens: z.number().int().nonnegative().nullable(),
      contextWindow: z.number().int().positive(),
      percent: z.number().min(0).max(100).nullable(),
    }),
  }),
  z.object({
    type: z.literal("sql"),
    payload: z.object({
      sql: z.string(),
      auditId: z.string(),
      status: z.enum(["ok", "rejected", "error"]),
    }),
  }),
  z.object({
    type: z.literal("result"),
    payload: z.object({
      artifactId: z.string(),
      columns: z.array(columnSchema),
      rows: z.array(z.array(z.unknown())),
      rowCount: z.number().int().nonnegative(),
      truncated: z.boolean(),
      /** The guarded statement that produced this result, for UI context. */
      sql: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal("chart"),
    payload: z.object({
      chartArtifactId: z.string(),
      // ECharts option; kept as a JSON object because shared does not depend on echarts.
      spec: z.record(z.unknown()),
      points: z.number().int().nonnegative(),
      title: z.string(),
    }),
  }),
  z.object({
    type: z.literal("excel"),
    payload: z.object({
      excelArtifactId: z.string(),
      filename: z.string(),
      sheets: z.array(excelSheetSpecSchema),
      totalRows: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    type: z.literal("image"),
    payload: z.object({
      imageArtifactId: z.string(),
      title: z.string(),
      mimeType: z.literal("image/png"),
      sizeBytes: z.number().int().nonnegative(),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
    }),
  }),
  z.object({
    type: z.literal("code_analysis"),
    payload: z.object({
      toolCallId: z.string(),
      mode: z.enum(["python", "skill_script"]),
      title: z.string().optional(),
      skill: z.string().optional(),
      script: z.string().optional(),
      code: z.string().optional(),
      inputArtifactIds: z.array(z.string()),
      status: z.enum(["ok", "error", "timeout", "rejected"]),
      durationMs: z.number().int().nonnegative(),
      exitCode: z.number().int().nullable().optional(),
      stdout: z.string().optional(),
      stderr: z.string().optional(),
      summary: z.unknown().optional(),
      resultArtifactId: z.string().optional(),
      imageArtifactIds: z.array(z.string()).optional(),
      auditId: z.string().optional(),
      error: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal("report"),
    payload: z.object({ reportId: z.string(), title: z.string() }),
  }),
  z.object({
    type: z.literal("retry"),
    payload: z.object({
      attempt: z.number().int().min(1),
      delayMs: z.number().int().nonnegative(),
      message: z.string(),
    }),
  }),
  z.object({
    type: z.literal("compaction"),
    payload: z.object({
      reason: z.string(),
      tokensBefore: z.number().int().nonnegative().optional(),
      tokensAfter: z.number().int().nonnegative().optional(),
    }),
  }),
  z.object({
    type: z.literal("usage"),
    payload: z.object({
      input: z.number().int().nonnegative(),
      output: z.number().int().nonnegative(),
      cacheRead: z.number().int().nonnegative(),
      cacheWrite: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    type: z.literal("run_end"),
    payload: z.object({
      status: z.enum(["ok", "error", "aborted"]),
      error: z.string().optional(),
    }),
  }),
]);
export type RunEvent = z.infer<typeof runEventSchema>;
export type RunEventType = RunEvent["type"];

export interface RunEventsPollItem {
  seq: number;
  event: RunEvent;
}

export interface RunEventsPollResponse {
  runId: string;
  status: "queued" | "running" | "ok" | "error" | "aborted";
  events: RunEventsPollItem[];
  lastSeq: number;
  hasMore: boolean;
  done: boolean;
}
