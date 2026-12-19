import { describe, expect, it } from "vitest";
import {
  formatAsrHotkey,
  keyboardEventToAsrHotkey,
  matchesAsrHotkeyDown,
  matchesAsrHotkeyRelease,
  parseAsrHotkey,
  validateAsrHotkey,
} from "../src/asr.js";

describe("asr hotkey helpers", () => {
  it("parses and formats valid shortcuts across platforms", () => {
    const parsed = parseAsrHotkey("Option+V");
    expect(parsed).toEqual({
      canonical: "alt+v",
      ctrl: false,
      alt: true,
      shift: false,
      meta: false,
      code: "KeyV",
      keyLabel: "V",
    });
    expect(formatAsrHotkey("alt+v", false)).toBe("Alt + V");
    expect(formatAsrHotkey("alt+v", true)).toBe("Option + V");
    expect(formatAsrHotkey("ctrl+shift+space", false)).toBe("Ctrl + Shift + Space");
    expect(formatAsrHotkey("f8", false)).toBe("F8");
  });

  it("allows disabling and rejects bare typing keys or reserved editing combos", () => {
    expect(validateAsrHotkey("")).toEqual({ ok: true, canonical: "" });
    expect(validateAsrHotkey("none")).toEqual({ ok: true, canonical: "" });
    expect(parseAsrHotkey("")).toBeNull();
    expect(validateAsrHotkey("v").ok).toBe(false);
    expect(validateAsrHotkey("shift+v").ok).toBe(false);
    expect(validateAsrHotkey("ctrl+c").ok).toBe(false);
    expect(validateAsrHotkey("ctrl+v").ok).toBe(false);
    expect(validateAsrHotkey("meta+z").ok).toBe(false);
    expect(validateAsrHotkey("f8")).toEqual({ ok: true, canonical: "f8" });
    expect(validateAsrHotkey("ctrl+shift+v")).toEqual({ ok: true, canonical: "ctrl+shift+v" });
  });

  it("converts keyboard events and matches down/release", () => {
    expect(
      keyboardEventToAsrHotkey({
        code: "ControlLeft",
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
    ).toEqual({ ok: false, ignore: true, message: "" });
    expect(
      keyboardEventToAsrHotkey({
        code: "Space",
        ctrlKey: true,
        altKey: false,
        shiftKey: true,
        metaKey: false,
      }),
    ).toEqual({ ok: true, canonical: "ctrl+shift+space" });

    const parsed = parseAsrHotkey("alt+v")!;
    expect(
      matchesAsrHotkeyDown(
        { code: "KeyV", ctrlKey: false, altKey: true, shiftKey: false, metaKey: false },
        parsed,
      ),
    ).toBe(true);
    expect(matchesAsrHotkeyRelease({ code: "AltLeft", key: "Alt" }, parsed)).toBe(true);
    expect(matchesAsrHotkeyRelease({ code: "KeyV", key: "√" }, parsed)).toBe(true);
    expect(matchesAsrHotkeyRelease({ code: "KeyA", key: "a" }, parsed)).toBe(false);
  });
});
