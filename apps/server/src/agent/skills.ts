import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { Db } from "../db/client.js";
import { skillFiles, skills } from "../db/schema.js";
import {
  isExecutablePythonScriptPath,
  isIgnoredOsEntry,
  isScriptRelPath,
  isTextBuffer,
  normalizeSkillRelPath,
  sha256Hex,
} from "./skill-archive.js";

export interface MaterializeSkillsInput {
  conversationId: string;
  datasourceId: string | null;
  dataDir: string;
  /** True only when the session has `skill.script.run` and the sandbox sidecar is enabled. */
  allowScriptExecution?: boolean;
}

export interface ApplicableSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  scope: "global" | "datasource";
  filePaths: string[];
  approvedScripts: string[];
}

/** Skills visible to a conversation: global first, then datasource-scoped by name override. */
export function listApplicableSkills(db: Db, datasourceId: string | null): ApplicableSkill[] {
  const scopeFilter = datasourceId
    ? or(isNull(skills.datasourceId), eq(skills.datasourceId, datasourceId))
    : isNull(skills.datasourceId);
  const rows = db
    .select()
    .from(skills)
    .where(and(eq(skills.enabled, 1), scopeFilter))
    .all();

  const byName = new Map<string, ApplicableSkill>();
  for (const row of rows) {
    if (row.scope !== "global") continue;
    byName.set(row.name, {
      id: row.id,
      name: row.name,
      description: row.description,
      content: row.content,
      scope: "global",
      filePaths: [],
      approvedScripts: [],
    });
  }
  for (const row of rows) {
    if (row.scope !== "datasource") continue;
    byName.set(row.name, {
      id: row.id,
      name: row.name,
      description: row.description,
      content: row.content,
      scope: "datasource",
      filePaths: [],
      approvedScripts: [],
    });
  }

  const applicable = [...byName.values()];
  if (applicable.length === 0) return applicable;

  const byId = new Map<string, ApplicableSkill>();
  for (const skill of applicable) {
    byId.set(skill.id, skill);
  }
  const fileRows = db
    .select({
      skillId: skillFiles.skillId,
      relPath: skillFiles.relPath,
      isText: skillFiles.isText,
      sha256: skillFiles.sha256,
      approvedSha256: skillFiles.approvedSha256,
    })
    .from(skillFiles)
    .where(inArray(skillFiles.skillId, [...byId.keys()]))
    .orderBy(asc(skillFiles.relPath))
    .all();

  for (const file of fileRows) {
    const target = byId.get(file.skillId);
    if (!target) continue;
    target.filePaths.push(file.relPath);
    if (
      file.isText === 1 &&
      isExecutablePythonScriptPath(file.relPath) &&
      file.approvedSha256 !== null &&
      file.approvedSha256 === file.sha256
    ) {
      target.approvedScripts.push(file.relPath);
    }
  }

  return applicable;
}

export function findApplicableSkill(
  db: Db,
  datasourceId: string | null,
  name: string,
): ApplicableSkill | undefined {
  return listApplicableSkills(db, datasourceId).find((skill) => skill.name === name);
}

function formatAuxiliaryFileLine(
  dirName: string,
  relPath: string,
  executableApproved: boolean,
): string {
  const fullRef = `${dirName}/${relPath}`;
  if (executableApproved) {
    return `- \`${fullRef}\`（已审核 Python 脚本，可通过 \`run_skill_script\` 工具在沙箱中执行）`;
  }
  return isScriptRelPath(relPath)
    ? `- \`${fullRef}\`（脚本文件，当前仅支持只读查阅，不可执行）`
    : `- \`${fullRef}\``;
}

/** Explicit invocation: put the skill body in the prompt so weaker models cannot skip it. */
export function composeSkillInstruction(
  skill: Pick<ApplicableSkill, "name" | "description" | "content" | "scope"> & {
    filePaths?: string[];
    approvedScripts?: string[];
  },
  question: string,
  options: { allowScriptExecution?: boolean } = {},
): string {
  const body = parseFrontmatter(skill.content).body.trim().slice(0, 60_000);
  const lines = [
    `请使用技能「${skill.name}」完成本次回答，并严格遵循下面给出的技能说明。`,
    "",
    "<skill>",
    body,
    "</skill>",
  ];

  const filePaths = skill.filePaths ?? [];
  const approvedSet = new Set(
    options.allowScriptExecution ? (skill.approvedScripts ?? []) : [],
  );
  if (filePaths.length > 0) {
    const dirName = skillDirectoryName(skill.name);
    const hasApprovedScripts = filePaths.some((p) => approvedSet.has(p));
    lines.push(
      "",
      hasApprovedScripts
        ? "该技能包含以下附带文件，需要参考细节时请按需调用 `read` 工具读取；标注为「已审核 Python 脚本」的脚本可通过 `run_skill_script` 工具对当前会话的查询结果做受控后处理："
        : "该技能包含以下附带文件，需要参考细节时请按需调用 `read` 工具读取（其中 `scripts/` 下脚本当前仅作只读参考，不可执行）：",
      ...filePaths.map((relPath) =>
        formatAuxiliaryFileLine(dirName, relPath, approvedSet.has(relPath)),
      ),
    );
  }

  lines.push("", "用户问题：", question);
  return lines.join("\n");
}

/** Safe single-segment directory name derived from a skill name. */
export function skillDirectoryName(name: string): string {
  const safe = name
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+/, "")
    .replace(/[.-]+$/, "");
  if (!safe) {
    throw new Error(`无效的技能名: ${name}`);
  }
  return safe;
}

function composeSkillFile(skill: ApplicableSkill, allowScriptExecution: boolean): string {
  const body = parseFrontmatter(skill.content).body.trim();
  const base = `---\nname: ${JSON.stringify(skill.name)}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${body}\n`;
  if (skill.filePaths.length === 0) return base;

  const dirName = skillDirectoryName(skill.name);
  const approvedSet = new Set(allowScriptExecution ? skill.approvedScripts : []);
  const indexSection = [
    "## 附带文件（按需使用 read 工具读取）",
    "",
    ...skill.filePaths.map((relPath) =>
      formatAuxiliaryFileLine(dirName, relPath, approvedSet.has(relPath)),
    ),
  ].join("\n");
  return `${base}\n${indexSection}\n`;
}

/**
 * Clear the per-conversation skills directory and write every applicable skill as
 * `<name>/SKILL.md` along with its auxiliary files. Returns the directory the
 * sandboxed `read` tool is rooted at.
 */
export async function materializeSkills(db: Db, input: MaterializeSkillsInput): Promise<string> {
  const skillsDir = path.join(input.dataDir, "skills", input.conversationId);
  await fsp.rm(skillsDir, { recursive: true, force: true });
  await fsp.mkdir(skillsDir, { recursive: true });

  const applicable = listApplicableSkills(db, input.datasourceId);
  if (applicable.length === 0) return skillsDir;

  const fileRows = db
    .select({
      skillId: skillFiles.skillId,
      relPath: skillFiles.relPath,
      content: skillFiles.content,
    })
    .from(skillFiles)
    .where(
      inArray(
        skillFiles.skillId,
        applicable.map((skill) => skill.id),
      ),
    )
    .orderBy(asc(skillFiles.relPath))
    .all();

  const filesBySkillId = new Map<string, Array<{ relPath: string; content: Buffer }>>();
  for (const row of fileRows) {
    const buf = Buffer.isBuffer(row.content) ? row.content : Buffer.from(row.content);
    const list = filesBySkillId.get(row.skillId) ?? [];
    list.push({ relPath: row.relPath, content: buf });
    filesBySkillId.set(row.skillId, list);
  }

  for (const skill of applicable) {
    const dir = path.join(skillsDir, skillDirectoryName(skill.name));
    const resolvedDir = path.resolve(dir);
    await fsp.mkdir(resolvedDir, { recursive: true });
    await fsp.writeFile(
      path.join(resolvedDir, "SKILL.md"),
      composeSkillFile(skill, input.allowScriptExecution === true),
      "utf8",
    );

    for (const file of filesBySkillId.get(skill.id) ?? []) {
      const safeRelPath = normalizeSkillRelPath(file.relPath);
      const target = path.resolve(resolvedDir, safeRelPath);
      if (!target.startsWith(resolvedDir + path.sep)) {
        throw new Error(`技能附带文件路径越界: ${file.relPath}`);
      }
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, file.content, { mode: 0o644 });
    }
  }
  return skillsDir;
}

interface CollectedSeedFile {
  relPath: string;
  content: Buffer;
}

function collectSeedAuxFiles(skillRoot: string): CollectedSeedFile[] {
  const results: CollectedSeedFile[] = [];

  const visit = (currentDir: string, prefix: string) => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(currentDir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (isIgnoredOsEntry(rel)) continue;
      if (entry.isDirectory()) {
        visit(fullPath, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (rel.toLowerCase() === "skill.md") continue;
      const safeRelPath = normalizeSkillRelPath(rel);
      results.push({
        relPath: safeRelPath,
        content: fs.readFileSync(fullPath),
      });
    }
  };

  visit(skillRoot, "");
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

/**
 * Import `agent/skills/<dir>/SKILL.md` (and any auxiliary files) into the global
 * skills tables. Idempotent by name: existing names (including datasource-scoped
 * overrides) are left untouched.
 */
export interface SeedSkillsResult {
  imported: number;
  skipped: number;
}

export function seedSkills(db: Db, agentDir: string): SeedSkillsResult {
  const result: SeedSkillsResult = { imported: 0, skipped: 0 };
  const skillsRoot = path.join(agentDir, "skills");
  if (!fs.existsSync(skillsRoot)) return result;

  const existing = new Set(db.select({ name: skills.name }).from(skills).all().map((row) => row.name));
  const now = Date.now();

  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(skillsRoot, entry.name);
    const filePath = path.join(skillDir, "SKILL.md");
    if (!fs.existsSync(filePath)) continue;

    const raw = fs.readFileSync(filePath, "utf8");
    const { frontmatter, body } = parseFrontmatter<{ name?: unknown; description?: unknown }>(raw);
    const name = typeof frontmatter.name === "string" ? frontmatter.name.trim() : entry.name;
    const description =
      typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
    if (existing.has(name)) {
      result.skipped += 1;
      continue;
    }

    const auxFiles = collectSeedAuxFiles(skillDir);
    const skillId = randomUUID();
    db.transaction((tx) => {
      tx.insert(skills)
        .values({
          id: skillId,
          scope: "global",
          datasourceId: null,
          name,
          description,
          content: body,
          enabled: 1,
          updatedBy: "system",
          createdAt: now,
          updatedAt: now,
        })
        .run();

      for (const file of auxFiles) {
        tx.insert(skillFiles)
          .values({
            id: randomUUID(),
            skillId,
            relPath: file.relPath,
            content: file.content,
            sizeBytes: file.content.length,
            isText: isTextBuffer(file.content) ? 1 : 0,
            sha256: sha256Hex(file.content),
            updatedAt: now,
          })
          .run();
      }
    });
    existing.add(name);
    result.imported += 1;
  }
  return result;
}
