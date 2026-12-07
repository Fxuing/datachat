import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ModelPicker } from "./ModelPicker";
import type { ChatModelInfo } from "../../lib/api";

const models: ChatModelInfo[] = [
  {
    id: "siliconflow::deepseek-ai/DeepSeek-V3.2",
    modelId: "deepseek-ai/DeepSeek-V3.2",
    providerId: "siliconflow",
    providerName: "SiliconFlow",
    name: "DeepSeek V3.2",
    contextWindow: 128000,
    maxTokens: 16384,
  },
  {
    id: "magpie::workbuddy-ai/deepseek-v4.1-flash-sg",
    modelId: "workbuddy-ai/deepseek-v4.1-flash-sg",
    providerId: "magpie",
    providerName: "Magpie",
    name: "DeepSeek-Flash",
    contextWindow: 128000,
    maxTokens: 8192,
  },
];

describe("ModelPicker", () => {
  it("shows the current model and thinking level in one trigger", () => {
    render(
      <ModelPicker
        models={models}
        modelId="magpie::workbuddy-ai/deepseek-v4.1-flash-sg"
        thinkingLevel="high"
        disabled={false}
        onModelChange={() => undefined}
        onThinkingChange={() => undefined}
      />,
    );
    expect(
      screen.getByRole("button", { name: "选择模型与思考等级" }),
    ).toHaveTextContent("DeepSeek-Flash · 高");
  });

  it("switches model and thinking level from the same panel", async () => {
    const onModelChange = vi.fn();
    const onThinkingChange = vi.fn();
    const browser = userEvent.setup();
    render(
      <ModelPicker
        models={models}
        modelId="siliconflow::deepseek-ai/DeepSeek-V3.2"
        thinkingLevel="off"
        disabled={false}
        onModelChange={onModelChange}
        onThinkingChange={onThinkingChange}
      />,
    );

    await browser.click(screen.getByRole("button", { name: "选择模型与思考等级" }));
    await browser.click(screen.getByRole("button", { name: "DeepSeek-Flash" }));
    expect(onModelChange).toHaveBeenCalledWith("magpie::workbuddy-ai/deepseek-v4.1-flash-sg");

    await browser.click(screen.getByRole("button", { name: "选择模型与思考等级" }));
    await browser.click(screen.getByRole("button", { name: "高" }));
    expect(onThinkingChange).toHaveBeenCalledWith("high");
  });

  it("shows only the selected model's supported thinking levels", async () => {
    const scopedModels: ChatModelInfo[] = [
      {
        ...models[0]!,
        id: "local::Qwen/Qwen4-35B-A3B-FP8",
        modelId: "Qwen/Qwen4-35B-A3B-FP8",
        name: "Qwen4-35B-A3B-FP8",
        reasoning: true,
        thinkingLevels: ["off", "low", "medium", "high"],
      },
      {
        ...models[1]!,
        id: "openai::gpt-4o",
        modelId: "gpt-4o",
        name: "GPT-4o",
        reasoning: false,
        thinkingLevels: ["off"],
      },
    ];
    const browser = userEvent.setup();
    render(
      <ModelPicker
        models={scopedModels}
        modelId="local::Qwen/Qwen4-35B-A3B-FP8"
        thinkingLevel="xhigh"
        disabled={false}
        onModelChange={() => undefined}
        onThinkingChange={() => undefined}
      />,
    );

    // Unsupported "xhigh" clamps to "high" in the trigger label.
    expect(
      screen.getByRole("button", { name: "选择模型与思考等级" }),
    ).toHaveTextContent("Qwen4-35B-A3B-FP8 · 高");

    await browser.click(screen.getByRole("button", { name: "选择模型与思考等级" }));
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "低" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "中" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "高" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "极简" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "极高" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "最大" })).not.toBeInTheDocument();
  });

  it("hides thinking buttons and omits thinking label for non-reasoning models", async () => {
    const nonReasoningModels: ChatModelInfo[] = [
      {
        ...models[0]!,
        id: "openai::gpt-4o",
        modelId: "gpt-4o",
        name: "GPT-4o",
        reasoning: false,
        thinkingLevels: ["off"],
      },
    ];
    const browser = userEvent.setup();
    render(
      <ModelPicker
        models={nonReasoningModels}
        modelId="openai::gpt-4o"
        thinkingLevel="high"
        disabled={false}
        onModelChange={() => undefined}
        onThinkingChange={() => undefined}
      />,
    );

    const trigger = screen.getByRole("button", { name: "选择模型与思考等级" });
    expect(trigger).toHaveTextContent("GPT-4o");
    expect(trigger).not.toHaveTextContent("·");

    await browser.click(trigger);
    expect(screen.getByText("当前模型不支持思考档位")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "高" })).not.toBeInTheDocument();
  });

  it("shows a vision badge for multimodal models", async () => {
    const visionModels: ChatModelInfo[] = [
      { ...models[0]!, vision: true },
      { ...models[1]!, vision: false },
    ];
    const browser = userEvent.setup();
    render(
      <ModelPicker
        models={visionModels}
        modelId={models[0]!.id}
        thinkingLevel="off"
        disabled={false}
        onModelChange={() => undefined}
        onThinkingChange={() => undefined}
      />,
    );

    await browser.click(screen.getByRole("button", { name: "选择模型与思考等级" }));
    expect(screen.getAllByLabelText("支持视觉")).toHaveLength(1);
  });
});
