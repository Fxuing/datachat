export interface PromptCapabilities {
  skills?: boolean;
  visualization?: boolean;
  visualCapture?: boolean;
  codeAnalysis?: boolean;
  excelExport?: boolean;
  reports?: boolean;
  fileExcel?: boolean;
  documentOnly?: boolean;
}

export interface ResolvedAgentCapabilities {
  skills: boolean;
  visualization: boolean;
  visualCapture: boolean;
  reports: boolean;
  excelExport: boolean;
  skillScripts: boolean;
  codeAnalysis: boolean;
  fileExcel: boolean;
  documentOnly: boolean;
}

export interface ResolveAgentCapabilitiesInput {
  canUseSkills?: boolean;
  skillsDir?: string;
  visualization?: boolean;
  modelSupportsVision?: boolean;
  canCreateReports?: boolean;
  canExportData?: boolean;
  canRunSkillScripts?: boolean;
  canRunCodeAnalysis?: boolean;
  skillScriptsEnabled?: boolean;
  codeAnalysisEnabled?: boolean;
  hasSandboxRunner?: boolean;
  sourceKind?: "datasource" | "file";
  datasourceType?: string;
}

/**
 * Single source of truth for which tools are registered and which prompt modules
 * are assembled for a session. All optional capabilities are Fail-Closed.
 */
export function resolveAgentCapabilities(
  input: ResolveAgentCapabilitiesInput,
): ResolvedAgentCapabilities {
  const skills = Boolean(input.canUseSkills && input.skillsDir);
  const visualization = input.visualization ?? true;
  return {
    skills,
    visualization,
    visualCapture: Boolean(visualization && input.modelSupportsVision === true),
    reports: input.canCreateReports === true,
    excelExport: input.canExportData === true,
    skillScripts: Boolean(
      skills &&
        input.canRunSkillScripts &&
        input.skillScriptsEnabled &&
        input.hasSandboxRunner,
    ),
    codeAnalysis: Boolean(
      input.canRunCodeAnalysis &&
        input.codeAnalysisEnabled &&
        input.hasSandboxRunner,
    ),
    fileExcel: input.sourceKind === "file" && input.datasourceType === "sqlite",
    documentOnly: input.sourceKind === "file" && input.datasourceType === "document",
  };
}
