import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  DEFAULT_REASONING_THINKING_LEVELS,
  normalizeThinkingLevels,
  supportedThinkingLevelsFromModel,
  type ThinkingLevel,
} from "@datachat/shared";
import type { LlmProviderModel } from "../db/repositories/llm-providers.js";

export interface ModelThinkingCapabilities {
  reasoning: boolean;
  thinkingLevels: ThinkingLevel[];
}

export interface BuiltinThinkingCatalog {
  byFullId: Map<string, ThinkingLevel[]>;
  byBareId: Map<string, ThinkingLevel[]>;
  byNormalizedBareId: Map<string, ThinkingLevel[]>;
  visionByFullId: Map<string, boolean>;
  visionByBareId: Map<string, boolean>;
  visionByNormalizedBareId: Map<string, boolean>;
}

const FIRST_PARTY_PROVIDERS = new Set([
  "openai",
  "anthropic",
  "deepseek",
  "zai",
  "moonshotai",
  "google",
  "xai",
  "mistral",
  "minimax",
  "qwen-token-plan",
]);

const AGGREGATOR_PROVIDERS = new Set([
  "openrouter",
  "huggingface",
  "vercel-ai-gateway",
  "fireworks",
  "groq",
  "cerebras",
  "together",
]);

function providerRank(providerId: string): number {
  if (FIRST_PARTY_PROVIDERS.has(providerId)) return 3;
  if (AGGREGATOR_PROVIDERS.has(providerId)) return 2;
  return 1;
}

function stripOrgPrefix(id: string): string {
  const lower = id.trim().toLowerCase();
  const slash = lower.lastIndexOf("/");
  return slash >= 0 ? lower.slice(slash + 1) : lower;
}

function stripDeploymentSuffixes(bareId: string): string {
  return bareId
    .replace(/:(free|beta|batch|exacto|thinking)$/u, "")
    .replace(/-(fp8|fp16|bf16|int8|int4|awq|gptq|gguf|sg|us|eu|cn)$/u, "");
}

const NOOP_CREDENTIAL_STORE: NonNullable<
  NonNullable<Parameters<typeof ModelRuntime.create>[0]>["credentials"]
> = {
  read: async () => undefined,
  list: async () => [],
  modify: async () => undefined,
  delete: async () => undefined,
};

let catalogPromise: Promise<BuiltinThinkingCatalog> | undefined;
let cachedCatalog: BuiltinThinkingCatalog | undefined;

function buildBuiltinCatalog(runtime: ModelRuntime): BuiltinThinkingCatalog {
  const byFullId = new Map<string, { rank: number; levels: ThinkingLevel[] }>();
  const byBareId = new Map<string, { rank: number; levels: ThinkingLevel[] }>();
  const byNormalizedBareId = new Map<string, { rank: number; levels: ThinkingLevel[] }>();
  const visionByFullId = new Map<string, { rank: number; vision: boolean }>();
  const visionByBareId = new Map<string, { rank: number; vision: boolean }>();
  const visionByNormalizedBareId = new Map<string, { rank: number; vision: boolean }>();

  const setIfBetter = (
    target: Map<string, { rank: number; levels: ThinkingLevel[] }>,
    key: string,
    rank: number,
    levels: ThinkingLevel[],
  ) => {
    if (!key) return;
    const current = target.get(key);
    if (!current || rank > current.rank) {
      target.set(key, { rank, levels });
    }
  };

  const setVisionIfBetter = (
    target: Map<string, { rank: number; vision: boolean }>,
    key: string,
    rank: number,
    vision: boolean,
  ) => {
    if (!key) return;
    const current = target.get(key);
    if (!current || rank > current.rank || (rank === current.rank && vision)) {
      target.set(key, { rank, vision });
    }
  };

  for (const model of runtime.getModels()) {
    const levels = supportedThinkingLevelsFromModel(model);
    const hasVision = Array.isArray(model.input) && model.input.includes("image");
    const rank = providerRank(String(model.provider));
    const full = model.id.trim().toLowerCase();
    const bare = stripOrgPrefix(full);
    const normalized = stripDeploymentSuffixes(bare);
    setIfBetter(byFullId, full, rank, levels);
    setIfBetter(byBareId, bare, rank, levels);
    setIfBetter(byNormalizedBareId, normalized, rank, levels);
    setVisionIfBetter(visionByFullId, full, rank, hasVision);
    setVisionIfBetter(visionByBareId, bare, rank, hasVision);
    setVisionIfBetter(visionByNormalizedBareId, normalized, rank, hasVision);
  }

  return {
    byFullId: new Map([...byFullId.entries()].map(([k, v]) => [k, v.levels])),
    byBareId: new Map([...byBareId.entries()].map(([k, v]) => [k, v.levels])),
    byNormalizedBareId: new Map(
      [...byNormalizedBareId.entries()].map(([k, v]) => [k, v.levels]),
    ),
    visionByFullId: new Map([...visionByFullId.entries()].map(([k, v]) => [k, v.vision])),
    visionByBareId: new Map([...visionByBareId.entries()].map(([k, v]) => [k, v.vision])),
    visionByNormalizedBareId: new Map(
      [...visionByNormalizedBareId.entries()].map(([k, v]) => [k, v.vision]),
    ),
  };
}

/**
 * Loads Pi's built-in 1,500+ model catalog purely in memory (zero disk/network I/O)
 * to resolve thinking capabilities for well-known models across any custom gateway.
 */
export async function getBuiltinThinkingCatalog(): Promise<BuiltinThinkingCatalog> {
  if (cachedCatalog) return cachedCatalog;
  if (!catalogPromise) {
    catalogPromise = ModelRuntime.create({
      credentials: NOOP_CREDENTIAL_STORE,
      modelsPath: null,
      refreshOnCreate: false,
    })
      .then((runtime) => {
        const catalog = buildBuiltinCatalog(runtime);
        cachedCatalog = catalog;
        return catalog;
      })
      .catch((error: unknown) => {
        catalogPromise = undefined;
        throw error;
      });
  }
  return catalogPromise;
}

export function getCachedBuiltinThinkingCatalog(): BuiltinThinkingCatalog | undefined {
  return cachedCatalog;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readBoolean(...candidates: unknown[]): boolean | undefined {
  for (const value of candidates) {
    if (typeof value === "boolean") return value;
  }
  return undefined;
}

function readLevelsArray(...candidates: unknown[]): ThinkingLevel[] | undefined {
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) continue;
    const normalized = normalizeThinkingLevels(candidate);
    if (normalized.length > 0) return normalized;
  }
  return undefined;
}

/** Reads explicit reasoning / thinking metadata from an upstream `/models` entry. */
export function readUpstreamThinkingCapabilities(record: Record<string, unknown>): {
  reasoning?: boolean;
  thinkingLevels?: ThinkingLevel[];
} {
  const capabilities = asRecord(record.capabilities);
  const architecture = asRecord(record.architecture);

  const thinkingLevels = readLevelsArray(
    record.thinking_levels,
    record.supported_reasoning_efforts,
    record.reasoning_efforts,
    capabilities?.thinking_levels,
    capabilities?.reasoning_efforts,
  );
  if (thinkingLevels) {
    return {
      reasoning: thinkingLevels.some((level) => level !== "off"),
      thinkingLevels,
    };
  }

  const explicitReasoning = readBoolean(
    record.reasoning,
    record.supports_reasoning,
    record.supports_thinking,
    record.thinking,
    capabilities?.reasoning,
    capabilities?.thinking,
    architecture?.reasoning,
  );
  if (explicitReasoning !== undefined) {
    return { reasoning: explicitReasoning };
  }

  const supportedParameters = record.supported_parameters;
  if (Array.isArray(supportedParameters) && supportedParameters.length > 0) {
    const hasReasoningParam = supportedParameters.some(
      (param) =>
        param === "reasoning" ||
        param === "include_reasoning" ||
        param === "reasoning_effort",
    );
    return { reasoning: hasReasoningParam };
  }

  return {};
}

function lookupBuiltinCatalog(
  modelId: string,
  catalog: BuiltinThinkingCatalog,
): ThinkingLevel[] | undefined {
  const full = modelId.trim().toLowerCase();
  if (!full) return undefined;
  const bare = stripOrgPrefix(full);
  const normalized = stripDeploymentSuffixes(bare);
  return (
    catalog.byFullId.get(full) ??
    catalog.byBareId.get(bare) ??
    catalog.byNormalizedBareId.get(normalized)
  );
}

/**
 * Infers thinking levels from Pi's built-in catalog first, then by model-ID family
 * heuristics (e.g., private vLLM/SGLang deployments like `Qwen/Qwen4-35B-A3B-FP8`).
 */
export function inferThinkingCapabilitiesFromId(
  modelId: string,
  catalog?: BuiltinThinkingCatalog,
): ModelThinkingCapabilities {
  if (catalog) {
    const matched = lookupBuiltinCatalog(modelId, catalog);
    if (matched) {
      return {
        reasoning: matched.some((level) => level !== "off"),
        thinkingLevels: [...matched],
      };
    }
  }

  const bare = stripDeploymentSuffixes(stripOrgPrefix(modelId));
  if (!bare) return { reasoning: false, thinkingLevels: ["off"] };

  if (bare.includes("-instruct") && !bare.includes("thinking") && !bare.includes("reason")) {
    return { reasoning: false, thinkingLevels: ["off"] };
  }
  if (
    /^(gpt-3\.5|gpt-4o|gpt-4\.1|gpt-4-|gpt-4$|claude-3-(haiku|sonnet|opus)|claude-3[.-]5-|qwen2(\.5)?-|qwen3-coder|deepseek-v2|deepseek-coder|llama-3|llama3|mistral-)/.test(
      bare,
    )
  ) {
    return { reasoning: false, thinkingLevels: ["off"] };
  }

  if (/claude-(opus-4[.-][78]|sonnet-5)/.test(bare)) {
    return {
      reasoning: true,
      thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    };
  }
  if (/claude-(opus|sonnet)-4[.-]6/.test(bare)) {
    return {
      reasoning: true,
      thinkingLevels: ["off", "minimal", "low", "medium", "high", "max"],
    };
  }
  if (/claude-(3[.-]7|opus-4|sonnet-4|haiku-4)/.test(bare)) {
    return {
      reasoning: true,
      thinkingLevels: ["off", "minimal", "low", "medium", "high"],
    };
  }
  if (/^(o1|o3|o4)($|[-.])/.test(bare)) {
    return { reasoning: true, thinkingLevels: ["low", "medium", "high"] };
  }
  if (/^gpt-5/.test(bare)) {
    return {
      reasoning: true,
      thinkingLevels: ["off", "minimal", "low", "medium", "high"],
    };
  }
  if (/^(qwen3(\.[0-9]+)?|qwen4(\.[0-9]+)?|qwq)($|[-.])/.test(bare)) {
    return { reasoning: true, thinkingLevels: [...DEFAULT_REASONING_THINKING_LEVELS] };
  }
  if (
    /^(deepseek-(r1|reasoner|v3\.2|v4)|glm-(4\.7|5)|kimi-k(2\.[5-9]|3)|grok-(3-mini|4)|minimax-m[12]|magistral)/.test(
      bare,
    )
  ) {
    return { reasoning: true, thinkingLevels: [...DEFAULT_REASONING_THINKING_LEVELS] };
  }
  if (/^gemini-(2\.5|3)/.test(bare)) {
    return {
      reasoning: true,
      thinkingLevels: ["off", "minimal", "low", "medium", "high"],
    };
  }
  if (/(thinking|reasoner|-r1($|-))/.test(bare)) {
    return { reasoning: true, thinkingLevels: [...DEFAULT_REASONING_THINKING_LEVELS] };
  }

  return { reasoning: false, thinkingLevels: ["off"] };
}

/**
 * Resolves effective thinking capabilities for a stored/configured provider model:
 * explicit `thinkingLevels` -> explicit `reasoning: false` -> explicit `reasoning: true`
 * enriched by catalog/heuristics -> automatic catalog/heuristics inference.
 */
export function resolveModelThinkingCapabilities(
  model: Pick<LlmProviderModel, "id" | "reasoning" | "thinkingLevels">,
  catalog?: BuiltinThinkingCatalog,
): ModelThinkingCapabilities {
  if (Array.isArray(model.thinkingLevels) && model.thinkingLevels.length > 0) {
    const normalized = normalizeThinkingLevels(model.thinkingLevels);
    if (normalized.length > 0) {
      return {
        reasoning: normalized.some((level) => level !== "off"),
        thinkingLevels: normalized,
      };
    }
  }
  if (model.reasoning === false) {
    return { reasoning: false, thinkingLevels: ["off"] };
  }
  const inferred = inferThinkingCapabilitiesFromId(model.id, catalog);
  if (model.reasoning === true) {
    return inferred.reasoning
      ? inferred
      : { reasoning: true, thinkingLevels: [...DEFAULT_REASONING_THINKING_LEVELS] };
  }
  return inferred;
}

function readModalityArrayHasImage(...candidates: unknown[]): boolean | undefined {
  for (const candidate of candidates) {
    if (!Array.isArray(candidate) || candidate.length === 0) continue;
    const strings = candidate
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    if (strings.length === 0) continue;
    if (strings.some((item) => item === "image" || item === "images" || item === "vision")) {
      return true;
    }
    return false;
  }
  return undefined;
}

/** Reads explicit vision / image input metadata from an upstream `/models` entry. */
export function readUpstreamVisionCapability(
  record: Record<string, unknown>,
): boolean | undefined {
  const capabilities = asRecord(record.capabilities);
  const architecture = asRecord(record.architecture);
  const modalities = asRecord(record.modalities);

  const explicitVision = readBoolean(
    record.vision,
    record.supports_vision,
    record.multimodal,
    capabilities?.vision,
    capabilities?.image_input,
    capabilities?.multimodal,
  );
  if (explicitVision !== undefined) {
    return explicitVision;
  }

  const modalityArray = readModalityArrayHasImage(
    record.input_modalities,
    architecture?.input_modalities,
    modalities?.input,
    record.input,
  );
  if (modalityArray !== undefined) {
    return modalityArray;
  }

  const modalityString = architecture?.modality;
  if (typeof modalityString === "string" && modalityString.trim()) {
    const inputSide = modalityString.split("->")[0]?.toLowerCase() ?? "";
    if (inputSide.includes("image")) return true;
    if (inputSide.includes("text")) return false;
  }

  return undefined;
}

function lookupBuiltinVision(
  modelId: string,
  catalog: BuiltinThinkingCatalog,
): boolean | undefined {
  const full = modelId.trim().toLowerCase();
  if (!full) return undefined;
  const bare = stripOrgPrefix(full);
  const normalized = stripDeploymentSuffixes(bare);
  return (
    catalog.visionByFullId?.get(full) ??
    catalog.visionByBareId?.get(bare) ??
    catalog.visionByNormalizedBareId?.get(normalized)
  );
}

/**
 * Infers vision capability from Pi's built-in catalog first, then by model-ID family
 * heuristics. Unknown models fail closed (`false`) so text-only models never receive images.
 */
export function inferVisionCapabilityFromId(
  modelId: string,
  catalog?: BuiltinThinkingCatalog,
): boolean {
  if (catalog) {
    const matched = lookupBuiltinVision(modelId, catalog);
    if (matched !== undefined) return matched;
  }

  const bare = stripDeploymentSuffixes(stripOrgPrefix(modelId));
  if (!bare) return false;

  if (/^(deepseek-(r1|v2|v3|v4|chat|coder|reasoner)|qwen3-coder)/.test(bare)) {
    return false;
  }

  if (
    /^(gpt-4o|gpt-4\.1|gpt-4-vision|gpt-4-turbo|gpt-5|o3|o4)($|[-.])/.test(bare) ||
    /^claude-(3([.-]5|[.-]7)?-(sonnet|opus|haiku)|4|opus-4|sonnet-4|haiku-4)/.test(bare) ||
    /^gemini-(1\.5|2|3|4)/.test(bare) ||
    /^(qwen(2(\.5)?|3(\.5)?)?-?vl|glm-4(\.\d+)?v|internvl|deepseek-vl|kimi-vl|minicpm-v|pixtral|llama-4|grok-(2-vision|3|4))($|[-.])/.test(
      bare,
    ) ||
    /^llama-3\.2.*vision/.test(bare) ||
    /(-vl|-vision|multimodal)(?=$|[-.])/.test(bare)
  ) {
    return true;
  }

  return false;
}

export function resolveModelVisionCapability(
  model: Pick<LlmProviderModel, "id" | "vision">,
  catalog?: BuiltinThinkingCatalog,
): boolean {
  if (typeof model.vision === "boolean") {
    return model.vision;
  }
  return inferVisionCapabilityFromId(model.id, catalog);
}
