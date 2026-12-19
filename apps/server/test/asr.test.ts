import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { createSessionSigner } from "../src/auth/jwt.js";
import { hashPassword } from "../src/auth/password.js";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { insertUser } from "../src/db/repositories/users.js";
import { settings } from "../src/db/schema.js";
import { ASR_MAX_AUDIO_BYTES } from "../src/services/asr.js";
import { testConfig } from "./helpers/config.js";

let root: string;
let db: Db;
let adminCookie: string;
let aliceCookie: string;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-asr-"));
  db = createDb(":memory:").db;
  migrateDb(db);
  const adminId = randomUUID();
  const aliceId = randomUUID();
  insertUser(db, {
    id: adminId,
    username: "root",
    passwordHash: await hashPassword("admin-pass-123"),
    role: "admin",
    createdAt: Date.now(),
  });
  insertUser(db, {
    id: aliceId,
    username: "alice",
    passwordHash: await hashPassword("alice-pass-123"),
    role: "user",
    createdAt: Date.now(),
  });
  const signer = createSessionSigner(testConfig.appSecret);
  adminCookie = await signer.sign({ sub: adminId, username: "root", role: "admin" });
  aliceCookie = await signer.sign({ sub: aliceId, username: "alice", role: "user" });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function config(overrides: Partial<typeof testConfig> = {}) {
  return {
    ...testConfig,
    dataDir: root,
    agentAuthPath: path.join(root, "agent", "auth.json"),
    ...overrides,
  };
}

function buildMultipartAudio(input: {
  fileName: string;
  mimeType: string;
  data: Buffer;
  extraFile?: { fileName: string; mimeType: string; data: Buffer };
}): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----datachat-asr-${randomUUID()}`;
  const chunks: Buffer[] = [];
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${input.fileName}"\r\nContent-Type: ${input.mimeType}\r\n\r\n`,
    ),
  );
  chunks.push(input.data);
  chunks.push(Buffer.from("\r\n"));
  if (input.extraFile) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${input.extraFile.fileName}"\r\nContent-Type: ${input.extraFile.mimeType}\r\n\r\n`,
      ),
    );
    chunks.push(input.extraFile.data);
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

async function withApp<T>(
  fn: (app: Awaited<ReturnType<typeof buildApp>>) => Promise<T>,
  options: { appConfig?: ReturnType<typeof config>; asrFetch?: typeof fetch } = {},
): Promise<T> {
  const app = await buildApp({
    config: options.appConfig ?? config(),
    db,
    enableRateLimit: false,
    asrFetch: options.asrFetch,
  });
  try {
    return await fn(app);
  } finally {
    await app.close();
  }
}

describe("asr routes", () => {
  it("enforces authentication on public config and admin.settings on admin routes", async () => {
    await withApp(async (app) => {
      expect((await app.inject({ method: "GET", url: "/api/asr/config" })).statusCode).toBe(401);
      expect((await app.inject({ method: "GET", url: "/api/admin/asr" })).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/admin/asr",
            cookies: { dc_session: aliceCookie },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/api/admin/asr",
            cookies: { dc_session: aliceCookie },
            payload: { enabled: true, baseUrl: "http://localhost:8000/v1" },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/admin/asr/test",
            cookies: { dc_session: aliceCookie },
            payload: { baseUrl: "http://localhost:8000/v1" },
          })
        ).statusCode,
      ).toBe(403);

      const userConfig = await app.inject({
        method: "GET",
        url: "/api/asr/config",
        cookies: { dc_session: aliceCookie },
      });
      expect(userConfig.statusCode).toBe(200);
      expect(userConfig.json()).toEqual({
        enabled: false,
        model: null,
        hotkey: "",
        mode: "batch",
        streaming: false,
        maxDurationSeconds: 120,
        maxSizeBytes: ASR_MAX_AUDIO_BYTES,
      });
    });
  });

  it("returns 503 when transcribing before ASR is configured", async () => {
    await withApp(async (app) => {
      const form = buildMultipartAudio({
        fileName: "recording.wav",
        mimeType: "audio/wav",
        data: Buffer.from("RIFFfake"),
      });
      const res = await app.inject({
        method: "POST",
        url: "/api/asr/transcribe",
        cookies: { dc_session: aliceCookie },
        headers: form.headers,
        payload: form.payload,
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe("ASR_NOT_CONFIGURED");
    });
  });

  it("encrypts db api keys, hides secrets from all responses, and supports keyless vLLM", async () => {
    const asrFetch = vi.fn<typeof fetch>(async (url, init) => {
      const urlStr = String(url);
      if (urlStr.endsWith("/audio/transcriptions")) {
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBeNull();
        const body = init?.body as FormData;
        expect(body.get("model")).toBe("qwen3-asr-1.7b");
        expect(body.get("response_format")).toBe("json");
        expect(body.get("language")).toBe("zh");
        expect(body.get("prompt")).toBe("GMV, SKU");
        const uploaded = body.get("file") as File;
        expect(uploaded.name).toBe("recording.wav");
        return new Response(JSON.stringify({ text: "上月华东区销售额是多少", language: "zh" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected url: ${urlStr}`);
    });

    await withApp(
      async (app) => {
        const missingUrl = await app.inject({
          method: "PUT",
          url: "/api/admin/asr",
          cookies: { dc_session: adminCookie },
          payload: { enabled: true },
        });
        expect(missingUrl.statusCode).toBe(400);

        const saved = await app.inject({
          method: "PUT",
          url: "/api/admin/asr",
          cookies: { dc_session: adminCookie },
          payload: {
            enabled: true,
            baseUrl: "http://127.0.0.1:8000/v1/",
            model: "qwen3-asr-1.7b",
            language: "zh",
            prompt: "GMV, SKU",
          },
        });
        expect(saved.statusCode).toBe(200);
        expect(saved.json().asr).toMatchObject({
          enabled: true,
          configured: true,
          baseUrl: "http://127.0.0.1:8000/v1",
          hasApiKey: false,
          apiKeySource: "none",
          model: "qwen3-asr-1.7b",
          language: "zh",
          prompt: "GMV, SKU",
        });

        const publicCfg = await app.inject({
          method: "GET",
          url: "/api/asr/config",
          cookies: { dc_session: aliceCookie },
        });
        expect(publicCfg.json()).toEqual({
          enabled: true,
          model: "qwen3-asr-1.7b",
          hotkey: "alt+v",
          mode: "chunked",
          streaming: true,
          maxDurationSeconds: 120,
          maxSizeBytes: ASR_MAX_AUDIO_BYTES,
        });
        expect(publicCfg.body).not.toContain("127.0.0.1");

        const form = buildMultipartAudio({
          fileName: "mic.wav",
          mimeType: "audio/wav",
          data: Buffer.from("RIFF1234WAVE"),
        });
        const transcribed = await app.inject({
          method: "POST",
          url: "/api/asr/transcribe",
          cookies: { dc_session: aliceCookie },
          headers: form.headers,
          payload: form.payload,
        });
        expect(transcribed.statusCode).toBe(200);
        expect(transcribed.json()).toEqual({ text: "上月华东区销售额是多少", language: "zh" });

        // Save an API key and verify encryption at rest + masking in response.
        const withKey = await app.inject({
          method: "PUT",
          url: "/api/admin/asr",
          cookies: { dc_session: adminCookie },
          payload: { apiKey: "sk-super-secret-asr-9876" },
        });
        expect(withKey.statusCode).toBe(200);
        expect(withKey.body).not.toContain("sk-super-secret-asr-9876");
        expect(withKey.json().asr).toMatchObject({
          hasApiKey: true,
          apiKeySource: "db",
          maskedKey: "sk-••••9876",
        });
        const cipherRow = db
          .select()
          .from(settings)
          .all()
          .find((row) => row.key === "asrApiKeyCipher");
        expect(cipherRow?.valueJson).toContain("v1:");
        expect(cipherRow?.valueJson).not.toContain("sk-super-secret-asr-9876");
      },
      { asrFetch },
    );
  });

  it("redacts echoed secrets on upstream errors and supports plain-text responses", async () => {
    const secret = "sk-echo-secret-4321";
    const asrFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(`unauthorized for token ${secret}`, {
          status: 401,
          headers: { "content-type": "text/plain" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("你好世界", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
      );

    await withApp(
      async (app) => {
        const form = buildMultipartAudio({
          fileName: "voice.webm",
          mimeType: "audio/webm",
          data: Buffer.from("webmdata"),
        });
        const failed = await app.inject({
          method: "POST",
          url: "/api/asr/transcribe",
          cookies: { dc_session: aliceCookie },
          headers: form.headers,
          payload: form.payload,
        });
        expect(failed.statusCode).toBe(502);
        expect(failed.json().error.code).toBe("ASR_UPSTREAM_ERROR");
        expect(failed.body).not.toContain(secret);
        expect(failed.body).toContain("***");

        const plainOk = await app.inject({
          method: "POST",
          url: "/api/asr/transcribe",
          cookies: { dc_session: aliceCookie },
          headers: form.headers,
          payload: form.payload,
        });
        expect(plainOk.statusCode).toBe(200);
        expect(plainOk.json()).toEqual({ text: "你好世界" });
      },
      {
        appConfig: config({
          asrBaseUrl: "http://vllm-asr:8000/v1",
          asrApiKey: secret,
          asrModel: "qwen3-asr-1.7b",
        }),
        asrFetch,
      },
    );
  });

  it("validates audio format, rejects multiple files and oversized audio", async () => {
    await withApp(
      async (app) => {
        const badFormat = buildMultipartAudio({
          fileName: "note.txt",
          mimeType: "text/plain",
          data: Buffer.from("hello"),
        });
        const resBad = await app.inject({
          method: "POST",
          url: "/api/asr/transcribe",
          cookies: { dc_session: aliceCookie },
          headers: badFormat.headers,
          payload: badFormat.payload,
        });
        expect(resBad.statusCode).toBe(400);
        expect(resBad.json().error.code).toBe("ASR_UNSUPPORTED_FORMAT");

        const multi = buildMultipartAudio({
          fileName: "a.wav",
          mimeType: "audio/wav",
          data: Buffer.from("123"),
          extraFile: { fileName: "b.wav", mimeType: "audio/wav", data: Buffer.from("456") },
        });
        const resMulti = await app.inject({
          method: "POST",
          url: "/api/asr/transcribe",
          cookies: { dc_session: aliceCookie },
          headers: multi.headers,
          payload: multi.payload,
        });
        expect(resMulti.statusCode).toBe(400);

        const oversized = buildMultipartAudio({
          fileName: "big.wav",
          mimeType: "audio/wav",
          data: Buffer.alloc(ASR_MAX_AUDIO_BYTES + 1024, 1),
        });
        const resBig = await app.inject({
          method: "POST",
          url: "/api/asr/transcribe",
          cookies: { dc_session: aliceCookie },
          headers: oversized.headers,
          payload: oversized.payload,
        });
        expect(resBig.statusCode).toBe(413);
        expect(resBig.json().error.code).toBe("ASR_FILE_TOO_LARGE");
      },
      {
        appConfig: config({
          asrBaseUrl: "http://vllm-asr:8000/v1",
          asrModel: "qwen3-asr-1.7b",
        }),
        asrFetch: vi.fn<typeof fetch>(),
      },
    );
  });

  it("tests connectivity via /models, reports model mismatch, and resets to env defaults", async () => {
    const asrFetch = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("http://vllm-asr:8000/v1/models");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer sk-env-key");
      return new Response(JSON.stringify({ data: [{ id: "Qwen/Qwen3-ASR-1.7B" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    await withApp(
      async (app) => {
        const mismatch = await app.inject({
          method: "POST",
          url: "/api/admin/asr/test",
          cookies: { dc_session: adminCookie },
          payload: { model: "qwen3-asr-1.7b" },
        });
        expect(mismatch.statusCode).toBe(200);
        expect(mismatch.json()).toEqual({
          ok: true,
          models: ["Qwen/Qwen3-ASR-1.7B"],
          modelFound: false,
          endpoint: "http://vllm-asr:8000/v1/audio/transcriptions",
        });

        await app.inject({
          method: "PUT",
          url: "/api/admin/asr",
          cookies: { dc_session: adminCookie },
          payload: { enabled: false, model: "custom-asr" },
        });
        const reset = await app.inject({
          method: "POST",
          url: "/api/admin/asr/reset",
          cookies: { dc_session: adminCookie },
        });
        expect(reset.statusCode).toBe(200);
        expect(reset.json().asr).toMatchObject({
          enabled: true,
          baseUrl: "http://vllm-asr:8000/v1",
          model: "qwen3-asr-1.7b",
          apiKeySource: "env",
        });
      },
      {
        appConfig: config({
          asrBaseUrl: "http://vllm-asr:8000/v1",
          asrApiKey: "sk-env-key",
          asrModel: "qwen3-asr-1.7b",
        }),
        asrFetch,
      },
    );
  });

  it("maps upstream timeout to 504 ASR_TIMEOUT", async () => {
    const asrFetch = vi.fn<typeof fetch>(async () => {
      const error = new Error("aborted");
      error.name = "TimeoutError";
      throw error;
    });
    await withApp(
      async (app) => {
        const form = buildMultipartAudio({
          fileName: "mic.wav",
          mimeType: "audio/wav",
          data: Buffer.from("RIFF"),
        });
        const res = await app.inject({
          method: "POST",
          url: "/api/asr/transcribe",
          cookies: { dc_session: aliceCookie },
          headers: form.headers,
          payload: form.payload,
        });
        expect(res.statusCode).toBe(504);
        expect(res.json().error.code).toBe("ASR_TIMEOUT");
      },
      {
        appConfig: config({ asrBaseUrl: "http://vllm-asr:8000/v1" }),
        asrFetch,
      },
    );
  });

  it("validates, persists, disables, and resets the configured push-to-talk hotkey", async () => {
    await withApp(
      async (app) => {
        const bad = await app.inject({
          method: "PUT",
          url: "/api/admin/asr",
          cookies: { dc_session: adminCookie },
          payload: { hotkey: "ctrl+v" },
        });
        expect(bad.statusCode).toBe(400);
        expect(bad.json().error.code).toBe("VALIDATION");

        const custom = await app.inject({
          method: "PUT",
          url: "/api/admin/asr",
          cookies: { dc_session: adminCookie },
          payload: { hotkey: "Ctrl+Shift+Space" },
        });
        expect(custom.statusCode).toBe(200);
        expect(custom.json().asr.hotkey).toBe("ctrl+shift+space");
        expect(
          (
            await app.inject({
              method: "GET",
              url: "/api/asr/config",
              cookies: { dc_session: aliceCookie },
            })
          ).json().hotkey,
        ).toBe("ctrl+shift+space");

        const disabled = await app.inject({
          method: "PUT",
          url: "/api/admin/asr",
          cookies: { dc_session: adminCookie },
          payload: { hotkey: "" },
        });
        expect(disabled.statusCode).toBe(200);
        expect(disabled.json().asr.hotkey).toBe("");
        expect(
          (
            await app.inject({
              method: "GET",
              url: "/api/asr/config",
              cookies: { dc_session: aliceCookie },
            })
          ).json().hotkey,
        ).toBe("");

        const reset = await app.inject({
          method: "POST",
          url: "/api/admin/asr/reset",
          cookies: { dc_session: adminCookie },
        });
        expect(reset.json().asr.hotkey).toBe("alt+v");
        expect(reset.json().asr.streaming).toBe(true);

        const streamOff = await app.inject({
          method: "PUT",
          url: "/api/admin/asr",
          cookies: { dc_session: adminCookie },
          payload: { streaming: false },
        });
        expect(streamOff.statusCode).toBe(200);
        expect(streamOff.json().asr.streaming).toBe(false);
        expect(
          (
            await app.inject({
              method: "GET",
              url: "/api/asr/config",
              cookies: { dc_session: aliceCookie },
            })
          ).json().streaming,
        ).toBe(false);
      },
      { appConfig: config({ asrBaseUrl: "http://vllm-asr:8000/v1" }) },
    );
  });
});
