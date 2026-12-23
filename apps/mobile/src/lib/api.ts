import {
  ApiError,
  createHttpClient,
  describeApiError,
  normalizeBranding,
  type AppBranding,
} from "@datachat/client-core";
import type {
  Column,
  Permission,
  ReportDetail,
  RunAttachment,
  RunMemory,
  RunSemanticContext,
} from "@datachat/shared";

export type AsrMode = "batch" | "chunked" | "realtime";

export interface PublicAsrConfig {
  enabled: boolean;
  model: string | null;
  hotkey: string;
  mode: AsrMode;
  streaming: boolean;
  maxDurationSeconds: number;
  maxSizeBytes: number;
}

export interface AsrTranscriptionResponse {
  text: string;
  language?: string;
  duration?: number;
}
import {
  clearAccessToken,
  getAccessToken,
  getServerBaseUrl,
  resolveAuthMode,
  setAccessToken,
} from "./platform";

export { ApiError, describeApiError };

let unauthorizedHandler: (() => void) | undefined;

export function setUnauthorizedHandler(handler: (() => void) | undefined): void {
  unauthorizedHandler = handler;
}

export const httpClient = createHttpClient({
  getBaseUrl: getServerBaseUrl,
  getAccessToken,
  onUnauthorized: () => unauthorizedHandler?.(),
});

export interface SessionUser {
  id: string;
  username: string;
  displayName: string | null;
  role: "admin" | "user";
  status: "active" | "disabled";
}

export interface MeResponse {
  user: SessionUser;
  permissions: Permission[];
  roles: { id: string; name: string }[];
  departmentNames?: string[];
}

export interface DatasourceSummary {
  id: string;
  name: string;
  type: string;
  driverLabel?: string;
  status: string;
}

export interface Conversation {
  id: string;
  sourceKind?: "datasource" | "file";
  datasourceId: string | null;
  title: string | null;
  modelId: string | null;
  thinkingLevel: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  lastMessageAt: number | null;
}

export interface ChatTool {
  toolCallId: string;
  name: string;
  args: unknown;
  status: "running" | "ok" | "error";
  durationMs?: number;
  summary?: string;
  url?: string;
}

export interface ChatReport {
  reportId: string;
  title: string;
}

export interface ChatSql {
  sql: string;
  auditId: string;
  status: "ok" | "rejected" | "error";
}

export interface ChatResult {
  artifactId: string;
  columns: Column[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  sql?: string;
}

export interface ChatFeedback {
  rating: 1 | -1;
  comment: string | null;
}

export interface ChatMessage {
  runId: string;
  status: "queued" | "running" | "ok" | "error" | "aborted";
  user: {
    content: string;
    skill?: string | null;
    attachments?: RunAttachment[];
  };
  assistant: { content: string } | null;
  thinking?: string | null;
  thinkingSegments?: string[] | null;
  memories?: RunMemory[] | null;
  semantic?: RunSemanticContext | null;
  durationMs?: number | null;
  feedback?: ChatFeedback | null;
  tools: ChatTool[];
  results: ChatResult[];
  sqls: ChatSql[];
  reports?: ChatReport[];
  scope?: { departments: string[] } | null;
  suggestions?: string[] | null;
  error: string | null;
  createdAt: number;
}

export interface ChatArtifact {
  id: string;
  runId: string | null;
  kind: "result" | "chart" | "excel" | "image";
  columns: Column[];
  rowCount: number;
  truncated: boolean;
  spec: unknown;
  createdAt: number;
}

export interface ConversationDetail {
  conversation: Conversation;
  messages: ChatMessage[];
  artifacts: ChatArtifact[];
  activeRun: { id: string; status: "queued" | "running" } | null;
}

export interface ArtifactDetail {
  id: string;
  kind: "result" | "chart" | "excel" | "image";
  conversationId: string | null;
  rowCount: number;
  truncated: boolean;
  columns: Column[];
  createdAt: number;
  spec: unknown;
}

export interface ArtifactRowsPage {
  columns: Column[];
  rows: unknown[][];
  total: number;
}

export interface ReportListItem {
  id: string;
  conversationId: string;
  title: string;
  artifactIds: string[];
  artifactCount: number;
  source: "chat" | "scheduled";
  sourceKind: "datasource" | "file";
  datasourceId: string | null;
  datasourceName: string | null;
  conversationTitle: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ReportListResponse {
  reports: ReportListItem[];
  total: number;
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string;
  href: string | null;
  readAt: number | null;
  createdAt: number;
}

export interface QuestionAnswerEntry {
  questionIndex: number;
  optionIndexes?: number[];
  text?: string;
  notes?: string;
}

export function resolveApiUrl(path: string): string {
  return httpClient.resolveUrl(path);
}

export function artifactImageUrl(artifactId: string): string {
  return resolveApiUrl(`/api/artifacts/${encodeURIComponent(artifactId)}/image`);
}

export async function fetchBranding(): Promise<AppBranding> {
  const raw = await httpClient.request<unknown>("/api/public/branding");
  const normalized = normalizeBranding(raw);
  return {
    ...normalized,
    iconUrl: normalized.iconUrl.startsWith("/api/") ? resolveApiUrl(normalized.iconUrl) : normalized.iconUrl,
    faviconUrl: normalized.faviconUrl.startsWith("/api/")
      ? resolveApiUrl(normalized.faviconUrl)
      : normalized.faviconUrl,
  };
}

export async function login(input: {
  username: string;
  password: string;
}): Promise<{ user: SessionUser; accessToken?: string }> {
  const useBearer = resolveAuthMode() === "bearer";
  const result = await httpClient.request<{
    user: SessionUser;
    accessToken?: string;
    expiresIn?: number;
  }>("/api/auth/login", {
    method: "POST",
    headers: useBearer ? { "X-Auth-Mode": "bearer" } : undefined,
    credentials: useBearer ? "omit" : "include",
    body: JSON.stringify(input),
  });
  if (result.accessToken) {
    setAccessToken(result.accessToken);
  }
  return result;
}

export function fetchMe(): Promise<MeResponse> {
  return httpClient.request("/api/auth/me");
}

export async function logout(): Promise<{ ok: boolean }> {
  try {
    return await httpClient.request("/api/auth/logout", { method: "POST" });
  } finally {
    clearAccessToken();
  }
}

export async function changePassword(input: {
  currentPassword: string;
  newPassword: string;
}): Promise<{ ok: boolean; accessToken?: string }> {
  const useBearer = resolveAuthMode() === "bearer" || Boolean(getAccessToken());
  const result = await httpClient.request<{ ok: boolean; accessToken?: string }>(
    "/api/auth/password",
    {
      method: "POST",
      headers: useBearer ? { "X-Auth-Mode": "bearer" } : undefined,
      body: JSON.stringify(input),
    },
  );
  if (result.accessToken) {
    setAccessToken(result.accessToken);
  }
  return result;
}

export function listDatasources(): Promise<{ datasources: DatasourceSummary[] }> {
  return httpClient.request("/api/datasources");
}

export function listConversations(params: { q?: string; before?: string } = {}): Promise<{
  items: Conversation[];
  nextCursor: string | null;
}> {
  const search = new URLSearchParams();
  const q = params.q?.trim();
  if (q) search.set("q", q);
  if (params.before) search.set("before", params.before);
  const qs = search.toString();
  return httpClient.request(qs ? `/api/conversations?${qs}` : "/api/conversations");
}

export function createConversation(input: {
  datasourceId: string;
  title?: string;
}): Promise<{ conversation: Conversation }> {
  return httpClient.request("/api/conversations", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function getConversation(id: string): Promise<ConversationDetail> {
  return httpClient.request(`/api/conversations/${encodeURIComponent(id)}`);
}

export function deleteConversation(id: string): Promise<void> {
  return httpClient.request(`/api/conversations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function sendMessage(
  conversationId: string,
  content: string,
): Promise<{ runId: string; position: number }> {
  return httpClient.request(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
    method: "POST",
    body: JSON.stringify({ content }),
  });
}

export function abortRun(runId: string): Promise<void> {
  return httpClient.request(`/api/runs/${encodeURIComponent(runId)}/abort`, {
    method: "POST",
  });
}

export function retryRun(runId: string): Promise<{ runId: string; position: number }> {
  return httpClient.request(`/api/runs/${encodeURIComponent(runId)}/retry`, {
    method: "POST",
  });
}

export function saveRunFeedback(
  runId: string,
  input: { rating: 1 | -1; comment?: string },
): Promise<void> {
  return httpClient.request(`/api/runs/${encodeURIComponent(runId)}/feedback`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function deleteRunFeedback(runId: string): Promise<void> {
  return httpClient.request(`/api/runs/${encodeURIComponent(runId)}/feedback`, {
    method: "DELETE",
  });
}

export function getRunSuggestions(runId: string): Promise<{ suggestions: string[] }> {
  return httpClient.request(`/api/runs/${encodeURIComponent(runId)}/suggestions`);
}

export function answerQuestion(
  conversationId: string,
  toolCallId: string,
  input: { answers?: QuestionAnswerEntry[]; globalNote?: string; cancel?: boolean },
): Promise<void> {
  return httpClient.request(
    `/api/conversations/${encodeURIComponent(conversationId)}/questions/${encodeURIComponent(toolCallId)}/answer`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function getArtifact(id: string): Promise<ArtifactDetail> {
  return httpClient.request(`/api/artifacts/${encodeURIComponent(id)}`);
}

export function getArtifactRows(
  id: string,
  options: { offset?: number; limit?: number } = {},
): Promise<ArtifactRowsPage> {
  const params = new URLSearchParams();
  if (options.offset !== undefined) params.set("offset", String(options.offset));
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  const qs = params.toString();
  return httpClient.request(
    `/api/artifacts/${encodeURIComponent(id)}/rows${qs ? `?${qs}` : ""}`,
  );
}

export function listReports(params: { q?: string; limit?: number; offset?: number } = {}): Promise<ReportListResponse> {
  const qs = new URLSearchParams();
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (params.limit !== undefined) qs.set("limit", String(params.limit));
  if (params.offset !== undefined) qs.set("offset", String(params.offset));
  const query = qs.toString();
  return httpClient.request(`/api/reports${query ? `?${query}` : ""}`);
}

export function getReport(id: string): Promise<{ report: ReportDetail }> {
  return httpClient.request(`/api/reports/${encodeURIComponent(id)}`);
}

export function listNotifications(): Promise<{
  notifications: NotificationItem[];
  unread: number;
}> {
  return httpClient.request("/api/notifications");
}

export function markNotificationRead(id: string): Promise<void> {
  return httpClient.request(`/api/notifications/${encodeURIComponent(id)}/read`, {
    method: "POST",
  });
}

export function markAllNotificationsRead(): Promise<{ marked: number }> {
  return httpClient.request("/api/notifications/read-all", { method: "POST" });
}

export function getAsrConfig(): Promise<PublicAsrConfig> {
  return httpClient.request("/api/asr/config");
}

export function transcribeAudio(
  file: File,
  options: { signal?: AbortSignal } = {},
): Promise<AsrTranscriptionResponse> {
  const form = new FormData();
  form.append("file", file, file.name);
  return httpClient.request("/api/asr/transcribe", {
    method: "POST",
    body: form,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}
