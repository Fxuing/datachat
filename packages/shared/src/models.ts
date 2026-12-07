export const THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const DEFAULT_REASONING_THINKING_LEVELS: readonly ThinkingLevel[] = [
  "off",
  "low",
  "medium",
  "high",
];

const THINKING_LEVEL_SET = new Set<string>(THINKING_LEVELS);
const STANDARD_THINKING_LEVELS: readonly ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
];
const EXTENDED_THINKING_LEVELS: readonly ThinkingLevel[] = ["xhigh", "max"];

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && THINKING_LEVEL_SET.has(value);
}

/** Normalizes, deduplicates, and orders thinking levels in canonical THINKING_LEVELS order. */
export function normalizeThinkingLevels(levels: readonly unknown[]): ThinkingLevel[] {
  const present = new Set<ThinkingLevel>();
  for (const item of levels) {
    if (typeof item !== "string") continue;
    const normalized = item.trim().toLowerCase();
    const mapped = normalized === "none" ? "off" : normalized;
    if (isThinkingLevel(mapped)) {
      present.add(mapped);
    }
  }
  return THINKING_LEVELS.filter((level) => present.has(level));
}

/**
 * Mirrors `@earendil-works/pi-ai`'s `getSupportedThinkingLevels`:
 * - When `reasoning` is falsy, only `["off"]` is supported.
 * - `xhigh` / `max` are only included when explicitly mapped in `thinkingLevelMap` (and not null).
 * - Standard levels (`off`..`high`) are included unless explicitly mapped to `null`.
 */
export function supportedThinkingLevelsFromModel(model: {
  reasoning?: boolean;
  thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>>;
}): ThinkingLevel[] {
  if (!model.reasoning) return ["off"];
  return THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
}

/**
 * Converts a model's supported thinking levels into a Pi `thinkingLevelMap`.
 * Never emits `"off": "none"` so custom OpenAI-compatible servers do not receive
 * an unsupported `reasoning_effort: "none"` field when thinking is disabled.
 */
export function thinkingLevelMapFromSupported(
  levels: readonly ThinkingLevel[],
): Partial<Record<ThinkingLevel, string | null>> | undefined {
  const normalized = normalizeThinkingLevels(levels);
  if (!normalized.some((level) => level !== "off")) return undefined;

  const map: Partial<Record<ThinkingLevel, string | null>> = {};
  for (const level of STANDARD_THINKING_LEVELS) {
    if (!normalized.includes(level)) {
      map[level] = null;
    }
  }
  for (const level of EXTENDED_THINKING_LEVELS) {
    if (normalized.includes(level)) {
      map[level] = level;
    }
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

/**
 * Clamps a requested thinking level to the closest supported level, matching Pi's
 * `clampThinkingLevel` (search upward first, then downward, else fallback).
 */
export function clampThinkingLevelToSupported(
  level: string,
  supported: readonly ThinkingLevel[],
): ThinkingLevel {
  if (supported.length === 0) return "off";
  if (isThinkingLevel(level) && supported.includes(level)) return level;
  const requestedIndex = isThinkingLevel(level) ? THINKING_LEVELS.indexOf(level) : -1;
  if (requestedIndex === -1) return supported[0] ?? "off";
  for (let i = requestedIndex; i < THINKING_LEVELS.length; i++) {
    const candidate = THINKING_LEVELS[i]!;
    if (supported.includes(candidate)) return candidate;
  }
  for (let i = requestedIndex - 1; i >= 0; i--) {
    const candidate = THINKING_LEVELS[i]!;
    if (supported.includes(candidate)) return candidate;
  }
  return supported[0] ?? "off";
}
