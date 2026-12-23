import type { RunStreamTransport } from "@datachat/client-core";

export type PlatformRuntime = "web" | "capacitor" | "police_bridge";
export type AuthMode = "cookie" | "bearer";

interface NativeBridgeWindow extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
  };
  PoliceBridge?: {
    name?: string;
    login?: () => Promise<string | { token?: string }>;
  };
  DataChatBridge?: {
    getToken?: () => string | null;
    setToken?: (token: string | null) => void;
    ssoLogin?: () => Promise<string | { token?: string }>;
    ssoLabel?: string;
  };
}

export interface ExternalSsoProvider {
  id: "police_bridge" | "datachat_bridge" | "url_ticket";
  label: string;
  run: () => Promise<string | null>;
}

const SERVER_URL_KEY = "datachat.mobile.serverUrl";
const TRANSPORT_KEY = "datachat.mobile.transport";

// Sensitive session JWT stays strictly in memory by default (never plaintext localStorage).
let memoryAccessToken: string | null = null;

function bridgeWindow(): NativeBridgeWindow | null {
  return typeof window === "undefined" ? null : (window as NativeBridgeWindow);
}

export function detectPlatformRuntime(): PlatformRuntime {
  const win = bridgeWindow();
  if (!win) return "web";
  if (win.PoliceBridge || win.DataChatBridge?.ssoLogin) return "police_bridge";
  if (win.Capacitor?.isNativePlatform?.() || win.Capacitor) return "capacitor";
  return "web";
}

export function getPlatformLabel(): string {
  const runtime = detectPlatformRuntime();
  if (runtime === "police_bridge") return "警务通工作台";
  if (runtime === "capacitor") return "原生客户端 (Capacitor)";
  return "移动 H5";
}

function normalizeServerUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function getServerBaseUrl(): string {
  try {
    return normalizeServerUrl(window.localStorage.getItem(SERVER_URL_KEY) ?? "");
  } catch {
    return "";
  }
}

export function setServerBaseUrl(url: string): void {
  const normalized = normalizeServerUrl(url);
  try {
    if (!normalized) window.localStorage.removeItem(SERVER_URL_KEY);
    else window.localStorage.setItem(SERVER_URL_KEY, normalized);
  } catch {
    // Restricted storage environments keep relative URLs.
  }
}

export function getStreamTransport(): RunStreamTransport {
  try {
    const raw = window.localStorage.getItem(TRANSPORT_KEY);
    if (raw === "auto" || raw === "sse" || raw === "poll") return raw;
    return "auto";
  } catch {
    return "auto";
  }
}

export function setStreamTransport(transport: RunStreamTransport): void {
  try {
    window.localStorage.setItem(TRANSPORT_KEY, transport);
  } catch {
    // Ignore storage failures.
  }
}

export function getStreamTransportLabel(transport: RunStreamTransport): string {
  if (transport === "sse") return "仅 SSE 流式";
  if (transport === "poll") return "仅轮询模式";
  return "自动（SSE 优先，异常降级轮询）";
}

export function getAccessToken(): string | null {
  const win = bridgeWindow();
  if (win?.DataChatBridge?.getToken) {
    try {
      const fromBridge = win.DataChatBridge.getToken();
      if (fromBridge) return fromBridge;
    } catch {
      // Fall back to in-memory token.
    }
  }
  return memoryAccessToken;
}

export function setAccessToken(token: string | null): void {
  const normalized = token?.trim() || null;
  memoryAccessToken = normalized;
  const win = bridgeWindow();
  if (win?.DataChatBridge?.setToken) {
    try {
      win.DataChatBridge.setToken(normalized);
    } catch {
      // Ignore bridge write failures.
    }
  }
}

export function clearAccessToken(): void {
  setAccessToken(null);
}

/**
 * Same-origin H5 keeps HttpOnly cookies; cross-origin server URLs or native
 * shells switch to opt-in Bearer JWT auth so cookies/CSRF never block requests.
 */
export function resolveAuthMode(): AuthMode {
  const runtime = detectPlatformRuntime();
  if (runtime === "capacitor" || runtime === "police_bridge") return "bearer";
  if (getServerBaseUrl().length > 0) return "bearer";
  return "cookie";
}

/**
 * Returns an external SSO provider when a police/enterprise shell bridge or
 * `?sso_ticket=` query parameter is present; null on standard deployments.
 */
export function getExternalSsoProvider(): ExternalSsoProvider | null {
  const win = bridgeWindow();
  if (win?.PoliceBridge?.login) {
    const loginFn = win.PoliceBridge.login.bind(win.PoliceBridge);
    return {
      id: "police_bridge",
      label: win.PoliceBridge.name ? `${win.PoliceBridge.name}免登` : "警务通统一认证登录",
      run: async () => {
        const res = await loginFn();
        if (typeof res === "string") return res.trim() || null;
        return res?.token?.trim() || null;
      },
    };
  }
  if (win?.DataChatBridge?.ssoLogin) {
    const loginFn = win.DataChatBridge.ssoLogin.bind(win.DataChatBridge);
    return {
      id: "datachat_bridge",
      label: win.DataChatBridge.ssoLabel ?? "统一身份免登",
      run: async () => {
        const res = await loginFn();
        if (typeof res === "string") return res.trim() || null;
        return res?.token?.trim() || null;
      },
    };
  }
  if (typeof window !== "undefined") {
    const ticket = new URLSearchParams(window.location.search).get("sso_ticket")?.trim();
    if (ticket) {
      return {
        id: "url_ticket",
        label: "使用统一认证票据登录",
        run: async () => ticket,
      };
    }
  }
  return null;
}

export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand for restricted WebViews.
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}
