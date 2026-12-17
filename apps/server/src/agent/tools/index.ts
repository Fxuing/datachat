import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { isFileToolContext, type AgentToolContext } from "./context.js";
import { createDbExplainTool } from "./db-explain.js";
import { createDbQueryTool } from "./db-query.js";
import { createDbSchemaTool } from "./db-schema.js";
import { createExcelTool } from "./create-excel.js";
import { createInspectExcelTool } from "./inspect-excel.js";
import { createListArtifactsTool } from "./list-artifacts.js";
import { createMakeChartTool } from "./make-chart.js";
import { createCaptureVisualTool } from "./capture-visual.js";
import { createPythonAnalyzeTool } from "./python-analyze.js";
import { createReportTool } from "./create-report.js";
import { createRunSkillScriptTool } from "./run-skill-script.js";
import { createSandboxReadTool } from "./sandbox-read.js";
import {
  createInspectAttachmentImageTool,
  createListAttachmentsTool,
  createReadAttachmentTool,
  createSearchAttachmentTool,
} from "./attachments.js";

/**
 * Tools available to the DataChat agent. Every tool closes over the current
 * conversation's ids, so no tool takes a datasource id from the model.
 */
export interface AgentToolOptions {
  /** Fail closed: only an explicit grant enables report creation. */
  canCreateReports?: boolean;
  /** Fail closed: only an explicit `export.data` grant enables Excel workbook creation. */
  canExportData?: boolean;
  /** Fail closed: only `skill.script.run` + enabled sandbox exposes `run_skill_script`. */
  canRunSkillScripts?: boolean;
  /** Fail closed: only `analysis.code.run` + enabled sandbox exposes `python_analyze`. */
  canRunCodeAnalysis?: boolean;
  /** Fail closed: only vision-capable sessions with visualization enabled expose `capture_visual`. */
  canCaptureVisual?: boolean;
}

export function buildAgentTools(
  ctx: AgentToolContext,
  options: AgentToolOptions = {},
): ToolDefinition[] {
  const tools = [
    createSandboxReadTool(ctx),
    createDbSchemaTool(ctx) as ToolDefinition,
    createDbQueryTool(ctx) as ToolDefinition,
    createDbExplainTool(ctx) as ToolDefinition,
    createMakeChartTool(ctx) as ToolDefinition,
    createListArtifactsTool(ctx) as ToolDefinition,
    createListAttachmentsTool(ctx) as ToolDefinition,
    createReadAttachmentTool(ctx) as ToolDefinition,
    createSearchAttachmentTool(ctx) as ToolDefinition,
    createInspectAttachmentImageTool(ctx) as ToolDefinition,
  ];
  if (isFileToolContext(ctx)) {
    tools.push(createInspectExcelTool(ctx) as ToolDefinition);
  }
  if (options.canCreateReports === true) {
    tools.push(createReportTool(ctx) as ToolDefinition);
  }
  if (options.canExportData === true) {
    tools.push(createExcelTool(ctx) as ToolDefinition);
  }
  if (
    options.canRunSkillScripts === true &&
    ctx.config?.skillScriptsEnabled === true &&
    Boolean(ctx.sandboxRunner)
  ) {
    tools.push(createRunSkillScriptTool(ctx) as ToolDefinition);
  }
  if (
    options.canRunCodeAnalysis === true &&
    ctx.config?.codeAnalysisEnabled === true &&
    Boolean(ctx.sandboxRunner)
  ) {
    tools.push(createPythonAnalyzeTool(ctx) as ToolDefinition);
  }
  if (options.canCaptureVisual === true) {
    tools.push(createCaptureVisualTool(ctx) as ToolDefinition);
  }
  return tools;
}

export type { AgentToolContext } from "./context.js";
