import http from "node:http";
import https from "node:https";
import type { AppConfig } from "../config.js";
import type { ColumnInfo } from "../services/artifacts.js";

export interface SandboxInputDataset {
  alias: string;
  columns: ColumnInfo[];
  rowCount: number;
  truncated?: boolean;
  jsonl: string;
}

export interface SandboxInputRawFile {
  alias: string;
  originalFileName: string;
  fileType: "xlsx" | "csv";
  sizeBytes: number;
  dataBase64: string;
}

export interface SandboxOutputImage {
  filename: string;
  title: string;
  mimeType: string;
  dataBase64: string;
  sizeBytes: number;
  width?: number;
  height?: number;
}

export interface SandboxExecuteRequest {
  scriptCode: string;
  inputs: SandboxInputDataset[];
  rawFiles?: SandboxInputRawFile[];
  params: Record<string, unknown>;
  timeoutMs: number;
  maxOutputBytes: number;
  maxOutputRows: number;
  maxImages?: number;
  maxImageBytes?: number;
}

export interface SandboxExecuteResult {
  status: "ok" | "error" | "timeout";
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  summary?: unknown;
  columns?: unknown;
  resultJsonl?: string | null;
  truncated?: boolean;
  images?: SandboxOutputImage[];
  error?: string;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function isValidPngBuffer(buf: Buffer): boolean {
  return buf.length >= PNG_MAGIC.length && buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
}

export interface ScriptSandboxRunner {
  execute(request: SandboxExecuteRequest, signal?: AbortSignal): Promise<SandboxExecuteResult>;
}

export class SandboxError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SandboxError";
    this.code = code;
  }
}

const MAX_RESPONSE_BYTES = 36 * 1024 * 1024;

export class HttpSkillSandboxRunner implements ScriptSandboxRunner {
  private readonly targetUrl: string;
  private readonly token: string | undefined;

  constructor(options: { url: string; token?: string }) {
    this.targetUrl = options.url.trim();
    this.token = options.token;
  }

  async execute(
    payload: SandboxExecuteRequest,
    signal?: AbortSignal,
  ): Promise<SandboxExecuteResult> {
    if (signal?.aborted) {
      throw new SandboxError("SANDBOX_ABORTED", "脚本执行已取消");
    }

    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const headers: Record<string, string | number> = {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": body.length,
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const timeoutMs = Math.max(1_000, payload.timeoutMs) + 5_000;

    return new Promise<SandboxExecuteResult>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        fn();
      };

      let req: http.ClientRequest;

      const onAbort = () => {
        req?.destroy();
        finish(() => reject(new SandboxError("SANDBOX_ABORTED", "脚本执行已取消")));
      };

      try {
        if (this.targetUrl.startsWith("unix://")) {
          const socketPath = this.targetUrl.slice("unix://".length);
          if (!socketPath) {
            finish(() => reject(new SandboxError("SANDBOX_CONFIG_INVALID", "沙箱 Unix Socket 路径无效")));
            return;
          }
          req = http.request({ socketPath, path: "/execute", method: "POST", headers });
        } else {
          const parsed = new URL(this.targetUrl);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            finish(() =>
              reject(
                new SandboxError(
                  "SANDBOX_CONFIG_INVALID",
                  `不支持的沙箱协议: ${parsed.protocol}`,
                ),
              ),
            );
            return;
          }
          const basePath = parsed.pathname.endsWith("/")
            ? parsed.pathname.slice(0, -1)
            : parsed.pathname;
          const reqPath = `${basePath}/execute${parsed.search}`;
          const transport = parsed.protocol === "https:" ? https : http;
          req = transport.request(
            {
              protocol: parsed.protocol,
              hostname: parsed.hostname,
              port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
              path: reqPath,
              method: "POST",
              headers,
            },
          );
        }
      } catch (err) {
        finish(() =>
          reject(
            new SandboxError(
              "SANDBOX_CONFIG_INVALID",
              `沙箱地址配置无效: ${err instanceof Error ? err.message : String(err)}`,
            ),
          ),
        );
        return;
      }

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      req.setTimeout(timeoutMs, () => {
        req.destroy(new SandboxError("SANDBOX_TIMEOUT", "沙箱服务响应超时"));
      });

      req.on("error", (err) => {
        if (err instanceof SandboxError) {
          finish(() => reject(err));
          return;
        }
        finish(() =>
          reject(
            new SandboxError(
              "SANDBOX_UNREACHABLE",
              `无法连接脚本沙箱服务：${err.message}`,
            ),
          ),
        );
      });

      req.on("response", (res) => {
        const chunks: Buffer[] = [];
        let total = 0;

        res.on("data", (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > MAX_RESPONSE_BYTES) {
            req.destroy();
            finish(() => reject(new SandboxError("SANDBOX_OUTPUT_TOO_LARGE", "沙箱返回数据超过体积上限")));
            return;
          }
          chunks.push(buf);
        });

        res.on("error", (err) => {
          finish(() =>
            reject(new SandboxError("SANDBOX_ERROR", `读取沙箱响应失败：${err.message}`)),
          );
        });

        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            finish(() =>
              reject(
                new SandboxError(
                  "SANDBOX_ERROR",
                  `沙箱返回无效响应（HTTP ${res.statusCode ?? 0}）`,
                ),
              ),
            );
            return;
          }

          if ((res.statusCode ?? 500) >= 400) {
            const errObj = parsed.error as { code?: string; message?: string } | string | undefined;
            const code =
              typeof errObj === "object" && typeof errObj?.code === "string"
                ? errObj.code
                : "SANDBOX_ERROR";
            const message =
              typeof errObj === "string"
                ? errObj
                : typeof errObj?.message === "string"
                  ? errObj.message
                  : `沙箱执行被拒绝（HTTP ${res.statusCode}）`;
            finish(() => reject(new SandboxError(code, message)));
            return;
          }

          const status = parsed.status;
          if (status !== "ok" && status !== "error" && status !== "timeout") {
            finish(() => reject(new SandboxError("SANDBOX_ERROR", "沙箱响应缺少 status 字段")));
            return;
          }

          finish(() =>
            resolve({
              status,
              exitCode: typeof parsed.exitCode === "number" ? parsed.exitCode : null,
              durationMs: typeof parsed.durationMs === "number" ? parsed.durationMs : 0,
              stdout: typeof parsed.stdout === "string" ? parsed.stdout : "",
              stderr: typeof parsed.stderr === "string" ? parsed.stderr : "",
              ...(parsed.summary !== undefined ? { summary: parsed.summary } : {}),
              ...(parsed.columns !== undefined ? { columns: parsed.columns } : {}),
              ...(parsed.resultJsonl !== undefined
                ? { resultJsonl: parsed.resultJsonl as string | null }
                : {}),
              ...(typeof parsed.truncated === "boolean" ? { truncated: parsed.truncated } : {}),
              ...(Array.isArray(parsed.images)
                ? { images: parsed.images as SandboxOutputImage[] }
                : {}),
              ...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
            }),
          );
        });
      });

      req.write(body);
      req.end();
    });
  }
}

export function createSkillSandboxRunner(config: AppConfig): ScriptSandboxRunner | undefined {
  if ((!config.skillScriptsEnabled && !config.codeAnalysisEnabled) || !config.skillSandboxUrl) {
    return undefined;
  }
  return new HttpSkillSandboxRunner({
    url: config.skillSandboxUrl,
    ...(config.skillSandboxToken ? { token: config.skillSandboxToken } : {}),
  });
}
