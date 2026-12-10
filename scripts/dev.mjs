import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;
const children = [];
let stopping = false;

const EXPECTED_SANDBOX_PACKAGES = [
  "numpy",
  "pandas",
  "scipy",
  "statsmodels",
  "sklearn",
  "matplotlib",
  "openpyxl",
  "xlrd",
];

function readDotEnv() {
  const entries = new Map();
  try {
    const text = readFileSync(path.join(root, ".env"), "utf8");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIndex = line.indexOf("=");
      if (eqIndex <= 0) continue;
      const key = line.slice(0, eqIndex).trim();
      let val = line.slice(eqIndex + 1).trim();
      if (
        (val.startsWith("\"") && val.endsWith("\"") && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      }
      entries.set(key, val);
    }
  } catch {
    // Missing .env is valid; fall back to process.env and defaults.
  }
  return entries;
}

const dotEnv = readDotEnv();

function envValue(name, fallback) {
  const fromProcess = process.env[name];
  if (typeof fromProcess === "string" && fromProcess.trim() !== "") {
    return fromProcess.trim();
  }
  const fromFile = dotEnv.get(name);
  if (typeof fromFile === "string" && fromFile.trim() !== "") {
    return fromFile.trim();
  }
  return fallback;
}

function isEnvEnabled(name) {
  const value = envValue(name, "").toLowerCase();
  return value === "true" || value === "1";
}

function parseLocalSandboxTarget(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:") return null;
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") return null;
  const host = parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname;
  const port = parsed.port ? Number(parsed.port) : 8090;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { host, port, displayUrl: `http://${host}:${port}` };
}

function resolvePythonCommand() {
  const explicit = envValue("SANDBOX_PYTHON", "");
  if (explicit) {
    return { command: explicit, prefixArgs: [] };
  }

  const venvPython =
    process.platform === "win32"
      ? path.join(root, "apps", "sandbox", ".venv", "Scripts", "python.exe")
      : path.join(root, "apps", "sandbox", ".venv", "bin", "python");
  if (existsSync(venvPython)) {
    return { command: venvPython, prefixArgs: [] };
  }

  const candidates =
    process.platform === "win32"
      ? [
          { command: "python", prefixArgs: [] },
          { command: "py", prefixArgs: ["-3"] },
        ]
      : [
          { command: "python3", prefixArgs: [] },
          { command: "python", prefixArgs: [] },
        ];

  for (const candidate of candidates) {
    const probe = spawnSync(candidate.command, [...candidate.prefixArgs, "--version"], {
      stdio: "ignore",
    });
    if (probe.status === 0) {
      return candidate;
    }
  }
  return null;
}

function startProcess(label, command, args, cwd, options = {}) {
  const { env, fatal = true } = options;
  const child = spawn(command, args, {
    cwd,
    stdio: ["ignore", "inherit", "inherit"],
    env: env ?? { ...process.env, FORCE_COLOR: "1" },
  });
  child.on("exit", (code) => {
    if (stopping) return;
    console.error(`[dev] ${label} exited (${code ?? "signal"})`);
    if (!fatal) return;
    stop();
    process.exitCode = code ?? 1;
  });
  children.push({ label, child });
  return child;
}

function stop() {
  if (stopping) return;
  stopping = true;
  for (const { child } of children) {
    if (!child.pid) continue;
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  }
}

function waitForHealth(port, timeoutMs) {
  const started = Date.now();
  return new Promise((resolve) => {
    const attempt = () => {
      const request = http.get(
        { host: "127.0.0.1", port, path: "/api/health", timeout: 800 },
        (response) => {
          response.resume();
          if (response.statusCode === 200) return resolve(true);
          retry();
        },
      );
      request.on("error", retry);
      request.on("timeout", () => {
        request.destroy();
        retry();
      });
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) return resolve(false);
      setTimeout(attempt, 400);
    };
    attempt();
  });
}

function probeSandboxHealth(host, port, token) {
  return new Promise((resolve) => {
    const request = http.get(
      {
        host,
        port,
        path: "/health",
        timeout: 800,
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          resolve(null);
          return;
        }
        let raw = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          raw += chunk;
        });
        response.on("end", () => {
          try {
            const parsed = JSON.parse(raw);
            resolve(parsed && parsed.ok ? parsed : null);
          } catch {
            resolve(null);
          }
        });
      },
    );
    request.on("error", () => resolve(null));
    request.on("timeout", () => {
      request.destroy();
      resolve(null);
    });
  });
}

async function checkSandboxHealth(host, port, token, timeoutMs, shouldAbort) {
  const started = Date.now();
  while (Date.now() - started <= timeoutMs) {
    if (shouldAbort?.()) return null;
    const health = await probeSandboxHealth(host, port, token);
    if (health) return health;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return null;
}

function logSandboxPackages(health) {
  const installed = Array.isArray(health.packages) ? health.packages : [];
  const pythonVer = typeof health.python === "string" ? health.python : "unknown";
  console.log(
    `[dev] sandbox ready (Python ${pythonVer}, packages: ${installed.length > 0 ? installed.join(", ") : "none"})`,
  );
  const missing = EXPECTED_SANDBOX_PACKAGES.filter((pkg) => !installed.includes(pkg));
  if (missing.length > 0) {
    console.warn(
      `[dev] sandbox missing packages: ${missing.join(", ")} (run: pip install -r apps/sandbox/requirements.txt)`,
    );
  }
}

async function maybeStartSandbox() {
  const sandboxEnabled =
    isEnvEnabled("CODE_ANALYSIS_ENABLED") || isEnvEnabled("SKILL_SCRIPTS_ENABLED");
  if (!sandboxEnabled) return;

  const sandboxUrl = envValue("SKILL_SANDBOX_URL", "") || envValue("SANDBOX_URL", "");
  if (!sandboxUrl) {
    console.warn(
      "[dev] sandbox enabled, but SKILL_SANDBOX_URL / SANDBOX_URL is not set; skipping local sandbox",
    );
    return;
  }

  const target = parseLocalSandboxTarget(sandboxUrl);
  if (!target) {
    console.log(`[dev] sandbox configured at ${sandboxUrl} (external); not spawning local sandbox`);
    return;
  }

  const sandboxToken = envValue("SKILL_SANDBOX_TOKEN", "") || envValue("SANDBOX_TOKEN", "");
  const existing = await probeSandboxHealth(target.host, target.port, sandboxToken);
  if (existing) {
    console.log(`[dev] sandbox already running on ${target.displayUrl}; reusing existing instance`);
    logSandboxPackages(existing);
    return;
  }

  const python = resolvePythonCommand();
  if (!python) {
    console.warn(
      "[dev] sandbox enabled, but no Python interpreter found (checked SANDBOX_PYTHON, apps/sandbox/.venv, python/py); skipping local sandbox",
    );
    return;
  }

  const sandboxDir = path.join(root, "apps", "sandbox");
  let sandboxExited = false;
  const child = startProcess(
    "sandbox",
    python.command,
    [...python.prefixArgs, "server.py"],
    sandboxDir,
    {
      fatal: false,
      env: {
        ...process.env,
        SANDBOX_HOST: target.host,
        SANDBOX_PORT: String(target.port),
        SANDBOX_SOCKET_PATH: "",
        PYTHONUNBUFFERED: "1",
        MPLBACKEND: "Agg",
        ...(sandboxToken ? { SANDBOX_TOKEN: sandboxToken } : {}),
      },
    },
  );
  child.once("exit", () => {
    sandboxExited = true;
  });

  const health = await checkSandboxHealth(
    target.host,
    target.port,
    sandboxToken,
    8_000,
    () => sandboxExited || stopping,
  );
  if (health) {
    console.log(`[dev] sandbox listening on ${target.displayUrl}`);
    logSandboxPackages(health);
  } else {
    console.warn(`[dev] sandbox did not become healthy on ${target.displayUrl}; continuing anyway`);
  }
}

process.on("SIGINT", () => {
  stop();
  process.exit(0);
});
process.on("SIGTERM", () => {
  stop();
  process.exit(0);
});
process.on("SIGHUP", () => {
  stop();
  process.exit(0);
});
process.on("exit", stop);

console.log("[dev] building shared package…");
const build = spawnSync(node, ["node_modules/typescript/lib/tsc.js", "-p", "tsconfig.build.json"], {
  cwd: path.join(root, "packages/shared"),
  stdio: "inherit",
});
if (build.status !== 0) process.exit(build.status ?? 1);

await maybeStartSandbox();

startProcess(
  "shared",
  node,
  ["node_modules/typescript/lib/tsc.js", "-w", "-p", "tsconfig.build.json", "--preserveWatchOutput"],
  path.join(root, "packages/shared"),
);
startProcess(
  "server",
  node,
  ["node_modules/tsx/dist/cli.mjs", "watch", "--env-file-if-exists=../../.env", "src/index.ts"],
  path.join(root, "apps/server"),
);

const port = Number(envValue("PORT", "8080"));
const ready = await waitForHealth(port, 60_000);
if (ready) {
  console.log(`[dev] server ready on http://127.0.0.1:${port}`);
} else {
  console.error(`[dev] server did not become healthy on port ${port}; starting web anyway`);
}

startProcess("web", node, ["node_modules/vite/bin/vite.js"], path.join(root, "apps/web"));
