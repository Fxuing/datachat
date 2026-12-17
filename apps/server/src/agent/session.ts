import path from "node:path";
import { THINKING_LEVELS, type RunSemanticContext } from "@datachat/shared";
import {
  SessionManager,
  createAgentSession,
  type AgentSession,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/client.js";
import type { ConversationRow } from "../db/repositories/conversations.js";
import { listConversationFiles } from "../db/repositories/conversation-files.js";
import { listConversationAttachments } from "../db/repositories/conversation-attachments.js";
import { updateConversation } from "../db/repositories/conversations.js";
import { findDatasource } from "../db/repositories/datasources.js";
import type { MemoryUsageItem } from "../memory/recall.js";
import type { ArtifactStore } from "../services/artifacts.js";
import { defaultDriverRegistry, type DriverRegistry } from "../drivers/registry.js";
import type { PoolRegistry } from "./datasource/pool.js";
import { resolveConversationModel } from "./model-runtime.js";

import { resolveAgentCapabilities } from "./capabilities.js";
import { createConversationResources } from "./resources.js";
import type { QuestionBridge } from "./question-bridge.js";
import type { VisualCaptureBridge } from "./visual-capture-bridge.js";
import type { ScriptSandboxRunner } from "./skill-sandbox.js";
import type { AgentToolContext } from "./tools/context.js";
import { buildAgentTools } from "./tools/index.js";
import { enabledProviderIds } from "../services/llm-catalog.js";

type ConversationThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface CreateConversationSessionInput {
  db: Db;
  config: AppConfig;
  runtime: ModelRuntime;
  conversation: ConversationRow;
  userId: string;
  skillsDir?: string;
  canUseSkills: boolean;
  canUseMcp: boolean;
  canUseMemory: boolean;
  /** Receives the memories injected into a turn, for the run's trace. */
  onMemoryUsed?: (items: MemoryUsageItem[]) => void;
  /** Receives the semantic context injected into a turn, for the run's trace. */
  onSemanticUsed?: (context: RunSemanticContext) => void;
  canCreateReports: boolean;
  canExportData?: boolean;
  canRunSkillScripts?: boolean;
  canRunCodeAnalysis?: boolean;
  pools: PoolRegistry;
  artifacts: ArtifactStore;
  drivers?: DriverRegistry;
  sandboxRunner?: ScriptSandboxRunner;
  questionBridge: QuestionBridge;
  visualCaptureBridge?: VisualCaptureBridge;
  extraInstructions?: string;
}

export interface ConversationSessionResult {
  session: AgentSession;
  piSessionFile: string;
  /**
   * Shared tool context closed over by the custom tools. The runtime mutates `runId`
   * before every prompt so artifacts and audit rows belong to the current run.
   */
  toolContext: AgentToolContext;
}

function toThinkingLevel(value: string): ConversationThinkingLevel {
  return (THINKING_LEVELS as readonly string[]).includes(value)
    ? (value as ConversationThinkingLevel)
    : "off";
}

/**
 * Create (or reopen) the single Pi session owned by a conversation. The session is
 * persisted under `data/pi-sessions/<userId>` and its path is written back to the
 * conversation so later process restarts resume the same transcript.
 */
export async function createConversationSession(
  input: CreateConversationSessionInput,
): Promise<ConversationSessionResult> {
  const { conversation } = input;
  const isFileSession = conversation.sourceKind === "file";
  const drivers = input.drivers ?? defaultDriverRegistry;
  let datasourceId: string | null = null;
  let datasourceName: string;
  let datasourceType: string;
  let datasourceTypeLabel: string | undefined;
  let dialectGuidance: string | undefined;
  let database: string;

  if (isFileSession) {
    const files = listConversationFiles(input.db, conversation.id);
    if (files.length > 0) {
      datasourceName =
        files.length === 1
          ? files[0]!.fileName
          : `上传文件（${files.length} 个）`;
      datasourceType = "sqlite";
      database = "uploaded_files";
    } else {
      const attachments = listConversationAttachments(input.db, conversation.id);
      datasourceName =
        attachments.length === 1
          ? attachments[0]!.fileName
          : attachments.length > 1
            ? `上传附件（${attachments.length} 个）`
            : "上传文件";
      datasourceType = attachments.length > 0 ? "document" : "sqlite";
      database = attachments.length > 0 ? "uploaded_attachments" : "uploaded_files";
    }
  } else {
    const datasource = conversation.datasourceId
      ? findDatasource(input.db, conversation.datasourceId)
      : undefined;
    if (!datasource) throw new Error("会话绑定的数据源不存在");
    datasourceId = datasource.id;
    datasourceName = datasource.name;
    datasourceType = datasource.type;
    const driver = drivers.get(datasource.type);
    datasourceTypeLabel = driver?.manifest.label;
    dialectGuidance = driver?.dialect.promptGuidance;
    database = datasource.database;
  }

  const providerIds = enabledProviderIds(input.db);
  const model = resolveConversationModel(input.runtime, conversation.modelId, providerIds);
  const modelSupportsVision = Array.isArray(model.input) && model.input.includes("image");
  const capabilities = resolveAgentCapabilities({
    canUseSkills: input.canUseSkills,
    skillsDir: input.skillsDir,
    visualization: true,
    modelSupportsVision,
    canCreateReports: input.canCreateReports,
    canExportData: input.canExportData,
    canRunSkillScripts: input.canRunSkillScripts,
    canRunCodeAnalysis: input.canRunCodeAnalysis,
    skillScriptsEnabled: input.config.skillScriptsEnabled,
    codeAnalysisEnabled: input.config.codeAnalysisEnabled,
    hasSandboxRunner: Boolean(input.sandboxRunner),
    sourceKind: isFileSession ? "file" : "datasource",
    datasourceType,
  });

  const { loader, workspaceDir, eventBus } = await createConversationResources({
    db: input.db,
    config: input.config,
    conversationId: conversation.id,
    datasourceId,
    userId: input.userId,
    skillsDir: input.skillsDir,
    canUseSkills: input.canUseSkills,
    canUseMcp: input.canUseMcp,
    canUseMemory: input.canUseMemory,
    ...(input.onMemoryUsed ? { onMemoryUsed: input.onMemoryUsed } : {}),
    ...(input.onSemanticUsed ? { onSemanticUsed: input.onSemanticUsed } : {}),
    capabilities,
    datasourceName,
    datasourceType,
    ...(datasourceTypeLabel ? { datasourceTypeLabel } : {}),
    ...(dialectGuidance ? { dialectGuidance } : {}),
    ...(input.extraInstructions ? { extraInstructions: input.extraInstructions } : {}),
    database,
  });

  const toolContext: AgentToolContext = {
    db: input.db,
    config: input.config,
    pools: input.pools,
    artifacts: input.artifacts,
    drivers,
    ...(input.sandboxRunner ? { sandboxRunner: input.sandboxRunner } : {}),
    ...(input.visualCaptureBridge ? { visualCaptureBridge: input.visualCaptureBridge } : {}),
    userId: input.userId,
    conversationId: conversation.id,
    datasourceId,
    sourceKind: isFileSession ? "file" : "datasource",
    runId: "",
    // Without skills the read tool stays inside the empty conversation workspace.
    skillsDir: input.skillsDir ?? workspaceDir,
    modelSupportsVision,
    canRunCodeAnalysis: capabilities.codeAnalysis,
  };

  const sessionManager = conversation.piSessionFile
    ? SessionManager.open(conversation.piSessionFile, undefined, workspaceDir)
    : SessionManager.create(
        input.config.dataDir,
        path.join(input.config.dataDir, "pi-sessions", input.userId),
      );

  const { session } = await createAgentSession({
    cwd: workspaceDir,
    agentDir: input.config.agentDir,
    sessionManager,
    resourceLoader: loader,
    modelRuntime: input.runtime,
    model,
    thinkingLevel: toThinkingLevel(conversation.thinkingLevel),
    noTools: "builtin",
    customTools: buildAgentTools(toolContext, {
      canCreateReports: capabilities.reports,
      canExportData: capabilities.excelExport,
      canRunSkillScripts: capabilities.skillScripts,
      canRunCodeAnalysis: capabilities.codeAnalysis,
      canCaptureVisual: capabilities.visualCapture,
    }),
  });
  input.questionBridge.bind(eventBus);
  await session.bindExtensions({ uiContext: input.questionBridge.uiContext });

  const piSessionFile = session.sessionFile ?? sessionManager.getSessionFile();
  if (!piSessionFile) throw new Error("无法确定 Pi 会话文件路径");
  if (piSessionFile !== conversation.piSessionFile) {
    updateConversation(input.db, conversation.id, { piSessionFile });
  }

  return { session, piSessionFile, toolContext };
}
