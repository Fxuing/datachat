export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

interface ValidationDetails {
  fieldErrors?: Record<string, string[]>;
  formErrors?: string[];
}

/**
 * Turn the API error envelope into a single inline message. The machine code is
 * kept in the text so datasource failures stay identifiable without leaking body data.
 */
export function describeApiError(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  const details = error.details as ValidationDetails | string | undefined;
  if (typeof details === "string") return `${error.code}：${error.message}（${details}）`;
  const lines: string[] = [];
  if (details?.fieldErrors) {
    for (const messages of Object.values(details.fieldErrors)) {
      if (Array.isArray(messages)) lines.push(...messages);
    }
  }
  if (Array.isArray(details?.formErrors)) lines.push(...details.formErrors);
  const base = `${error.code}：${error.message}`;
  return lines.length ? `${base}；${lines.join("；")}` : base;
}

export interface HttpClientConfig {
  getBaseUrl?: () => string;
  getAccessToken?: () => string | null | undefined;
  onUnauthorized?: () => void;
  fetchImpl?: typeof fetch;
}

export interface HttpClient {
  resolveUrl(path: string): string;
  getAuthHeaders(): Record<string, string>;
  getCredentials(): RequestCredentials;
  request<T>(path: string, init?: RequestInit): Promise<T>;
}

function normalizeBaseUrl(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/\/+$/, "");
}

async function parseError(response: Response): Promise<ApiError> {
  let code = `HTTP_${response.status}`;
  let message = "请求失败，请稍后重试";
  let details: unknown;
  try {
    const body = (await response.json()) as {
      error?: { code?: unknown; message?: unknown; details?: unknown };
    };
    if (typeof body.error?.code === "string") code = body.error.code;
    if (typeof body.error?.message === "string") message = body.error.message;
    if (body.error?.details !== undefined) details = body.error.details;
  } catch {
    // Non-JSON error bodies keep the generic message.
  }
  return new ApiError(code, message, response.status, details);
}

export function createHttpClient(config: HttpClientConfig = {}): HttpClient {
  const resolveUrl = (path: string): string => {
    if (/^https?:\/\//i.test(path)) return path;
    const base = normalizeBaseUrl(config.getBaseUrl?.());
    if (!base) return path;
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    return `${base}${normalizedPath}`;
  };

  const getAuthHeaders = (): Record<string, string> => {
    const token = config.getAccessToken?.()?.trim();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const getCredentials = (): RequestCredentials => {
    const token = config.getAccessToken?.()?.trim();
    return token ? "omit" : "include";
  };

  const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const fetchFn = config.fetchImpl ?? fetch;
    const headers = new Headers(init.headers);
    const authHeaders = getAuthHeaders();
    for (const [key, value] of Object.entries(authHeaders)) {
      if (!headers.has(key)) headers.set(key, value);
    }
    if (
      init.body !== undefined &&
      !(typeof FormData !== "undefined" && init.body instanceof FormData) &&
      !headers.has("Content-Type")
    ) {
      headers.set("Content-Type", "application/json");
    }

    const response = await fetchFn(resolveUrl(path), {
      credentials: init.credentials ?? getCredentials(),
      ...init,
      headers,
    });

    if (response.status === 401) {
      config.onUnauthorized?.();
    }
    if (!response.ok) {
      throw await parseError(response);
    }
    if (response.status === 204) {
      return undefined as T;
    }
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  };

  return {
    resolveUrl,
    getAuthHeaders,
    getCredentials,
    request,
  };
}
