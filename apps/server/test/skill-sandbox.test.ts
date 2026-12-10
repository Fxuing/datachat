import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { afterEach, describe, expect, it } from "vitest";
import {
  HttpSkillSandboxRunner,
  SandboxError,
  createSkillSandboxRunner,
} from "../src/agent/skill-sandbox.js";
import { testConfig } from "./helpers/config.js";

const SANDBOX_SERVER_PY = fileURLToPath(new URL("../../sandbox/server.py", import.meta.url));

function detectPython(): string | null {
  for (const candidate of ["python3", "python"]) {
    const res = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (res.status === 0 && (res.stdout + res.stderr).includes("Python 3.")) {
      return candidate;
    }
  }
  return null;
}

const PYTHON_BIN = detectPython();

function detectOpenpyxl(pythonBin: string | null): boolean {
  if (!pythonBin) return false;
  const res = spawnSync(pythonBin, ["-c", "import openpyxl"], { encoding: "utf8" });
  return res.status === 0;
}

const HAS_OPENPYXL = detectOpenpyxl(PYTHON_BIN);

describe("createSkillSandboxRunner", () => {
  it("fails closed when both skillScriptsEnabled and codeAnalysisEnabled are false or url is missing", () => {
    expect(
      createSkillSandboxRunner({
        ...testConfig,
        skillScriptsEnabled: false,
        codeAnalysisEnabled: false,
      }),
    ).toBeUndefined();
    expect(
      createSkillSandboxRunner({
        ...testConfig,
        skillScriptsEnabled: true,
        skillSandboxUrl: undefined,
      }),
    ).toBeUndefined();
    expect(
      createSkillSandboxRunner({
        ...testConfig,
        skillScriptsEnabled: true,
        skillSandboxUrl: "http://127.0.0.1:8090",
      }),
    ).toBeInstanceOf(HttpSkillSandboxRunner);
    expect(
      createSkillSandboxRunner({
        ...testConfig,
        skillScriptsEnabled: false,
        codeAnalysisEnabled: true,
        skillSandboxUrl: "http://127.0.0.1:8090",
      }),
    ).toBeInstanceOf(HttpSkillSandboxRunner);
  });
});

describe("HttpSkillSandboxRunner", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          }),
      ),
    );
  });

  async function startMockSandbox(
    handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
  ): Promise<string> {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        handler(req, Buffer.concat(chunks).toString("utf8"), res);
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("unexpected address");
    return `http://127.0.0.1:${addr.port}`;
  }

  it("sends bearer token and parses structured execution response", async () => {
    let seenAuth: string | undefined;
    const url = await startMockSandbox((req, _body, res) => {
      seenAuth = req.headers.authorization;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          exitCode: 0,
          durationMs: 12,
          stdout: "done",
          stderr: "",
          summary: { mean: 42 },
          resultJsonl: '{"x":1}\n{"x":2}',
          truncated: false,
        }),
      );
    });

    const runner = new HttpSkillSandboxRunner({ url, token: "sandbox-secret" });
    const result = await runner.execute({
      scriptCode: "print('hi')",
      inputs: [],
      params: { k: 1 },
      timeoutMs: 5_000,
      maxOutputBytes: 1024 * 1024,
      maxOutputRows: 1000,
    });

    expect(seenAuth).toBe("Bearer sandbox-secret");
    expect(result).toMatchObject({
      status: "ok",
      exitCode: 0,
      summary: { mean: 42 },
      resultJsonl: '{"x":1}\n{"x":2}',
    });
  });

  it("aborts an in-flight request when AbortSignal fires", async () => {
    const url = await startMockSandbox((_req, _body, _res) => {
      // Intentionally hold open until aborted.
    });
    const runner = new HttpSkillSandboxRunner({ url });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 40);

    await expect(
      runner.execute(
        {
          scriptCode: "import time; time.sleep(10)",
          inputs: [],
          params: {},
          timeoutMs: 10_000,
          maxOutputBytes: 1024,
          maxOutputRows: 10,
        },
        ac.signal,
      ),
    ).rejects.toMatchObject({ code: "SANDBOX_ABORTED" });
  });

  it("rejects invalid protocol configuration", async () => {
    const runner = new HttpSkillSandboxRunner({ url: "ftp://127.0.0.1:21" });
    await expect(
      runner.execute({
        scriptCode: "print(1)",
        inputs: [],
        params: {},
        timeoutMs: 5_000,
        maxOutputBytes: 1024,
        maxOutputRows: 10,
      }),
    ).rejects.toBeInstanceOf(SandboxError);
  });
});

describe.skipIf(!PYTHON_BIN)("live Python sandbox sidecar (apps/sandbox/server.py)", () => {
  it("executes scripts with clean env, wipes jobs dir before/after, and kills timeouts", async () => {
    const jobsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "datachat-py-sandbox-"));
    fs.writeFileSync(path.join(jobsRoot, "leftover.txt"), "stale-tenant-data");

    const port = 18000 + Math.floor(Math.random() * 10000);
    const token = "py-test-token";
    const child = spawn(PYTHON_BIN!, ["-u", SANDBOX_SERVER_PY], {
      env: {
        ...process.env,
        SANDBOX_SOCKET_PATH: "",
        SANDBOX_HOST: "127.0.0.1",
        SANDBOX_PORT: String(port),
        SANDBOX_TOKEN: token,
        SANDBOX_JOBS_DIR: jobsRoot,
        SECRET_HOST_ENV_TEST: "do-not-leak-me",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      const baseUrl = `http://127.0.0.1:${port}`;
      // Wait for /health
      let ready = false;
      for (let i = 0; i < 40; i += 1) {
        try {
          const res = await fetch(`${baseUrl}/health`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (res.ok) {
            ready = true;
            break;
          }
        } catch {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      expect(ready).toBe(true);
      // Startup wiped leftover files.
      expect(fs.readdirSync(jobsRoot)).toEqual([]);

      const runner = new HttpSkillSandboxRunner({ url: baseUrl, token });

      // 1. Successful data post-processing + env isolation check
      const okResult = await runner.execute({
        scriptCode: `
import json, os, pathlib, threading

thread_seen = []
t = threading.Thread(target=lambda: thread_seen.append(True))
t.start()
t.join()

in_dir = pathlib.Path(os.environ["DC_INPUT_DIR"])
out_dir = pathlib.Path(os.environ["DC_OUTPUT_DIR"])
manifest = json.loads((in_dir / "manifest.json").read_text(encoding="utf-8"))
rows = [json.loads(line) for line in (in_dir / "sales.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
total = sum(r["amount"] for r in rows) * manifest["params"]["factor"]
leaked_secret = "SECRET_HOST_ENV_TEST" in os.environ or "SANDBOX_TOKEN" in os.environ
sales_truncated = manifest["inputs"]["sales"]["truncated"]

(out_dir / "summary.json").write_text(json.dumps({"total": total, "leakedSecret": leaked_secret, "salesTruncated": sales_truncated, "threadOk": thread_seen == [True]}), encoding="utf-8")
(out_dir / "columns.json").write_text(json.dumps([{"name": "region", "type": "string"}, {"name": "adjusted", "type": "number"}]), encoding="utf-8")
(out_dir / "result.jsonl").write_text("\\n".join(json.dumps({"region": r["region"], "adjusted": r["amount"] * 2}) for r in rows), encoding="utf-8")
`,
        inputs: [
          {
            alias: "sales",
            columns: [
              { name: "region", type: "string" },
              { name: "amount", type: "number" },
            ],
            rowCount: 2,
            truncated: true,
            jsonl: '{"region":"华东","amount":10}\n{"region":"华北","amount":15}',
          },
        ],
        params: { factor: 2 },
        timeoutMs: 10_000,
        maxOutputBytes: 1024 * 1024,
        maxOutputRows: 100,
      });

      expect(okResult.status).toBe("ok");
      expect(okResult.summary).toEqual({
        total: 50,
        leakedSecret: false,
        salesTruncated: true,
        threadOk: true,
      });
      const parsedOut = okResult
        .resultJsonl!.trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(parsedOut).toEqual([
        { region: "华东", adjusted: 20 },
        { region: "华北", adjusted: 30 },
      ]);
      expect(fs.readdirSync(jobsRoot)).toEqual([]);

      // 2. Collects valid PNG charts from DC_CHARTS_DIR and rejects non-PNG masquerading files
      const chartRes = await runner.execute({
        scriptCode: `
import json, os, pathlib, struct, zlib

charts_dir = pathlib.Path(os.environ["DC_CHARTS_DIR"])
charts_dir.mkdir(parents=True, exist_ok=True)
sig = b"\\x89PNG\\r\\n\\x1a\\n"
ihdr_data = struct.pack(">IIBBBBB", 2, 3, 8, 2, 0, 0, 0)
ihdr = struct.pack(">I", len(ihdr_data)) + b"IHDR" + ihdr_data + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr_data) & 0xffffffff)
iend = struct.pack(">I", 0) + b"IEND" + struct.pack(">I", zlib.crc32(b"IEND") & 0xffffffff)
(charts_dir / "fig1.png").write_bytes(sig + ihdr + iend)
(charts_dir / "manifest.json").write_text(json.dumps({"fig1.png": "分布图"}), encoding="utf-8")
`,
        inputs: [],
        params: {},
        timeoutMs: 10_000,
        maxOutputBytes: 1024 * 1024,
        maxOutputRows: 100,
        maxImages: 4,
        maxImageBytes: 1024 * 1024,
      });
      expect(chartRes.status).toBe("ok");
      expect(chartRes.images).toHaveLength(1);
      expect(chartRes.images![0]).toMatchObject({
        filename: "fig1.png",
        title: "分布图",
        mimeType: "image/png",
        width: 2,
        height: 3,
      });

      const badPngRes = await runner.execute({
        scriptCode: `
import os, pathlib
charts_dir = pathlib.Path(os.environ["DC_CHARTS_DIR"])
charts_dir.mkdir(parents=True, exist_ok=True)
(charts_dir / "evil.png").write_text("<svg>xss</svg>", encoding="utf-8")
`,
        inputs: [],
        params: {},
        timeoutMs: 10_000,
        maxOutputBytes: 1024 * 1024,
        maxOutputRows: 100,
        maxImages: 4,
        maxImageBytes: 1024 * 1024,
      });
      expect(badPngRes.status).toBe("error");
      expect(badPngRes.error).toContain("不是合法的 PNG");

      // 3. Rejects invalid rawFiles fileType with 400
      await expect(
        runner.execute({
          scriptCode: "print(1)",
          inputs: [],
          rawFiles: [
            {
              alias: "bad",
              originalFileName: "bad.exe",
              fileType: "exe" as "xlsx",
              sizeBytes: 3,
              dataBase64: Buffer.from("abc").toString("base64"),
            },
          ],
          params: {},
          timeoutMs: 5_000,
          maxOutputBytes: 1024,
          maxOutputRows: 10,
        }),
      ).rejects.toMatchObject({ code: "VALIDATION" });

      // 4. Mounts rawFiles (.xlsx) read-only into DC_INPUT_DIR and cleans a multi-header FineReport workbook via openpyxl
      if (HAS_OPENPYXL) {
        const healthRes = await fetch(`${baseUrl}/health`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const healthJson = (await healthRes.json()) as { packages: string[] };
        expect(healthJson.packages).toContain("openpyxl");

        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet("帆软明细");
        ws.addRow(["2026年经营报表"]);
        ws.mergeCells("A1:D1");
        ws.addRow(["大区", "Q1", null, "Q2"]);
        ws.addRow([null, "收入", "成本", "收入"]);
        ws.mergeCells("A2:A3");
        ws.mergeCells("B2:C2");
        ws.addRow(["华东", 100, 60, 120]);
        ws.addRow(["华北", 80, 50, 90]);
        ws.addRow(["小计", 180, 110, 210]);
        const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());

        const cleanRes = await runner.execute({
          scriptCode: `
import json, os, pathlib, openpyxl

in_dir = pathlib.Path(os.environ["DC_INPUT_DIR"])
out_dir = pathlib.Path(os.environ["DC_OUTPUT_DIR"])
manifest = json.loads((in_dir / "manifest.json").read_text(encoding="utf-8"))
assert "report" in manifest["files"]
wb = openpyxl.load_workbook(in_dir / "report.xlsx", data_only=True)
ws = wb["帆软明细"]
rows_out = []
for r in range(4, ws.max_row + 1):
    region = ws.cell(r, 1).value
    if not region or str(region).strip() in ("小计", "总计"):
        continue
    rows_out.append({
        "大区": region,
        "Q1_收入": ws.cell(r, 2).value,
        "Q1_成本": ws.cell(r, 3).value,
        "Q2_收入": ws.cell(r, 4).value,
    })
(out_dir / "columns.json").write_text(
    json.dumps([
        {"name": "大区", "type": "string"},
        {"name": "Q1_收入", "type": "number"},
        {"name": "Q1_成本", "type": "number"},
        {"name": "Q2_收入", "type": "number"},
    ], ensure_ascii=False),
    encoding="utf-8",
)
(out_dir / "result.jsonl").write_text(
    "\\n".join(json.dumps(item, ensure_ascii=False) for item in rows_out),
    encoding="utf-8",
)
(out_dir / "summary.json").write_text(json.dumps({"cleanedRows": len(rows_out)}), encoding="utf-8")
`,
          inputs: [],
          rawFiles: [
            {
              alias: "report",
              originalFileName: "帆软报表.xlsx",
              fileType: "xlsx",
              sizeBytes: xlsxBuf.length,
              dataBase64: xlsxBuf.toString("base64"),
            },
          ],
          params: {},
          timeoutMs: 10_000,
          maxOutputBytes: 1024 * 1024,
          maxOutputRows: 100,
        });
        expect(cleanRes.status).toBe("ok");
        expect(cleanRes.summary).toEqual({ cleanedRows: 2 });
        const cleaned = cleanRes
          .resultJsonl!.trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        expect(cleaned).toEqual([
          { 大区: "华东", Q1_收入: 100, Q1_成本: 60, Q2_收入: 120 },
          { 大区: "华北", Q1_收入: 80, Q1_成本: 50, Q2_收入: 90 },
        ]);
        expect(fs.readdirSync(jobsRoot)).toEqual([]);
      }

      // 5. Infinite loop killed on timeout and jobs dir cleaned
      const timeoutRes = await runner.execute({
        scriptCode: "while True:\n    pass\n",
        inputs: [],
        params: {},
        timeoutMs: 600,
        maxOutputBytes: 1024,
        maxOutputRows: 10,
      });
      expect(timeoutRes.status).toBe("timeout");
      expect(fs.readdirSync(jobsRoot)).toEqual([]);
    } finally {
      child.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 150));
      fs.rmSync(jobsRoot, { recursive: true, force: true });
    }
  }, 15_000);
});
