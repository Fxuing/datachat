export const DEFAULT_ASR_HOTKEY = "alt+v";

export type AsrHotkeyModifier = "ctrl" | "alt" | "shift" | "meta";

export interface ParsedAsrHotkey {
  canonical: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  /** KeyboardEvent.code value, e.g. `KeyV`, `Space`, `F8`. */
  code: string;
  /** Human-readable trigger key label, e.g. `V`, `Space`, `F8`. */
  keyLabel: string;
}

const KEY_TOKEN_TO_INFO: Record<string, { code: string; label: string; isFunction?: boolean }> = {
  space: { code: "Space", label: "Space" },
  backquote: { code: "Backquote", label: "`" },
  semicolon: { code: "Semicolon", label: ";" },
  comma: { code: "Comma", label: "," },
  period: { code: "Period", label: "." },
  slash: { code: "Slash", label: "/" },
};

const CODE_TO_TOKEN: Record<string, string> = {
  Space: "space",
  Backquote: "backquote",
  Semicolon: "semicolon",
  Comma: "comma",
  Period: "period",
  Slash: "slash",
};

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
]);

const MODIFIER_ORDER: AsrHotkeyModifier[] = ["ctrl", "alt", "shift", "meta"];

const RESERVED_EDIT_KEYS = new Set(["c", "v", "x", "a", "z"]);

function resolveKeyToken(token: string): { token: string; code: string; label: string; isFunction: boolean } | null {
  const lower = token.trim().toLowerCase();
  if (/^[a-z]$/.test(lower)) {
    return { token: lower, code: `Key${lower.toUpperCase()}`, label: lower.toUpperCase(), isFunction: false };
  }
  if (/^[0-9]$/.test(lower)) {
    return { token: lower, code: `Digit${lower}`, label: lower, isFunction: false };
  }
  if (/^f([1-9]|1[0-2])$/.test(lower)) {
    return { token: lower, code: lower.toUpperCase(), label: lower.toUpperCase(), isFunction: true };
  }
  const special = KEY_TOKEN_TO_INFO[lower];
  if (special) {
    return { token: lower, code: special.code, label: special.label, isFunction: false };
  }
  return null;
}

/**
 * Parses a canonical hotkey string like `"alt+v"`, `"ctrl+shift+space"`, or `"f8"`.
 * Returns `null` for `""` / `"none"` / `"off"` (explicitly disabled) or invalid specs.
 * Callers validating user input should use `validateAsrHotkey` to distinguish disabled from invalid.
 */
export function parseAsrHotkey(raw: string | null | undefined): ParsedAsrHotkey | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "none" || trimmed === "off") return null;

  const parts = trimmed
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let keyToken: string | null = null;

  for (const part of parts) {
    if (part === "ctrl" || part === "control") ctrl = true;
    else if (part === "alt" || part === "option") alt = true;
    else if (part === "shift") shift = true;
    else if (part === "meta" || part === "cmd" || part === "command") meta = true;
    else if (keyToken === null) keyToken = part;
    else return null;
  }

  if (!keyToken) return null;
  const info = resolveKeyToken(keyToken);
  if (!info) return null;

  const hasPrimaryModifier = ctrl || alt || meta;
  // Require Ctrl/Alt/Meta for non-function keys so typing or Shift+letter never starts recording.
  if (!info.isFunction && !hasPrimaryModifier) return null;

  // Block basic editing combos (Ctrl/Cmd + C/V/X/A/Z).
  if ((ctrl || meta) && !alt && !shift && RESERVED_EDIT_KEYS.has(info.token)) return null;

  const mods: AsrHotkeyModifier[] = [];
  if (ctrl) mods.push("ctrl");
  if (alt) mods.push("alt");
  if (shift) mods.push("shift");
  if (meta) mods.push("meta");
  const canonical = [...mods, info.token].join("+");

  return {
    canonical,
    ctrl,
    alt,
    shift,
    meta,
    code: info.code,
    keyLabel: info.label,
  };
}

export function validateAsrHotkey(
  raw: string,
): { ok: true; canonical: string } | { ok: false; message: string } {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "none" || trimmed === "off") {
    return { ok: true, canonical: "" };
  }
  const parsed = parseAsrHotkey(trimmed);
  if (!parsed) {
    return {
      ok: false,
      message:
        "快捷键格式无效：请使用 Ctrl/Alt/Cmd 组合键（如 alt+v、ctrl+shift+space）或 F1-F12，且不可占用复制/粘贴/撤销",
    };
  }
  return { ok: true, canonical: parsed.canonical };
}

export function formatAsrHotkey(raw: string | null | undefined, isMac = false): string {
  const parsed = parseAsrHotkey(raw);
  if (!parsed) return "";
  const labels: string[] = [];
  for (const mod of MODIFIER_ORDER) {
    if (!parsed[mod]) continue;
    if (mod === "ctrl") labels.push("Ctrl");
    else if (mod === "alt") labels.push(isMac ? "Option" : "Alt");
    else if (mod === "shift") labels.push("Shift");
    else labels.push(isMac ? "Cmd" : "Meta");
  }
  labels.push(parsed.keyLabel);
  return labels.join(" + ");
}

export function isAsrHotkeyModifierEvent(code: string): boolean {
  return MODIFIER_CODES.has(code);
}

/** Converts a browser KeyboardEvent into a canonical hotkey string, or null if unsupported/modifier-only. */
export function keyboardEventToAsrHotkey(event: {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}): { ok: true; canonical: string } | { ok: false; ignore?: true; message: string } {
  if (isAsrHotkeyModifierEvent(event.code)) {
    return { ok: false, ignore: true, message: "" };
  }
  let keyToken: string | null = null;
  if (/^Key([A-Z])$/.test(event.code)) {
    keyToken = event.code.slice(3).toLowerCase();
  } else if (/^Digit([0-9])$/.test(event.code)) {
    keyToken = event.code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(event.code)) {
    keyToken = event.code.toLowerCase();
  } else if (CODE_TO_TOKEN[event.code]) {
    keyToken = CODE_TO_TOKEN[event.code]!;
  }
  if (!keyToken) {
    return {
      ok: false,
      message: "不支持该按键，请使用字母、数字、空格、常用标点或 F1-F12",
    };
  }
  const mods: string[] = [];
  if (event.ctrlKey) mods.push("ctrl");
  if (event.altKey) mods.push("alt");
  if (event.shiftKey) mods.push("shift");
  if (event.metaKey) mods.push("meta");
  const candidate = [...mods, keyToken].join("+");
  return validateAsrHotkey(candidate);
}

export function matchesAsrHotkeyDown(
  event: { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean },
  parsed: ParsedAsrHotkey,
): boolean {
  return (
    event.code === parsed.code &&
    event.ctrlKey === parsed.ctrl &&
    event.altKey === parsed.alt &&
    event.shiftKey === parsed.shift &&
    event.metaKey === parsed.meta
  );
}

export function matchesAsrHotkeyRelease(
  event: { code: string; key: string },
  parsed: ParsedAsrHotkey,
): boolean {
  if (event.code === parsed.code) return true;
  if (parsed.alt && (event.key === "Alt" || event.code === "AltLeft" || event.code === "AltRight")) {
    return true;
  }
  if (
    parsed.ctrl &&
    (event.key === "Control" || event.code === "ControlLeft" || event.code === "ControlRight")
  ) {
    return true;
  }
  if (
    parsed.shift &&
    (event.key === "Shift" || event.code === "ShiftLeft" || event.code === "ShiftRight")
  ) {
    return true;
  }
  if (parsed.meta && (event.key === "Meta" || event.code === "MetaLeft" || event.code === "MetaRight")) {
    return true;
  }
  return false;
}
