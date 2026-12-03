import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownText } from "../chat/MessageItem";
import { MermaidDiagram, parseSvgNaturalSize } from "./MermaidDiagram";
import { clearSvgCache } from "./mermaid-cache";
import { renderMermaidSvg, themeVariablesFor } from "./mermaid-render";

const { initializeMock, renderMock } = vi.hoisted(() => ({
  initializeMock: vi.fn(),
  renderMock: vi.fn(),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: initializeMock,
    render: (id: string, text: string) => renderMock(id, text),
  },
}));

const SOURCE = "erDiagram\n  channels ||--o{ orders : channel_id";

describe("MermaidDiagram", () => {
  beforeEach(() => {
    initializeMock.mockReset();
    renderMock.mockReset();
    clearSvgCache();
  });

  it("renders the chart once the source is complete", async () => {
    renderMock.mockResolvedValue({ svg: '<svg data-testid="chart"></svg>' });

    render(<MermaidDiagram source={SOURCE} />);

    expect(await screen.findByTestId("chart")).toBeInTheDocument();
    expect(renderMock).toHaveBeenCalledWith(expect.any(String), SOURCE);
  });

  it("paints a cached diagram again instead of blinking through the placeholder", async () => {
    renderMock.mockResolvedValue({ svg: '<svg data-testid="chart"></svg>' });

    const first = render(<MermaidDiagram source={SOURCE} />);
    await screen.findByTestId("chart");
    first.unmount();

    render(<MermaidDiagram source={SOURCE} />);

    // No placeholder frame: the cached svg is there on the first render.
    expect(screen.queryByText(/正在渲染图表/)).not.toBeInTheDocument();
    expect(screen.getByTestId("chart")).toBeInTheDocument();
    expect(renderMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the source when the diagram does not parse", async () => {
    renderMock.mockRejectedValue(new Error("Parse error on line 2"));

    render(<MermaidDiagram source={"graph TD; A-->; B"} />);

    expect(await screen.findByText(/图表语法有误/)).toBeInTheDocument();
    expect(screen.getByText(/graph TD; A-->; B/)).toBeInTheDocument();
  });

  it("toggles between the chart and its source", async () => {
    renderMock.mockResolvedValue({ svg: '<svg data-testid="chart"></svg>' });
    const user = userEvent.setup();

    render(<MermaidDiagram source={SOURCE} />);
    await screen.findByTestId("chart");

    await user.click(screen.getByRole("button", { name: "源码" }));
    expect(screen.queryByTestId("chart")).not.toBeInTheDocument();
    expect(screen.getByText(/channels \|\|--o\{ orders/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "图表" }));
    expect(await screen.findByTestId("chart")).toBeInTheDocument();
  });

  it("opens fullscreen dialog from the button, zooms in/out/resets, and closes", async () => {
    renderMock.mockResolvedValue({
      svg: '<svg viewBox="0 0 1200 600" style="max-width: 1200px;"><g data-testid="chart"></g></svg>',
    });
    const user = userEvent.setup();

    render(<MermaidDiagram source={SOURCE} />);
    await screen.findByTestId("chart");

    await user.click(screen.getByRole("button", { name: "全屏查看图表" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();

    const stage = within(dialog).getByTestId("mermaid-fullscreen-stage");
    expect(stage).toHaveStyle({ width: "1200px", height: "600px" });
    expect(within(dialog).getByRole("button", { name: "重置缩放" })).toHaveTextContent("100%");

    // Zoom in to 125%.
    await user.click(within(dialog).getByRole("button", { name: "放大" }));
    expect(within(dialog).getByRole("button", { name: "重置缩放" })).toHaveTextContent("125%");
    expect(stage).toHaveStyle({ width: "1500px", height: "750px" });

    // Reset to 100%, then zoom out to 75%.
    await user.click(within(dialog).getByRole("button", { name: "重置缩放" }));
    expect(within(dialog).getByRole("button", { name: "重置缩放" })).toHaveTextContent("100%");
    await user.click(within(dialog).getByRole("button", { name: "缩小" }));
    expect(within(dialog).getByRole("button", { name: "重置缩放" })).toHaveTextContent("75%");
    expect(stage).toHaveStyle({ width: "900px", height: "450px" });

    // Reach lower bound (25%) and upper bound (400%) to verify disabled states.
    await user.click(within(dialog).getByRole("button", { name: "缩小" }));
    await user.click(within(dialog).getByRole("button", { name: "缩小" }));
    expect(within(dialog).getByRole("button", { name: "重置缩放" })).toHaveTextContent("25%");
    expect(within(dialog).getByRole("button", { name: "缩小" })).toBeDisabled();

    await user.click(within(dialog).getByRole("button", { name: "重置缩放" }));
    for (let i = 0; i < 12; i += 1) {
      await user.click(within(dialog).getByRole("button", { name: "放大" }));
    }
    expect(within(dialog).getByRole("button", { name: "重置缩放" })).toHaveTextContent("400%");
    expect(within(dialog).getByRole("button", { name: "放大" })).toBeDisabled();

    // Ctrl + wheel zooms smoothly too.
    const viewport = stage.parentElement?.parentElement;
    expect(viewport).not.toBeNull();
    fireEvent.wheel(viewport!, { deltaY: 100, ctrlKey: true });
    expect(within(dialog).getByRole("button", { name: "重置缩放" })).toHaveTextContent("385%");

    await user.click(within(dialog).getByRole("button", { name: "关闭全屏" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens fullscreen dialog when clicking the rendered diagram inline", async () => {
    renderMock.mockResolvedValue({
      svg: '<svg viewBox="0 0 800 400"><g data-testid="chart"></g></svg>',
    });
    const user = userEvent.setup();

    render(<MermaidDiagram source={SOURCE} />);
    const chart = await screen.findByTestId("chart");

    await user.click(chart);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("hides fullscreen button in source view or when parsing fails", async () => {
    renderMock.mockResolvedValue({ svg: '<svg data-testid="chart"></svg>' });
    const user = userEvent.setup();

    render(<MermaidDiagram source={SOURCE} />);
    await screen.findByTestId("chart");
    expect(screen.getByRole("button", { name: "全屏查看图表" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "源码" }));
    expect(screen.queryByRole("button", { name: "全屏查看图表" })).not.toBeInTheDocument();

    clearSvgCache();
    renderMock.mockRejectedValue(new Error("Parse error"));
    render(<MermaidDiagram source={"graph TD; bad"} />);
    await screen.findByText(/图表语法有误/);
    expect(screen.queryByRole("button", { name: "全屏查看图表" })).not.toBeInTheDocument();
  });
});

describe("parseSvgNaturalSize", () => {
  it("parses viewBox width and height including negative origins", () => {
    expect(parseSvgNaturalSize('<svg viewBox="0 0 1200 600"></svg>')).toEqual({
      width: 1200,
      height: 600,
    });
    expect(parseSvgNaturalSize('<svg viewBox="-12 -8 840.5 420.25"><rect width="10" height="10"/></svg>')).toEqual({
      width: 840.5,
      height: 420.25,
    });
  });

  it("falls back to numeric width/height attributes on root svg only", () => {
    expect(parseSvgNaturalSize('<svg width="640" height="320px"></svg>')).toEqual({
      width: 640,
      height: 320,
    });
    expect(parseSvgNaturalSize('<svg width="100%" height="320"></svg>')).toBeNull();
    expect(parseSvgNaturalSize('<svg><rect width="100" height="100"/></svg>')).toBeNull();
  });
});

describe("mermaid-render neo theme configuration", () => {
  beforeEach(() => {
    initializeMock.mockReset();
    renderMock.mockReset();
    clearSvgCache();
  });

  it("maps light and dark design tokens without gradients and with subtle shadows", () => {
    const light = themeVariablesFor(false);
    expect(light).toMatchObject({
      darkMode: false,
      radius: 8,
      strokeWidth: 1.25,
      useGradient: false,
      primaryBorderColor: "rgb(199, 210, 254)",
      dropShadow: "drop-shadow(0px 1px 2px rgba(24, 24, 27, 0.06))",
      rowOdd: "rgb(255, 255, 255)",
      rowEven: "rgb(244, 244, 245)",
    });

    const dark = themeVariablesFor(true);
    expect(dark).toMatchObject({
      darkMode: true,
      radius: 8,
      strokeWidth: 1.25,
      useGradient: false,
      primaryBorderColor: "rgb(67, 56, 138)",
      dropShadow: "drop-shadow(0px 2px 4px rgba(0, 0, 0, 0.35))",
      rowOdd: "rgb(18, 18, 22)",
      rowEven: "rgb(27, 27, 33)",
    });
  });

  it("initializes mermaid with neo look, strict security, and tuned layout options", async () => {
    renderMock.mockResolvedValue({ svg: '<svg data-testid="neo-chart"></svg>' });

    await renderMermaidSvg("flowchart LR\n  A --> B", { dark: true, id: "neo-test" });

    expect(initializeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "base",
        look: "neo",
        darkMode: true,
        flowchart: expect.objectContaining({ curve: "basis" }),
        sequence: expect.objectContaining({ height: 46 }),
      }),
    );
  });
});

describe("MarkdownText with a mermaid fence", () => {
  beforeEach(() => {
    renderMock.mockReset();
    clearSvgCache();
    renderMock.mockResolvedValue({ svg: '<svg data-testid="chart"></svg>' });
  });

  it("turns a ```mermaid block into a diagram", async () => {
    render(<MarkdownText content={"表关系：\n\n```mermaid\nerDiagram\n  a ||--o{ b : ref\n```\n"} />);

    expect(await screen.findByTestId("chart")).toBeInTheDocument();
  });

  it("keeps other fences as copyable code", () => {
    render(<MarkdownText content={"```ts\nconst a = 1;\n```\n"} />);

    expect(screen.getByRole("button", { name: "复制代码" })).toBeInTheDocument();
    expect(renderMock).not.toHaveBeenCalled();
  });
});
