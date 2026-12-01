import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
} from "lucide-react";

export interface SkillFileTreeItem {
  path: string;
  sizeBytes: number;
  isText: boolean;
  isScript: boolean;
  approved?: boolean;
}

type SkillTreeNode =
  | {
      kind: "dir";
      name: string;
      path: string;
      fileCount: number;
      children: SkillTreeNode[];
    }
  | {
      kind: "file";
      name: string;
      file: SkillFileTreeItem;
    };

interface MutableDirNode {
  name: string;
  path: string;
  dirs: Map<string, MutableDirNode>;
  files: Array<{ name: string; file: SkillFileTreeItem }>;
}

function buildSkillFileTree(files: SkillFileTreeItem[]): SkillTreeNode[] {
  const root: MutableDirNode = {
    name: "",
    path: "",
    dirs: new Map(),
    files: [],
  };

  for (const file of files) {
    const segments = file.path.split("/").filter(Boolean);
    if (segments.length === 0) continue;
    let cursor = root;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]!;
      const nextPath = cursor.path ? `${cursor.path}/${seg}` : seg;
      let child = cursor.dirs.get(seg);
      if (!child) {
        child = { name: seg, path: nextPath, dirs: new Map(), files: [] };
        cursor.dirs.set(seg, child);
      }
      cursor = child;
    }
    cursor.files.push({ name: segments[segments.length - 1]!, file });
  }

  const finalize = (dir: MutableDirNode): { nodes: SkillTreeNode[]; totalFiles: number } => {
    const dirNodes: SkillTreeNode[] = [];
    let totalFiles = dir.files.length;

    const sortedDirs = [...dir.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const sub of sortedDirs) {
      const built = finalize(sub);
      totalFiles += built.totalFiles;
      dirNodes.push({
        kind: "dir",
        name: sub.name,
        path: sub.path,
        fileCount: built.totalFiles,
        children: built.nodes,
      });
    }

    const sortedFiles: SkillTreeNode[] = [...dir.files]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((entry) => ({
        kind: "file",
        name: entry.name,
        file: entry.file,
      }));

    return { nodes: [...dirNodes, ...sortedFiles], totalFiles };
  };

  return finalize(root).nodes;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface SkillFileTreeProps {
  files: SkillFileTreeItem[];
  mode: "preview" | "select";
  selectedPath?: string;
  skillMdSelected?: boolean;
  onSelectSkillMd?: () => void;
  onSelect?: (path: string) => void;
  showSize?: boolean;
  unapprovedScriptLabel?: string;
  className?: string;
}

export function SkillFileTree({
  files,
  mode,
  selectedPath,
  skillMdSelected = false,
  onSelectSkillMd,
  onSelect,
  showSize = mode === "preview",
  unapprovedScriptLabel,
  className = "",
}: SkillFileTreeProps) {
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const tree = useMemo(() => buildSkillFileTree(files), [files]);

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const renderBadge = (file: SkillFileTreeItem) => {
    if (file.isScript) {
      if (file.approved) {
        return (
          <span className="shrink-0 rounded bg-successsoft px-1.5 py-0.5 text-[10px] text-success">
            已审核
          </span>
        );
      }
      return (
        <span className="shrink-0 rounded bg-warningsoft px-1.5 py-0.5 text-[10px] text-warning">
          {unapprovedScriptLabel ?? (mode === "preview" ? "脚本 · 只读" : "脚本")}
        </span>
      );
    }
    if (!file.isText) {
      return (
        <span className="shrink-0 rounded bg-subtle px-1.5 py-0.5 text-[10px] text-muted">
          二进制
        </span>
      );
    }
    return null;
  };

  const renderNodes = (nodes: SkillTreeNode[], depth: number) =>
    nodes.map((node) => {
      const paddingLeft = `${depth * 14 + 8}px`;

      if (node.kind === "dir") {
        const collapsed = collapsedDirs.has(node.path);
        return (
          <div key={`dir:${node.path}`} className="space-y-0.5">
            <button
              type="button"
              aria-expanded={!collapsed}
              onClick={() => toggleDir(node.path)}
              style={{ paddingLeft }}
              className="flex w-full items-center justify-between gap-1.5 rounded px-2 py-1 text-left text-xs text-inksoft transition-colors hover:bg-surface"
            >
              <span className="flex min-w-0 items-center gap-1 font-mono font-medium">
                {collapsed ? (
                  <ChevronRight className="h-3 w-3 shrink-0 text-muted" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0 text-muted" />
                )}
                {collapsed ? (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-muted" />
                ) : (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-muted" />
                )}
                <span className="truncate">{node.name}</span>
              </span>
              <span className="shrink-0 text-[10px] text-muted">{node.fileCount}</span>
            </button>
            {!collapsed ? (
              <div className="space-y-0.5">{renderNodes(node.children, depth + 1)}</div>
            ) : null}
          </div>
        );
      }

      const { file } = node;
      const isSelected = mode === "select" && selectedPath === file.path;
      const icon = file.isScript ? (
        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-warning" />
      ) : (
        <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />
      );

      if (mode === "select") {
        return (
          <button
            key={file.path}
            type="button"
            aria-label={file.path}
            onClick={() => onSelect?.(file.path)}
            style={{ paddingLeft }}
            className={`flex w-full items-center justify-between gap-1.5 rounded px-2 py-1.5 text-left text-xs transition-colors ${
              isSelected
                ? "bg-brandsoft font-medium text-brandtext"
                : "text-inksoft hover:bg-surface"
            }`}
          >
            <span className="flex min-w-0 items-center gap-1.5 font-mono">
              {icon}
              <span className="truncate">{node.name}</span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {renderBadge(file)}
              {showSize ? (
                <span className="text-[11px] text-muted">{formatBytes(file.sizeBytes)}</span>
              ) : null}
            </div>
          </button>
        );
      }

      return (
        <div
          key={file.path}
          data-path={file.path}
          style={{ paddingLeft }}
          className="flex items-center justify-between gap-2 rounded bg-surface px-2 py-1.5 text-xs"
        >
          <span className="flex min-w-0 items-center gap-1.5 font-mono text-inksoft">
            {icon}
            <span className="truncate">{node.name}</span>
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {renderBadge(file)}
            {showSize ? (
              <span className="text-[11px] text-muted">{formatBytes(file.sizeBytes)}</span>
            ) : null}
          </div>
        </div>
      );
    });

  return (
    <div className={`space-y-0.5 ${className}`.trim()}>
      {mode === "select" ? (
        <button
          type="button"
          onClick={onSelectSkillMd}
          className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs transition-colors ${
            skillMdSelected
              ? "bg-brandsoft font-medium text-brandtext"
              : "text-inksoft hover:bg-surface"
          }`}
        >
          <span className="flex items-center gap-1.5 font-mono">
            <FileText className="h-3.5 w-3.5 shrink-0" />
            SKILL.md
          </span>
          <span className="text-[10px] text-muted">主文档</span>
        </button>
      ) : (
        <div className="flex items-center justify-between rounded bg-surface px-2 py-1.5 text-xs">
          <span className="flex items-center gap-1.5 font-mono text-ink">
            <FileText className="h-3.5 w-3.5 text-muted" />
            SKILL.md
          </span>
          <span className="text-[11px] text-muted">主文档</span>
        </div>
      )}

      {renderNodes(tree, 0)}
    </div>
  );
}
