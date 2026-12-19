import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "./Composer";

function renderComposer(overrides: Partial<Parameters<typeof Composer>[0]> = {}) {
  const onSend = vi.fn(async () => undefined);
  render(
    <Composer
      conversationReady
      active={false}
      canStop={false}
      models={[]}
      modelId=""
      modelPickerDisabled
      thinkingLevel="off"
      skills={[]}
      onModelChange={() => undefined}
      onThinkingChange={() => undefined}
      onSend={onSend}
      onStop={() => undefined}
      {...overrides}
    />,
  );
  return { onSend };
}

describe("Composer", () => {
  it("keeps the textarea editable while a run is active", async () => {
    const { onSend } = renderComposer({ active: true });
    const browser = userEvent.setup();

    const textarea = screen.getByLabelText("输入问题");
    expect(textarea).toBeEnabled();
    await browser.type(textarea, "next question");
    expect(textarea).toHaveValue("next question");
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("invokes a skill from the slash menu and sends it with the question", async () => {
    const { onSend } = renderComposer({
      skills: [
        { name: "monthly-revenue", description: "月度收入口径", scope: "global" },
        { name: "churn", description: "流失分析", scope: "datasource" },
      ],
    });
    const browser = userEvent.setup();

    const textarea = screen.getByLabelText("输入问题");
    await browser.type(textarea, "/");
    expect(screen.getByRole("listbox", { name: "选择技能" })).toBeInTheDocument();

    await browser.type(textarea, "month");
    await browser.click(screen.getByRole("option", { name: /monthly-revenue/ }));
    expect(screen.getByText(/技能 · monthly-revenue/)).toBeInTheDocument();
    expect(textarea).toHaveValue("");

    await browser.type(textarea, "本月收入多少");
    await browser.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("本月收入多少", "monthly-revenue");
  });

  it("can pick a skill for the next message while a run is active", async () => {
    renderComposer({
      active: true,
      skills: [{ name: "churn", description: "流失分析", scope: "global" }],
    });
    const browser = userEvent.setup();

    const textarea = screen.getByLabelText("输入问题");
    await browser.type(textarea, "/");
    expect(screen.getByRole("listbox", { name: "选择技能" })).toBeInTheDocument();
    await browser.click(screen.getByRole("option", { name: /churn/ }));
    expect(screen.getByText(/技能 · churn/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
  });

  it("opens the skill menu after text has already been typed", async () => {
    const { onSend } = renderComposer({
      skills: [{ name: "churn", description: "流失分析", scope: "global" }],
    });
    const browser = userEvent.setup();

    const textarea = screen.getByLabelText("输入问题");
    await browser.type(textarea, "请分析 ");
    await browser.type(textarea, "/churn");
    expect(screen.getByRole("listbox", { name: "选择技能" })).toBeInTheDocument();

    await browser.click(screen.getByRole("option", { name: /churn/ }));
    expect(textarea).toHaveValue("请分析 ");

    await browser.type(textarea, "近三个月流失");
    await browser.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("请分析 近三个月流失", "churn");
  });

  it("removes a selected skill before sending", async () => {
    const { onSend } = renderComposer({
      skills: [{ name: "churn", description: "流失分析", scope: "global" }],
    });
    const browser = userEvent.setup();

    const textarea = screen.getByLabelText("输入问题");
    await browser.type(textarea, "/");
    await browser.type(textarea, "churn");
    await browser.keyboard("{Enter}");
    expect(screen.getByText(/技能 · churn/)).toBeInTheDocument();

    await browser.click(screen.getByRole("button", { name: "移除技能" }));
    expect(screen.queryByText(/技能 · churn/)).not.toBeInTheDocument();

    await browser.type(textarea, "近三个月流失");
    await browser.keyboard("{Enter}");
    expect(onSend).toHaveBeenCalledWith("近三个月流失", undefined);
  });

  it("clears the selected skill when pressing Backspace on empty input", async () => {
    renderComposer({
      skills: [{ name: "churn", description: "流失分析", scope: "global" }],
    });
    const browser = userEvent.setup();

    const textarea = screen.getByLabelText("输入问题");
    await browser.type(textarea, "/churn{enter}");
    expect(screen.getByText(/技能 · churn/)).toBeInTheDocument();

    await browser.keyboard("{Backspace}");
    expect(screen.queryByText(/技能 · churn/)).not.toBeInTheDocument();
  });

  it("shows non-vision warning banner with one-click switch and allows sending attachment without text", async () => {
    const onModelChange = vi.fn();
    const { onSend } = renderComposer({
      models: [
        {
          id: "prov::text-model",
          modelId: "text-model",
          providerId: "prov",
          providerName: "Test",
          name: "Text Only",
          contextWindow: 128_000,
          maxTokens: 8_192,
          vision: false,
        },
        {
          id: "prov::vision-model",
          modelId: "vision-model",
          providerId: "prov",
          providerName: "Test",
          name: "Vision Pro",
          contextWindow: 128_000,
          maxTokens: 8_192,
          vision: true,
        },
      ],
      modelId: "prov::text-model",
      modelPickerDisabled: false,
      onModelChange,
      onAddAttachments: vi.fn(),
      pendingAttachments: [
        {
          localId: "a1",
          fileName: "scan.pdf",
          status: "ready",
          summary: {
            id: "att-1",
            conversationId: null,
            fileName: "scan.pdf",
            fileType: "pdf",
            mimeType: "application/pdf",
            sizeBytes: 2048,
            status: "ready",
            pageCount: 2,
            charCount: 100,
            tableCount: 0,
            imageCount: 1,
            scannedPages: [2],
            hasVisualContent: true,
            outline: [],
            tables: [],
            images: [],
            warnings: [],
            summary: "scan",
            error: null,
            createdAt: 1,
          },
        },
      ],
    });
    const browser = userEvent.setup();

    expect(screen.getByRole("button", { name: "上传附件" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("不支持视觉");
    expect(screen.getByRole("status")).toHaveTextContent("第 2 页扫描件");

    await browser.click(screen.getByRole("button", { name: "切换视觉模型" }));
    expect(onModelChange).toHaveBeenCalledWith("prov::vision-model");

    await browser.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("请分析我上传的附件内容", undefined);
  });

  it("hides the voice button when ASR is disabled and shows it when enabled", () => {
    const { rerender } = render(
      <Composer
        conversationReady
        active={false}
        canStop={false}
        models={[]}
        modelId=""
        modelPickerDisabled
        thinkingLevel="off"
        skills={[]}
        onModelChange={() => undefined}
        onThinkingChange={() => undefined}
        onSend={async () => undefined}
        onStop={() => undefined}
      />,
    );
    expect(screen.queryByRole("button", { name: "语音输入" })).not.toBeInTheDocument();

    rerender(
      <Composer
        conversationReady
        active={false}
        canStop={false}
        models={[]}
        modelId=""
        modelPickerDisabled
        thinkingLevel="off"
        skills={[]}
        asrEnabled
        asrModelName="qwen3-asr-1.7b"
        onModelChange={() => undefined}
        onThinkingChange={() => undefined}
        onSend={async () => undefined}
        onStop={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument();
  });
});
