import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AsrSettingsSection } from "./AsrSettingsSection";
import type { AdminAsrConfig } from "../../lib/api";
import { pickSelectOption } from "../../test/select";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AsrSettingsSection />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AsrSettingsSection", () => {
  it("saves keyless vLLM config and surfaces model mismatch during connection test", async () => {
    let state: AdminAsrConfig = {
      enabled: false,
      configured: false,
      baseUrl: "",
      hasApiKey: false,
      maskedKey: "",
      apiKeySource: "none",
      model: "qwen3-asr-1.7b",
      language: "",
      prompt: "",
      hotkey: "alt+v",
      mode: "chunked",
      streaming: true,
      maxDurationSeconds: 120,
      maxSizeBytes: 15 * 1024 * 1024,
      timeoutMs: 60_000,
    };
    const putBodies: unknown[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/admin/asr" && method === "GET") {
        return jsonResponse({ asr: state });
      }
      if (url === "/api/admin/asr" && method === "PUT") {
        const patch = JSON.parse(String(init?.body)) as Partial<AdminAsrConfig>;
        putBodies.push(patch);
        state = {
          ...state,
          enabled: patch.enabled ?? state.enabled,
          baseUrl: patch.baseUrl ?? state.baseUrl,
          model: patch.model ?? state.model,
          hotkey: patch.hotkey ?? state.hotkey,
          mode: patch.mode ?? state.mode,
          streaming: (patch.mode ?? state.mode) === "chunked",
          configured: Boolean(patch.baseUrl ?? state.baseUrl),
        };
        return jsonResponse({ asr: state });
      }
      if (url === "/api/admin/asr/test" && method === "POST") {
        return jsonResponse({
          ok: true,
          models: [
            "deepseek-ai/DeepSeek-V3.2",
            "zai-org/GLM-5.3",
            "Qwen/Qwen3-ASR-1.7B",
            "FunAudioLLM/SenseVoiceSmall",
          ],
          modelFound: false,
          endpoint: "http://localhost:8000/v1/audio/transcriptions",
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderSection();

    const enable = await screen.findByRole("checkbox", { name: /启用语音输入/ });
    await user.click(enable);
    await user.type(
      screen.getByLabelText("服务地址（Base URL）"),
      "http://localhost:8000/v1",
    );
    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByText(/未找到模型「qwen3-asr-1.7b」/)).toBeInTheDocument();
    expect(screen.getByText(/共 4 个模型/)).toBeInTheDocument();
    // Shows ASR candidates concisely instead of dumping non-ASR models.
    expect(screen.getByRole("button", { name: "Qwen/Qwen3-ASR-1.7B" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "deepseek-ai/DeepSeek-V3.2" })).not.toBeInTheDocument();

    // Clicking a candidate fills the model input and clears the stale mismatch warning.
    await user.click(screen.getByRole("button", { name: "Qwen/Qwen3-ASR-1.7B" }));
    expect(screen.getByLabelText("模型名称")).toHaveValue("Qwen/Qwen3-ASR-1.7B");
    expect(screen.queryByText(/未找到模型/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "保存设置" }));
    expect(await screen.findByText("语音识别设置已保存")).toBeInTheDocument();
    expect(putBodies).toEqual([
      {
        enabled: true,
        baseUrl: "http://localhost:8000/v1",
        model: "Qwen/Qwen3-ASR-1.7B",
        language: null,
        prompt: null,
        hotkey: "alt+v",
        mode: "chunked",
      },
    ]);
  });

  it("keeps success banner compact and expands full model list on demand", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/admin/asr" && method === "GET") {
        return jsonResponse({
          asr: {
            enabled: true,
            configured: true,
            baseUrl: "https://api.siliconflow.cn/v1",
            hasApiKey: true,
            maskedKey: "sk-••••1234",
            apiKeySource: "db",
            model: "Qwen/Qwen3-ASR-1.7B",
            language: "",
            prompt: "",
            hotkey: "alt+v",
            mode: "chunked",
            streaming: true,
            maxDurationSeconds: 120,
            maxSizeBytes: 15 * 1024 * 1024,
            timeoutMs: 60_000,
          },
        });
      }
      if (url === "/api/admin/asr/test" && method === "POST") {
        return jsonResponse({
          ok: true,
          models: ["deepseek-ai/DeepSeek-V3.2", "Qwen/Qwen3-ASR-1.7B"],
          modelFound: true,
          endpoint: "https://api.siliconflow.cn/v1/audio/transcriptions",
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderSection();

    await user.click(await screen.findByRole("button", { name: "测试连接" }));
    expect(await screen.findByText(/已匹配模型「Qwen\/Qwen3-ASR-1.7B」/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "deepseek-ai/DeepSeek-V3.2" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "查看全部 2 个" }));
    expect(screen.getByRole("button", { name: "deepseek-ai/DeepSeek-V3.2" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "收起模型列表" }));
    expect(screen.queryByRole("button", { name: "deepseek-ai/DeepSeek-V3.2" })).not.toBeInTheDocument();
  });

  it("clears a db-stored API key when saved after toggling clear", async () => {
    const putBodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/admin/asr" && method === "GET") {
        return jsonResponse({
          asr: {
            enabled: true,
            configured: true,
            baseUrl: "http://localhost:8000/v1",
            hasApiKey: true,
            maskedKey: "sk-••••1234",
            apiKeySource: "db",
            model: "qwen3-asr-1.7b",
            language: "",
            prompt: "",
            hotkey: "alt+v",
            mode: "chunked",
            streaming: true,
            maxDurationSeconds: 120,
            maxSizeBytes: 15 * 1024 * 1024,
            timeoutMs: 60_000,
          },
        });
      }
      if (url === "/api/admin/asr" && method === "PUT") {
        const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
        putBodies.push(patch);
        return jsonResponse({
          asr: {
            enabled: true,
            configured: true,
            baseUrl: "http://localhost:8000/v1",
            hasApiKey: false,
            maskedKey: "",
            apiKeySource: "none",
            model: "qwen3-asr-1.7b",
            language: "",
            prompt: "",
            hotkey: "alt+v",
            mode: "chunked",
            streaming: true,
            maxDurationSeconds: 120,
            maxSizeBytes: 15 * 1024 * 1024,
            timeoutMs: 60_000,
          },
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderSection();

    await screen.findByText(/sk-••••1234/);
    await user.click(screen.getByRole("button", { name: "清除已保存密钥" }));
    await user.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]).toMatchObject({ apiKey: null });
  });

  it("records a custom hotkey, rejects invalid combos, and supports disabling it", async () => {
    const putBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/admin/asr" && method === "GET") {
        return jsonResponse({
          asr: {
            enabled: true,
            configured: true,
            baseUrl: "http://localhost:8000/v1",
            hasApiKey: false,
            maskedKey: "",
            apiKeySource: "none",
            model: "qwen3-asr-1.7b",
            language: "",
            prompt: "",
            hotkey: "alt+v",
            mode: "chunked",
            streaming: true,
            maxDurationSeconds: 120,
            maxSizeBytes: 15 * 1024 * 1024,
            timeoutMs: 60_000,
          },
        });
      }
      if (url === "/api/admin/asr" && method === "PUT") {
        const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
        putBodies.push(patch);
        return jsonResponse({
          asr: {
            enabled: true,
            configured: true,
            baseUrl: "http://localhost:8000/v1",
            hasApiKey: false,
            maskedKey: "",
            apiKeySource: "none",
            model: "qwen3-asr-1.7b",
            language: "",
            prompt: "",
            hotkey: String(patch.hotkey ?? ""),
            maxDurationSeconds: 120,
            maxSizeBytes: 15 * 1024 * 1024,
            timeoutMs: 60_000,
          },
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderSection();

    await screen.findByLabelText("当前快捷键");
    await user.click(screen.getByRole("button", { name: "录制快捷键" }));
    // Bare letter should be rejected inline.
    fireEvent.keyDown(window, { code: "KeyA", key: "a" });
    expect(await screen.findByRole("alert")).toHaveTextContent("快捷键格式无效");

    fireEvent.keyDown(window, { code: "Space", key: " ", ctrlKey: true, shiftKey: true });
    expect(screen.getByLabelText("当前快捷键")).toHaveTextContent("Ctrl + Shift + Space");
    await user.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]).toMatchObject({ hotkey: "ctrl+shift+space" });

    await user.click(screen.getByRole("button", { name: "禁用" }));
    expect(screen.getByLabelText("当前快捷键")).toHaveTextContent("已禁用");
    await user.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(putBodies).toHaveLength(2));
    expect(putBodies[1]).toMatchObject({ hotkey: "" });
  });

  it("switches to realtime mode and updates endpoint preview to ws://.../realtime", async () => {
    const putBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/admin/asr" && method === "GET") {
        return jsonResponse({
          asr: {
            enabled: true,
            configured: true,
            baseUrl: "http://127.0.0.1:8000/v1",
            hasApiKey: false,
            maskedKey: "",
            apiKeySource: "none",
            model: "qwen3-asr-1.7b",
            language: "",
            prompt: "",
            hotkey: "alt+v",
            mode: "chunked",
            streaming: true,
            maxDurationSeconds: 120,
            maxSizeBytes: 15 * 1024 * 1024,
            timeoutMs: 60_000,
          },
        });
      }
      if (url === "/api/admin/asr" && method === "PUT") {
        const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
        putBodies.push(patch);
        return jsonResponse({
          asr: {
            enabled: true,
            configured: true,
            baseUrl: "http://127.0.0.1:8000/v1",
            hasApiKey: false,
            maskedKey: "",
            apiKeySource: "none",
            model: "qwen3-asr-1.7b",
            language: "",
            prompt: "",
            hotkey: "alt+v",
            mode: "realtime",
            streaming: false,
            maxDurationSeconds: 120,
            maxSizeBytes: 15 * 1024 * 1024,
            timeoutMs: 60_000,
          },
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderSection();

    await screen.findByText("http://127.0.0.1:8000/v1/audio/transcriptions");
    await pickSelectOption(
      user,
      screen.getByRole("combobox", { name: "转写模式" }),
      "实时流式（WebSocket /v1/realtime，私有化 vLLM）",
    );
    expect(screen.getByText("ws://127.0.0.1:8000/v1/realtime")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]).toMatchObject({ mode: "realtime" });
  });
});
