import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Db } from "../src/db/client.js";
import { migrateDb } from "../src/db/migrate.js";
import { insertLlmProvider } from "../src/db/repositories/llm-providers.js";
import { syncModelCatalog } from "../src/services/llm-catalog.js";
import {
  getBuiltinThinkingCatalog,
  inferVisionCapabilityFromId,
  readUpstreamVisionCapability,
  resolveModelVisionCapability,
} from "../src/services/model-capabilities.js";
import { testConfig } from "./helpers/config.js";

let root: string;
let db: Db;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-caps-"));
  db = createDb(":memory:").db;
  migrateDb(db);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("model vision capabilities", () => {
  it("reads vision capability from upstream /models metadata shapes", () => {
    expect(readUpstreamVisionCapability({ vision: true })).toBe(true);
    expect(readUpstreamVisionCapability({ supports_vision: false })).toBe(false);
    expect(readUpstreamVisionCapability({ capabilities: { vision: true } })).toBe(true);
    expect(readUpstreamVisionCapability({ architecture: { input_modalities: ["text", "image"] } })).toBe(
      true,
    );
    expect(readUpstreamVisionCapability({ architecture: { input_modalities: ["text"] } })).toBe(
      false,
    );
    expect(readUpstreamVisionCapability({ architecture: { modality: "text+image->text" } })).toBe(
      true,
    );
    expect(readUpstreamVisionCapability({ architecture: { modality: "text->text" } })).toBe(false);
    expect(readUpstreamVisionCapability({ id: "plain-entry" })).toBeUndefined();
  });

  it("resolves vision from builtin catalog, heuristics, and admin override", async () => {
    const catalog = await getBuiltinThinkingCatalog();
    expect(inferVisionCapabilityFromId("gpt-4o", catalog)).toBe(true);
    expect(inferVisionCapabilityFromId("claude-opus-4-7", catalog)).toBe(true);
    expect(inferVisionCapabilityFromId("gemini-2.5-pro", catalog)).toBe(true);
    expect(inferVisionCapabilityFromId("Qwen/Qwen2.5-VL-72B-Instruct", catalog)).toBe(true);
    expect(inferVisionCapabilityFromId("deepseek-ai/DeepSeek-V3.2", catalog)).toBe(false);
    expect(inferVisionCapabilityFromId("unknown-private-model", catalog)).toBe(false);

    expect(resolveModelVisionCapability({ id: "gpt-4o", vision: false }, catalog)).toBe(false);
    expect(resolveModelVisionCapability({ id: "unknown-private-model", vision: true }, catalog)).toBe(
      true,
    );
  });

  it("writes input: ['text', 'image'] in models.json for vision models and ['text'] otherwise", async () => {
    const catalog = await getBuiltinThinkingCatalog();
    insertLlmProvider(db, {
      id: "prov-1",
      name: "Gateway",
      protocol: "openai-completions",
      baseUrl: "https://llm.example.com/v1",
      apiKeyCipher: "placeholder",
      models: [
        { id: "gpt-4o", name: "GPT-4o", contextWindow: 128_000, maxTokens: 4_096 },
        { id: "deepseek-ai/DeepSeek-V3.2", name: "DeepSeek V3.2", contextWindow: 128_000, maxTokens: 8_192 },
        { id: "private-vl-custom", name: "Private VL", contextWindow: 64_000, maxTokens: 4_096, vision: true },
      ],
      enabled: true,
      now: Date.now(),
    });
    // Use real encryptSecret so syncModelCatalog decrypts key and emits models.json.
    const { encryptSecret, deriveSecretKey } = await import("../src/agent/datasource/crypto.js");
    const { updateLlmProvider } = await import("../src/db/repositories/llm-providers.js");
    updateLlmProvider(db, "prov-1", {
      apiKeyCipher: encryptSecret("sk-test", deriveSecretKey(testConfig.appSecret)),
      now: Date.now(),
    });

    const synced = syncModelCatalog(db, { ...testConfig, dataDir: root }, catalog);
    const json = JSON.parse(fs.readFileSync(synced.path, "utf8")) as {
      providers: Record<string, { models: Array<{ id: string; input: string[] }> }>;
    };
    const byId = new Map(json.providers["prov-1"]!.models.map((m) => [m.id, m.input]));
    expect(byId.get("gpt-4o")).toEqual(["text", "image"]);
    expect(byId.get("deepseek-ai/DeepSeek-V3.2")).toEqual(["text"]);
    expect(byId.get("private-vl-custom")).toEqual(["text", "image"]);
  });
});
