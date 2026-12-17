import { Type, type Static } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { VisualCaptureTarget } from "@datachat/shared";
import { resolveUserAccess } from "../../auth/access.js";
import { findReport } from "../../db/repositories/reports.js";
import { findUserById } from "../../db/repositories/users.js";
import { artifactRunVisible } from "../../services/scope-access.js";
import {
  errorMessage,
  errorResult,
  textResult,
  type AgentToolContext,
} from "./context.js";

const MAX_MERMAID_CHARS = 32_000;
const MAX_CUSTOM_PAYLOAD_BYTES = 256 * 1024;
const MAX_DIRECT_IMAGE_BYTES = 4 * 1024 * 1024;
const RENDERER_NAME_RE = /^[a-z][a-z0-9_:-]{0,63}$/i;

const captureVisualParameters = Type.Object({
  targetType: Type.Union(
    [
      Type.Literal("artifact"),
      Type.Literal("mermaid"),
      Type.Literal("report"),
      Type.Literal("custom"),
    ],
    {
      description:
        "要查看的渲染目标类型：artifact（如 make_chart 生成的图表、python_analyze 静图或扩展自定义可视化产物）、mermaid（Mermaid 源码图）、report（报告）、custom（自定义渲染器卡片）",
    },
  ),
  artifactId: Type.Optional(
    Type.String({
      minLength: 1,
      description: "targetType 为 artifact 时必填：对应可视化产物的 artifactId",
    }),
  ),
  mermaidSource: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: MAX_MERMAID_CHARS,
      description: "targetType 为 mermaid 时必填：不含 ```mermaid 围栏的 Mermaid 源码",
    }),
  ),
  reportId: Type.Optional(
    Type.String({
      minLength: 1,
      description: "targetType 为 report 时必填：目标报告 ID",
    }),
  ),
  renderer: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 64,
      description: "targetType 为 custom 时必填：前端注册的自定义渲染器标识（如 mapbox）",
    }),
  ),
  payload: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description: "targetType 为 custom 时传给自定义渲染器的 JSON 数据载荷",
    }),
  ),
  width: Type.Optional(
    Type.Integer({
      minimum: 320,
      maximum: 1600,
      description: "可选：截图视口宽度（像素，320..1600，默认 720）",
    }),
  ),
  height: Type.Optional(
    Type.Integer({
      minimum: 200,
      maximum: 2400,
      description: "可选：截图视口高度（像素，200..2400）",
    }),
  ),
  theme: Type.Optional(
    Type.Union([Type.Literal("light"), Type.Literal("dark"), Type.Literal("auto")], {
      description: "可选：截图主题（light / dark / auto）",
    }),
  ),
});

export type CaptureVisualParams = Static<typeof captureVisualParameters>;

export interface CaptureVisualDetails {
  targetType: CaptureVisualParams["targetType"];
  targetKey?: string;
  requestId?: string;
  source?: "server" | "live" | "offscreen";
  mimeType?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  code?: string;
  message?: string;
}

function isUserAdmin(ctx: AgentToolContext): boolean {
  const user = findUserById(ctx.db, ctx.userId);
  if (!user) return false;
  return resolveUserAccess(ctx.db, user).isAdmin;
}

export function createCaptureVisualTool(
  ctx: AgentToolContext,
): ToolDefinition<typeof captureVisualParameters, CaptureVisualDetails> {
  return {
    name: "capture_visual",
    label: "查看渲染效果截图",
    description:
      "获取已生成可视化（ECharts 图表、Python 统计图、Mermaid 流程图、报告或地图等自定义可视化卡片）在页面中的真实渲染截图，用于检查文字遮挡、标签截断、图例重叠、地图视野或语法渲染错误。仅当当前模型支持视觉时可用。",
    parameters: captureVisualParameters,
    async execute(toolCallId, params, signal) {
      const fail = (
        code: string,
        message: string,
        extra: Partial<CaptureVisualDetails> = {},
      ) =>
        errorResult<CaptureVisualDetails>(code, message, {
          targetType: params.targetType,
          code,
          message,
          ...extra,
        });

      if (ctx.modelSupportsVision !== true) {
        return fail(
          "VISION_NOT_SUPPORTED",
          "当前模型不支持视觉能力，无法查看页面渲染截图。请直接基于真实数据完成分析与回答。",
        );
      }

      let target: VisualCaptureTarget;
      let targetKey: string;

      if (params.targetType === "artifact") {
        const artifactId = params.artifactId?.trim();
        if (!artifactId) {
          return fail("INVALID_TARGET", "targetType 为 artifact 时必须提供 artifactId");
        }
        const record = ctx.artifacts.get(artifactId);
        if (
          !record ||
          record.userId !== ctx.userId ||
          record.conversationId !== ctx.conversationId
        ) {
          return fail("ARTIFACT_NOT_FOUND", `未找到产物 ${artifactId} 或它不属于当前会话`, {
            targetKey: `artifact:${artifactId}`,
          });
        }
        const isAdmin = isUserAdmin(ctx);
        if (!artifactRunVisible(ctx.db, record.runId, isAdmin)) {
          return fail("DATA_SCOPE_NOT_VISIBLE", "该产物超出了你当前部门的数据范围，无法查看", {
            targetKey: `artifact:${record.id}`,
          });
        }
        if (record.kind === "excel") {
          return fail("UNSUPPORTED_VISUAL_KIND", "Excel 工作簿产物不支持视觉截图", {
            targetKey: `artifact:${record.id}`,
          });
        }

        if ((record.kind as string) === "image") {
          let image: Awaited<ReturnType<AgentToolContext["artifacts"]["readImage"]>>;
          try {
            image = await ctx.artifacts.readImage(record.id);
          } catch (error) {
            return fail(
              "IMAGE_READ_FAILED",
              `读取图片产物失败：${errorMessage(error)}`,
              { targetKey: `artifact:${record.id}` },
            );
          }
          if (!image || image.buffer.length === 0) {
            return fail("IMAGE_NOT_FOUND", "该图片产物的底层文件不存在", {
              targetKey: `artifact:${record.id}`,
            });
          }
          if (image.buffer.length > MAX_DIRECT_IMAGE_BYTES) {
            return fail("IMAGE_TOO_LARGE", "图片产物超出单次视觉查看体积上限", {
              targetKey: `artifact:${record.id}`,
            });
          }
          const summaryNote = `已加载静态图片产物（artifact:${record.id}，${image.buffer.length} 字节）。请结合渲染效果检查是否存在标签截断、重叠或可读性问题。`;
          return {
            content: [
              { type: "text", text: summaryNote },
              {
                type: "image",
                data: image.buffer.toString("base64"),
                mimeType: "image/png",
              },
            ] as unknown as ReturnType<typeof textResult>["content"],
            details: {
              targetType: "artifact",
              targetKey: `artifact:${record.id}`,
              source: "server",
              mimeType: "image/png",
              sizeBytes: image.buffer.length,
              message: "已获取静态图渲染结果",
            },
          };
        }

        target = {
          kind: "artifact",
          artifactId: record.id,
          artifactKind: record.kind,
        };
        targetKey = `artifact:${record.id}`;
      } else if (params.targetType === "report") {
        const reportId = params.reportId?.trim();
        if (!reportId) {
          return fail("INVALID_TARGET", "targetType 为 report 时必须提供 reportId");
        }
        const report = findReport(ctx.db, reportId);
        if (
          !report ||
          report.userId !== ctx.userId ||
          report.conversationId !== ctx.conversationId
        ) {
          return fail("REPORT_NOT_FOUND", `未找到报告 ${reportId} 或它不属于当前会话`, {
            targetKey: `report:${reportId}`,
          });
        }
        target = { kind: "report", reportId: report.id };
        targetKey = `report:${report.id}`;
      } else if (params.targetType === "mermaid") {
        const source = params.mermaidSource?.trim() ?? "";
        if (!source) {
          return fail("INVALID_TARGET", "targetType 为 mermaid 时必须提供 mermaidSource");
        }
        if (source.length > MAX_MERMAID_CHARS) {
          return fail(
            "INVALID_TARGET",
            `Mermaid 源码长度超出 ${MAX_MERMAID_CHARS} 字符上限`,
          );
        }
        target = { kind: "mermaid", source };
        targetKey = "mermaid";
      } else {
        const renderer = params.renderer?.trim() ?? "";
        if (!renderer || !RENDERER_NAME_RE.test(renderer)) {
          return fail(
            "INVALID_TARGET",
            "targetType 为 custom 时必须提供合法的 renderer 标识",
          );
        }
        if (params.payload !== undefined) {
          let payloadBytes = 0;
          try {
            payloadBytes = Buffer.byteLength(JSON.stringify(params.payload), "utf8");
          } catch {
            return fail("INVALID_TARGET", "custom payload 无法序列化为 JSON");
          }
          if (payloadBytes > MAX_CUSTOM_PAYLOAD_BYTES) {
            return fail("INVALID_TARGET", "custom payload 体积超出 256 KB 上限");
          }
        }
        target = {
          kind: "custom",
          renderer,
          ...(params.payload !== undefined ? { payload: params.payload } : {}),
        };
        targetKey = `custom:${renderer}`;
      }

      if (!ctx.visualCaptureBridge) {
        return fail(
          "CAPTURE_UNAVAILABLE",
          "当前运行环境未启用浏览器视觉截图桥接，无法获取页面渲染截图。",
          { targetKey },
        );
      }
      if (!ctx.runId) {
        return fail("CAPTURE_UNAVAILABLE", "缺少当前运行标识，无法发起截图请求。", {
          targetKey,
        });
      }

      const outcome = await ctx.visualCaptureBridge.requestCapture({
        runId: ctx.runId,
        toolCallId,
        target,
        ...(params.width !== undefined ? { width: params.width } : {}),
        ...(params.height !== undefined ? { height: params.height } : {}),
        ...(params.theme !== undefined ? { theme: params.theme } : {}),
        signal,
      });

      if (!outcome.ok) {
        return fail(outcome.code, outcome.message, {
          targetKey,
          requestId: outcome.requestId,
        });
      }

      const sourceLabel =
        outcome.source === "live"
          ? "页面已渲染组件"
          : outcome.source === "offscreen"
            ? "浏览器离屏渲染舞台"
            : "浏览器";
      const dimText =
        outcome.width && outcome.height ? `，尺寸 ${outcome.width}x${outcome.height}` : "";
      const summaryNote = `已通过${sourceLabel}截取「${targetKey}」的实际渲染画面（${outcome.mimeType}${dimText}，${outcome.imageBuffer.length} 字节）。请检查文字是否被截断/遮挡、图例与坐标轴是否清晰、布局是否合理；如发现问题请调整参数后重新生成。`;

      return {
        content: [
          { type: "text", text: summaryNote },
          {
            type: "image",
            data: outcome.imageBuffer.toString("base64"),
            mimeType: outcome.mimeType,
          },
        ] as unknown as ReturnType<typeof textResult>["content"],
        details: {
          targetType: params.targetType,
          targetKey,
          requestId: outcome.requestId,
          ...(outcome.source ? { source: outcome.source } : {}),
          mimeType: outcome.mimeType,
          ...(outcome.width !== undefined ? { width: outcome.width } : {}),
          ...(outcome.height !== undefined ? { height: outcome.height } : {}),
          sizeBytes: outcome.imageBuffer.length,
          message: `已获取页面截图（${outcome.source ?? "browser"}）`,
        },
      };
    },
  };
}
