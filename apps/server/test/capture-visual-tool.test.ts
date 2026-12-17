import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, type DbHandle } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { createConversation } from "../src/db/repositories/conversations.js";
import { insertReport } from "../src/db/repositories/reports.js";
import { insertUser } from "../src/db/repositories/users.js";
import type { PoolRegistry } from "../src/agent/datasource/pool.js";
import { VisualCaptureBridge } from "../src/agent/visual-capture-bridge.js";
import { buildAgentTools } from "../src/agent/tools/index.js";
import {
  createCaptureVisualTool,
  type CaptureVisualDetails,
} from "../src/agent/tools/capture-visual.js";
import type { AgentToolContext } from "../src/agent/tools/context.js";
import { ArtifactStore } from "../src/services/artifacts.js";
import { testConfig as config } from "./helpers/config.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

let root: string;
let handle: DbHandle;
let artifacts: ArtifactStore;
let userId: string;
let otherUserId: string;
let conversationId: string;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-capture-visual-"));
  handle = createDb(path.join(root, "test.db"));
  migrateDb(handle.db);
  artifacts = new ArtifactStore(handle.db, path.join(root, "artifacts"));
  await artifacts.init();

  userId = randomUUID();
  otherUserId = randomUUID();
  insertUser(handle.db, {
    id: userId,
    username: "alice",
    passwordHash: "hash",
    role: "user",
    createdAt: Date.now(),
  });
  insertUser(handle.db, {
    id: otherUserId,
    username: "bob",
    passwordHash: "hash",
    role: "user",
    createdAt: Date.now(),
  });
  conversationId = createConversation(handle.db, { userId, datasourceId: null, sourceKind: "file" }).id;
});

afterEach(() => {
  handle.sqlite.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function context(overrides: Partial<AgentToolContext> = {}): AgentToolContext {
  return {
    db: handle.db,
    config,
    pools: {} as PoolRegistry,
    artifacts,
    userId,
    conversationId,
    datasourceId: null,
    sourceKind: "file",
    runId: "run-1",
    skillsDir: path.join(root, "skills"),
    modelSupportsVision: true,
    ...overrides,
  };
}

describe("capture_visual tool", () => {
  it("is only registered in buildAgentTools when canCaptureVisual is true", () => {
    expect(buildAgentTools(context()).map((t) => t.name)).not.toContain("capture_visual");
    expect(
      buildAgentTools(context(), { canCaptureVisual: false }).map((t) => t.name),
    ).not.toContain("capture_visual");
    expect(
      buildAgentTools(context(), { canCaptureVisual: true }).map((t) => t.name),
    ).toContain("capture_visual");
  });

  it("refuses execution when current model does not support vision", async () => {
    const tool = createCaptureVisualTool(context({ modelSupportsVision: false }));
    const result = await tool.execute(
      "call-1",
      { targetType: "mermaid", mermaidSource: "graph TD; A-->B;" },
      undefined,
      undefined,
      undefined as never,
    );
    expect(result.isError).toBe(true);
    expect((result.details as CaptureVisualDetails).code).toBe("VISION_NOT_SUPPORTED");
  });

  it("reads kind=image artifacts directly on the server without needing a browser", async () => {
    const meta = await artifacts.createImage({
      conversationId,
      userId,
      runId: "run-1",
      pngBuffer: TINY_PNG,
      spec: {
        title: "分布箱线图",
        mimeType: "image/png",
        sizeBytes: TINY_PNG.length,
        width: 1,
        height: 1,
      },
    });
    const tool = createCaptureVisualTool(context());
    const result = await tool.execute(
      "call-1",
      { targetType: "artifact", artifactId: meta.id },
      undefined,
      undefined,
      undefined as never,
    );

    expect(result.isError).toBeFalsy();
    expect(result.details).toMatchObject({
      targetType: "artifact",
      source: "server",
      mimeType: "image/png",
    });
    const blocks = result.content as unknown as Array<{ type: string; data?: string; mimeType?: string }>;
    expect(blocks.some((b) => b.type === "image" && b.data === TINY_PNG.toString("base64"))).toBe(
      true,
    );
  });

  it("enforces artifact and report ownership and rejects excel artifacts", async () => {
    const otherConv = createConversation(handle.db, {
      userId: otherUserId,
      datasourceId: null,
      sourceKind: "file",
    }).id;
    const otherChart = artifacts.createChart({
      conversationId: otherConv,
      userId: otherUserId,
      runId: "run-other",
      columns: [],
      spec: { option: {} },
      rowCount: 1,
    });
    const excel = artifacts.createExcel({
      conversationId,
      userId,
      runId: "run-1",
      spec: { filename: "out.xlsx", sheets: [{ name: "Sheet1", artifactId: "a1", rowCount: 1 }], totalRows: 1 },
      rowCount: 1,
    });
    const otherReport = insertReport(handle.db, {
      conversationId: otherConv,
      userId: otherUserId,
      title: "他人报告",
      markdown: "# secret",
      artifactIds: [],
    });

    const tool = createCaptureVisualTool(context());

    const crossArtifact = await tool.execute(
      "call-1",
      { targetType: "artifact", artifactId: otherChart.id },
      undefined,
      undefined,
      undefined as never,
    );
    expect(crossArtifact.isError).toBe(true);
    expect((crossArtifact.details as CaptureVisualDetails).code).toBe("ARTIFACT_NOT_FOUND");

    const excelResult = await tool.execute(
      "call-2",
      { targetType: "artifact", artifactId: excel.id },
      undefined,
      undefined,
      undefined as never,
    );
    expect(excelResult.isError).toBe(true);
    expect((excelResult.details as CaptureVisualDetails).code).toBe("UNSUPPORTED_VISUAL_KIND");

    const crossReport = await tool.execute(
      "call-3",
      { targetType: "report", reportId: otherReport.id },
      undefined,
      undefined,
      undefined as never,
    );
    expect(crossReport.isError).toBe(true);
    expect((crossReport.details as CaptureVisualDetails).code).toBe("REPORT_NOT_FOUND");
  });

  it("bridges chart/custom/mermaid targets through VisualCaptureBridge and returns image block", async () => {
    const chart = artifacts.createChart({
      conversationId,
      userId,
      runId: "run-1",
      columns: [],
      spec: { option: { series: [{ type: "bar", data: [1, 2] }] }, chart: { title: "销量" } },
      rowCount: 2,
    });

    const onRequest = vi.fn((runId: string, payload: { requestId: string }) => {
      queueMicrotask(() => {
        bridge.submitResult(runId, payload.requestId, {
          ok: true,
          imageBuffer: TINY_PNG,
          mimeType: "image/png",
          width: 720,
          height: 360,
          source: "offscreen",
        });
      });
    });
    const bridge = new VisualCaptureBridge({
      onRequest,
      hasWebClient: () => true,
    });

    const tool = createCaptureVisualTool(context({ visualCaptureBridge: bridge }));
    const chartOutcome = await tool.execute(
      "call-chart",
      { targetType: "artifact", artifactId: chart.id, width: 720 },
      undefined,
      undefined,
      undefined as never,
    );

    expect(chartOutcome.isError).toBeFalsy();
    expect(chartOutcome.details).toMatchObject({
      targetType: "artifact",
      source: "offscreen",
      mimeType: "image/png",
      width: 720,
      height: 360,
    });
    const blocks = chartOutcome.content as unknown as Array<{ type: string; data?: string }>;
    expect(blocks.some((b) => b.type === "image" && b.data === TINY_PNG.toString("base64"))).toBe(
      true,
    );

    const customOutcome = await tool.execute(
      "call-map",
      {
        targetType: "custom",
        renderer: "mapbox",
        payload: { center: [121.47, 31.23], zoom: 11 },
      },
      undefined,
      undefined,
      undefined as never,
    );
    expect(customOutcome.isError).toBeFalsy();
    expect(onRequest).toHaveBeenCalledTimes(2);
    expect(onRequest.mock.calls[1]![1]).toMatchObject({
      toolCallId: "call-map",
      target: {
        kind: "custom",
        renderer: "mapbox",
        payload: { center: [121.47, 31.23], zoom: 11 },
      },
    });
  });
});
