import { describe, expect, it } from "vitest";
import {
  clampThinkingLevelToSupported,
  DEFAULT_REASONING_THINKING_LEVELS,
  isThinkingLevel,
  normalizeThinkingLevels,
  supportedThinkingLevelsFromModel,
  thinkingLevelMapFromSupported,
  THINKING_LEVELS,
} from "../src/models.js";

describe("shared thinking level helpers", () => {
  it("recognizes valid thinking levels", () => {
    for (const level of THINKING_LEVELS) {
      expect(isThinkingLevel(level)).toBe(true);
    }
    expect(isThinkingLevel("none")).toBe(false);
    expect(isThinkingLevel("loud")).toBe(false);
    expect(isThinkingLevel(null)).toBe(false);
  });

  it("normalizes, deduplicates, maps none -> off, and preserves canonical order", () => {
    expect(normalizeThinkingLevels(["high", "none", "low", "high", "invalid"])).toEqual([
      "off",
      "low",
      "high",
    ]);
    expect(normalizeThinkingLevels(["max", "xhigh", "minimal", "off"])).toEqual([
      "off",
      "minimal",
      "xhigh",
      "max",
    ]);
  });

  it("round-trips thinkingLevelMapFromSupported <-> supportedThinkingLevelsFromModel", () => {
    const cases = [
      DEFAULT_REASONING_THINKING_LEVELS,
      ["off", "minimal", "low", "medium", "high"] as const,
      ["off", "minimal", "low", "medium", "high", "max"] as const,
      ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const,
      ["low", "medium", "high"] as const,
      ["off", "low", "high"] as const,
    ];
    for (const supported of cases) {
      const map = thinkingLevelMapFromSupported(supported);
      expect(map?.off).not.toBe("none");
      expect(supportedThinkingLevelsFromModel({ reasoning: true, thinkingLevelMap: map })).toEqual(
        [...supported],
      );
    }
    expect(thinkingLevelMapFromSupported(["off"])).toBeUndefined();
    expect(supportedThinkingLevelsFromModel({ reasoning: false })).toEqual(["off"]);
    expect(
      supportedThinkingLevelsFromModel({
        reasoning: false,
        thinkingLevelMap: { high: "high" },
      }),
    ).toEqual(["off"]);
  });

  it("clamps requested levels upward first, then downward", () => {
    expect(clampThinkingLevelToSupported("high", ["off", "low", "medium", "high"])).toBe("high");
    expect(clampThinkingLevelToSupported("minimal", ["off", "low", "medium", "high"])).toBe("low");
    expect(clampThinkingLevelToSupported("xhigh", ["off", "low", "medium", "high"])).toBe("high");
    expect(clampThinkingLevelToSupported("max", ["off"])).toBe("off");
    expect(clampThinkingLevelToSupported("off", ["low", "medium", "high"])).toBe("low");
    expect(clampThinkingLevelToSupported("unknown", ["low", "high"])).toBe("low");
  });
});
