import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VoiceInputButton } from "./VoiceInputButton";

class FakeMediaRecorder {
  static isTypeSupported = vi.fn((mime: string) => mime === "audio/webm;codecs=opus");
  static instances: FakeMediaRecorder[] = [];

  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(
    readonly stream: MediaStream,
    options?: { mimeType?: string },
  ) {
    this.mimeType = options?.mimeType ?? "audio/webm";
    FakeMediaRecorder.instances.push(this);
  }

  start() {
    this.state = "recording";
  }

  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["fake-audio"], { type: this.mimeType }) });
    this.onstop?.();
  }
}

function setupMicMock(getUserMedia = vi.fn()) {
  const stopTrack = vi.fn();
  const fakeStream = {
    getTracks: () => [{ stop: stopTrack }],
  } as unknown as MediaStream;
  if (getUserMedia.getMockImplementation() === undefined) {
    getUserMedia.mockResolvedValue(fakeStream);
  }
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  return { getUserMedia, stopTrack };
}

function renderButton(overrides: Partial<Parameters<typeof VoiceInputButton>[0]> = {}) {
  const onTranscribed = vi.fn();
  const onError = vi.fn();
  const onStateChange = vi.fn();
  const result = render(
    <VoiceInputButton
      disabled={false}
      modelName="qwen3-asr-1.7b"
      hotkey="alt+v"
      onTranscribed={onTranscribed}
      onError={onError}
      onStateChange={onStateChange}
      {...overrides}
    />,
  );
  return { ...result, onTranscribed, onError, onStateChange };
}

beforeEach(() => {
  FakeMediaRecorder.instances = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("VoiceInputButton", () => {
  it("disables the button when browser recording is unsupported", () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: undefined,
    });
    vi.stubGlobal("MediaRecorder", undefined);
    renderButton();
    expect(screen.getByRole("button", { name: "语音输入" })).toBeDisabled();
  });

  it("records, transcribes via /api/asr/transcribe, and releases mic tracks", async () => {
    const { stopTrack } = setupMicMock();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/asr/transcribe" && init?.method === "POST") {
        expect(init.body).toBeInstanceOf(FormData);
        const file = (init.body as FormData).get("file") as File;
        expect(file.name).toBe("recording.webm");
        return new Response(JSON.stringify({ text: "本月订单量是多少" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { onTranscribed, onError } = renderButton();

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    const stopButton = await screen.findByRole("button", { name: "停止并识别" });
    expect(stopButton).toHaveTextContent("");
    expect(screen.getByRole("status").querySelector("svg")).toBeInTheDocument();
    expect(screen.queryByText("完成")).not.toBeInTheDocument();
    expect(screen.queryByText("松开结束")).not.toBeInTheDocument();

    await user.click(stopButton);
    await waitFor(() => expect(onTranscribed).toHaveBeenCalledWith("本月订单量是多少"));
    expect(onError).toHaveBeenCalledWith(null);
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it("cancels recording without calling the transcription API", async () => {
    const { stopTrack } = setupMicMock();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { onTranscribed } = renderButton();

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    await user.click(await screen.findByRole("button", { name: "取消录音" }));

    expect(await screen.findByRole("button", { name: "语音输入" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onTranscribed).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it("reports permission denial errors cleanly", async () => {
    const denied = new Error("denied");
    denied.name = "NotAllowedError";
    const getUserMedia = vi.fn().mockRejectedValue(denied);
    setupMicMock(getUserMedia);
    const user = userEvent.setup();
    const { onError } = renderButton();

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(expect.stringContaining("未获得麦克风权限")),
    );
  });

  it("supports push-to-talk with Alt+V inside the composer textarea and ignores quick taps", async () => {
    let now = 1_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    const { stopTrack } = setupMicMock();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/asr/transcribe" && init?.method === "POST") {
        return new Response(JSON.stringify({ text: "按住说话转写结果" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const textareaRef = createRef<HTMLTextAreaElement>();
    const onTranscribed = vi.fn();
    const onError = vi.fn();
    render(
      <div>
        <textarea ref={textareaRef} aria-label="输入问题" />
        <input aria-label="其他输入框" />
        <VoiceInputButton
          disabled={false}
          modelName="qwen3-asr-1.7b"
          hotkey="alt+v"
          targetInputRef={textareaRef}
          onTranscribed={onTranscribed}
          onError={onError}
        />
      </div>,
    );

    const foreignInput = screen.getByLabelText("其他输入框");
    fireEvent.keyDown(foreignInput, { code: "KeyV", key: "v", altKey: true });
    expect(FakeMediaRecorder.instances).toHaveLength(0);

    // Quick tap (< 250ms) inside composer textarea cancels without uploading.
    const textarea = screen.getByLabelText("输入问题");
    fireEvent.keyDown(textarea, { code: "KeyV", key: "v", altKey: true });
    expect(await screen.findByRole("button", { name: "停止并识别" })).toBeInTheDocument();
    expect(screen.queryByText("松开结束")).not.toBeInTheDocument();
    expect(screen.getByRole("status").querySelector("svg")).toBeInTheDocument();
    now = 1_100;
    fireEvent.keyUp(textarea, { code: "KeyV", key: "v" });
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(expect.stringContaining("按住时间太短")),
    );
    expect(fetchMock).not.toHaveBeenCalled();

    // Hold >= 250ms transcribes on release; key repeat does not spawn another recorder.
    now = 2_000;
    fireEvent.keyDown(textarea, { code: "KeyV", key: "v", altKey: true });
    expect(await screen.findByRole("button", { name: "停止并识别" })).toBeInTheDocument();
    fireEvent.keyDown(textarea, { code: "KeyV", key: "v", altKey: true, repeat: true });
    expect(FakeMediaRecorder.instances).toHaveLength(2);
    now = 2_800;
    fireEvent.keyUp(textarea, { code: "KeyV", key: "v" });

    await waitFor(() => expect(onTranscribed).toHaveBeenCalledWith("按住说话转写结果"));
    expect(stopTrack).toHaveBeenCalledTimes(2);
    nowSpy.mockRestore();
  });

  it("cancels hotkey recording on Escape without transcribing", async () => {
    const { stopTrack } = setupMicMock();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderButton();

    fireEvent.keyDown(window, { code: "KeyV", key: "v", altKey: true });
    expect(await screen.findByRole("button", { name: "停止并识别" })).toBeInTheDocument();

    fireEvent.keyDown(window, { code: "Escape", key: "Escape" });
    expect(await screen.findByRole("button", { name: "语音输入" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it("streams interim transcription preview chunks while speaking when enabled", async () => {
    type AudioProcessHandler = (event: {
      inputBuffer: { getChannelData: () => Float32Array };
    }) => void;
    const capture: { handler: AudioProcessHandler | null } = { handler: null };
    class FakeAudioContext {
      sampleRate = 16_000;
      state = "running";
      destination = {};
      resume = vi.fn(async () => undefined);
      close = vi.fn(async () => undefined);
      createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      createAnalyser = () => ({
        fftSize: 256,
        smoothingTimeConstant: 0.6,
        frequencyBinCount: 128,
        getByteFrequencyData: (arr: Uint8Array) => arr.fill(100),
        disconnect: vi.fn(),
      });
      createGain = () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() });
      createScriptProcessor = () => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
        set onaudioprocess(fn: AudioProcessHandler | null) {
          capture.handler = fn;
        },
        get onaudioprocess() {
          return capture.handler;
        },
      });
    }

    setupMicMock();
    vi.stubGlobal("AudioContext", FakeAudioContext);

    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/asr/transcribe" && init?.method === "POST") {
        calls.push(url);
        const text = calls.length === 1 ? "帮我查一下" : "帮我查一下上月收入";
        return new Response(JSON.stringify({ text }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onPartialTranscript = vi.fn();
    const onTranscribed = vi.fn();
    renderButton({ streaming: true, onPartialTranscript, onTranscribed });

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "语音输入" }));
    expect(await screen.findByRole("button", { name: "停止并识别" })).toBeInTheDocument();

    // Feed 1 second of simulated speech PCM (16,000 samples @ 16 kHz).
    const speech = new Float32Array(16_000).fill(0.2);
    capture.handler?.({ inputBuffer: { getChannelData: () => speech } });

    await waitFor(() => expect(onPartialTranscript).toHaveBeenCalledWith("帮我查一下"), {
      timeout: 3_500,
    });

    await user.click(screen.getByRole("button", { name: "停止并识别" }));
    await waitFor(() => expect(onTranscribed).toHaveBeenCalledWith("帮我查一下上月收入"));
  });

  it("does not listen to push-to-talk shortcuts when hotkey is disabled", () => {
    setupMicMock();
    renderButton({ hotkey: "" });

    fireEvent.keyDown(window, { code: "KeyV", key: "v", altKey: true });
    expect(FakeMediaRecorder.instances).toHaveLength(0);
  });

  it("streams PCM16 chunks and applies deltas/done over /api/asr/realtime in realtime mode", async () => {
    const capture: {
      handler: ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
    } = { handler: null };
    class FakeAudioContext {
      sampleRate = 16_000;
      state = "running";
      destination = {};
      resume = vi.fn(async () => undefined);
      close = vi.fn(async () => undefined);
      createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      createAnalyser = () => ({
        fftSize: 256,
        smoothingTimeConstant: 0.6,
        frequencyBinCount: 128,
        getByteFrequencyData: (arr: Uint8Array) => arr.fill(80),
        disconnect: vi.fn(),
      });
      createGain = () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() });
      createScriptProcessor = () => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
        set onaudioprocess(fn: typeof capture.handler) {
          capture.handler = fn;
        },
        get onaudioprocess() {
          return capture.handler;
        },
      });
    }

    const sent: Array<Record<string, unknown>> = [];
    class FakeWebSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      static CLOSED = 3;
      readyState = 1;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(readonly url: string) {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: "ready" }) }));
      }
      send(raw: string) {
        const msg = JSON.parse(raw) as Record<string, unknown>;
        sent.push(msg);
        if (msg.type === "audio") {
          queueMicrotask(() =>
            this.onmessage?.({ data: JSON.stringify({ type: "delta", text: "今天" }) }),
          );
        } else if (msg.type === "commit") {
          queueMicrotask(() =>
            this.onmessage?.({ data: JSON.stringify({ type: "done", text: "今天销售额" }) }),
          );
        }
      }
      close() {
        this.readyState = 3;
      }
    }

    const { stopTrack } = setupMicMock();
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("WebSocket", FakeWebSocket);

    const onPartialTranscript = vi.fn();
    const onTranscribed = vi.fn();
    renderButton({ mode: "realtime", onPartialTranscript, onTranscribed });

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "语音输入" }));
    expect(await screen.findByRole("button", { name: "停止并识别" })).toBeInTheDocument();

    const speech = new Float32Array(320).fill(0.2);
    capture.handler?.({ inputBuffer: { getChannelData: () => speech } });
    await waitFor(() => expect(onPartialTranscript).toHaveBeenCalledWith("今天"));

    await user.click(screen.getByRole("button", { name: "停止并识别" }));
    await waitFor(() => expect(onTranscribed).toHaveBeenCalledWith("今天销售额"));
    expect(sent.map((m) => m.type)).toEqual(["audio", "commit"]);
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });
});
