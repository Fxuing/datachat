import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { AlertTriangle, Upload, X } from "lucide-react";
import {
  ApiError,
  datasourceTypeLabel,
  importSkillPackage,
  previewSkillImport,
  type DatasourceSummary,
  type SkillImportPreview,
  type SkillImportResult,
  type SkillScope,
} from "../../lib/api";
import { describeApiError } from "../../lib/errors";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from "../ui/sheet";
import { SkillFileTree } from "./SkillFileTree";

export interface SkillImportSheetProps {
  datasources: DatasourceSummary[];
  onImported: (result: SkillImportResult) => void;
  onClose: () => void;
}

const SKILL_MD_KEY = "__SKILL_MD__";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const labelClass = "block text-xs font-medium text-muted";

export function SkillImportSheet({ datasources, onImported, onClose }: SkillImportSheetProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<SkillImportPreview | null>(null);
  const [selectedPath, setSelectedPath] = useState<string>(SKILL_MD_KEY);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<SkillScope>("global");
  const [datasourceId, setDatasourceId] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [replace, setReplace] = useState(false);
  const [serverConflict, setServerConflict] = useState(false);

  const previewMutation = useMutation({
    mutationFn: (file: File) => previewSkillImport(file),
    onSuccess: (data) => {
      const next = data.preview;
      setPreview(next);
      setSelectedPath(SKILL_MD_KEY);
      setName(next.name);
      setDescription(next.description);
      setServerConflict(false);
      const hasGlobalConflict = next.existingConflicts.some((c) => c.scope === "global");
      setReplace(scope === "global" && hasGlobalConflict);
    },
    onError: () => {
      setPreview(null);
      setSelectedPath(SKILL_MD_KEY);
    },
  });

  const importMutation = useMutation({
    mutationFn: importSkillPackage,
    onSuccess: (result) => {
      onImported(result);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "SKILL_ALREADY_EXISTS") {
        setServerConflict(true);
      }
    },
  });

  const busy = previewMutation.isPending || importMutation.isPending;

  const handleFilePicked = (file: File | undefined) => {
    if (!file || busy) return;
    setSelectedFile(file);
    setPreview(null);
    setSelectedPath(SKILL_MD_KEY);
    setServerConflict(false);
    importMutation.reset();
    previewMutation.mutate(file);
  };

  const trimmedName = name.trim();
  const hasPreviewConflict = Boolean(
    preview &&
      trimmedName === preview.name &&
      preview.existingConflicts.some(
        (c) =>
          c.scope === scope &&
          (scope === "global" ? c.datasourceId === null : c.datasourceId === datasourceId),
      ),
  );
  const showConflictOption = hasPreviewConflict || serverConflict;

  const errorMessage = previewMutation.isError
    ? describeApiError(previewMutation.error, "技能包解析失败，请检查文件格式。")
    : importMutation.isError
      ? describeApiError(importMutation.error, "导入技能包失败，请稍后重试。")
      : null;

  const activeAuxFile =
    preview && selectedPath !== SKILL_MD_KEY
      ? preview.files.find((file) => file.path === selectedPath)
      : undefined;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedFile || !preview || busy) return;
    importMutation.mutate({
      file: selectedFile,
      name: trimmedName,
      description: description.trim(),
      scope,
      datasourceId: scope === "global" ? null : datasourceId,
      enabled,
      replace,
    });
  };

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <SheetContent hideClose className={preview ? "max-w-3xl" : "max-w-xl"}>
        <SheetHeader className="h-14 flex-row items-center justify-between gap-3 px-4 py-0">
          <SheetTitle className="text-sm">导入技能包</SheetTitle>
          <SheetClose asChild>
            <Button variant="ghost" size="icon" aria-label="关闭" disabled={busy}>
              <X className="h-4 w-4" />
            </Button>
          </SheetClose>
        </SheetHeader>

        <form className="flex min-h-0 flex-1 flex-col" onSubmit={handleSubmit}>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
            <div className="space-y-1.5">
              <label className={labelClass} htmlFor="skill-archive-input">
                技能包文件（.zip / .skill）
              </label>
              <input
                ref={fileInputRef}
                id="skill-archive-input"
                aria-label="选择技能包文件"
                type="file"
                accept=".zip,.skill"
                className="sr-only"
                onChange={(event) => handleFilePicked(event.target.files?.[0])}
              />
              <div
                role="button"
                tabIndex={0}
                onClick={() => !busy && fileInputRef.current?.click()}
                onKeyDown={(event) => {
                  if ((event.key === "Enter" || event.key === " ") && !busy) {
                    event.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  handleFilePicked(event.dataTransfer.files?.[0]);
                }}
                className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-linestrong bg-subtle/50 px-4 py-5 text-center transition-colors hover:border-brandtext hover:bg-subtle"
              >
                <Upload className="h-5 w-5 text-muted" />
                <p className="text-xs font-medium text-ink">
                  {selectedFile ? selectedFile.name : "点击选择或拖拽上传 .zip / .skill 技能包"}
                </p>
                <p className="text-[11px] text-muted">
                  根目录需包含 SKILL.md，支持 references/、scripts/ 等子目录，上限 5 MB
                </p>
              </div>
            </div>

            {previewMutation.isPending ? (
              <p className="rounded-md border border-line bg-subtle px-3 py-2 text-xs text-muted">
                正在解析技能包…
              </p>
            ) : null}

            {errorMessage ? (
              <p
                role="alert"
                className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-xs text-danger"
              >
                {errorMessage}
              </p>
            ) : null}

            {preview ? (
              <>
                {preview.warnings.length > 0 ? (
                  <div className="space-y-1 rounded-md border border-warning/30 bg-warningsoft px-3 py-2 text-xs text-inksoft">
                    {preview.warnings.map((warning, idx) => (
                      <div key={idx} className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                        <span>{warning}</span>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  <label className={labelClass} htmlFor="import-skill-name">
                    名称
                  </label>
                  <Input
                    id="import-skill-name"
                    value={name}
                    placeholder="sales-rules"
                    autoComplete="off"
                    onChange={(event) => {
                      setName(event.target.value);
                      setServerConflict(false);
                    }}
                  />
                  {!preview.nameValid && name === preview.name ? (
                    <p className="text-[11px] text-danger">
                      自动提取的名称不符合格式，请调整为 2-64 位小写字母、数字或短横线。
                    </p>
                  ) : (
                    <p className="text-[11px] text-muted">
                      2-64 位小写字母、数字或短横线，且以字母或数字开头。
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className={labelClass} htmlFor="import-skill-description">
                    描述
                  </label>
                  <Input
                    id="import-skill-description"
                    value={description}
                    placeholder="一句话说明技能用途（最多 500 字）"
                    onChange={(event) => setDescription(event.target.value)}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className={labelClass} htmlFor="import-skill-scope">
                      范围
                    </label>
                    <Select
                      value={scope}
                      onValueChange={(value) => {
                        const nextScope = value as SkillScope;
                        setScope(nextScope);
                        if (nextScope === "global") setDatasourceId(null);
                        setServerConflict(false);
                      }}
                    >
                      <SelectTrigger id="import-skill-scope">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="global">全局</SelectItem>
                        <SelectItem value="datasource">数据源</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <label className={labelClass} htmlFor="import-skill-datasource">
                      数据源
                    </label>
                    <Select
                      value={datasourceId ?? "__none__"}
                      disabled={scope !== "datasource"}
                      onValueChange={(value) => {
                        setDatasourceId(value === "__none__" ? null : value);
                        setServerConflict(false);
                      }}
                    >
                      <SelectTrigger id="import-skill-datasource">
                        <SelectValue
                          placeholder={scope === "datasource" ? "请选择数据源" : "全局技能"}
                        />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">
                          {scope === "datasource" ? "请选择数据源" : "全局技能"}
                        </SelectItem>
                        {datasources.map((datasource) => (
                          <SelectItem key={datasource.id} value={datasource.id}>
                            {datasource.name}（{datasourceTypeLabel(datasource)}）
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex w-fit items-center gap-2 text-sm text-inksoft">
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded border-linestrong"
                      checked={enabled}
                      onChange={(event) => setEnabled(event.target.checked)}
                    />
                    导入后立即启用
                  </label>

                  {showConflictOption ? (
                    <label className="flex w-fit items-center gap-2 text-sm text-ink">
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-linestrong"
                        checked={replace}
                        onChange={(event) => setReplace(event.target.checked)}
                      />
                      覆盖同范围同名技能
                    </label>
                  ) : null}
                </div>

                <div className="space-y-2 rounded-lg border border-line bg-subtle/40 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-ink">技能包清单（点击文件可预览内容）</span>
                    <span className="text-muted">
                      SKILL.md（{preview.skillMdLength} 字符）+ {preview.fileCount} 个附带文件（共{" "}
                      {formatBytes(preview.totalBytes)}）
                    </span>
                  </div>

                  <div className="grid gap-3 md:grid-cols-[15rem_minmax(0,1fr)]">
                    <SkillFileTree
                      mode="select"
                      files={preview.files}
                      showSize
                      unapprovedScriptLabel="脚本 · 只读"
                      skillMdSelected={selectedPath === SKILL_MD_KEY}
                      selectedPath={selectedPath}
                      onSelectSkillMd={() => setSelectedPath(SKILL_MD_KEY)}
                      onSelect={(path) => setSelectedPath(path)}
                      className="max-h-64 overflow-y-auto pr-1"
                    />

                    <div
                      aria-label="文件预览"
                      className="flex min-w-0 flex-col rounded-md border border-line bg-surface"
                    >
                      {selectedPath === SKILL_MD_KEY || !activeAuxFile ? (
                        <>
                          <div className="flex items-center justify-between border-b border-line px-3 py-1.5 text-xs">
                            <span className="font-mono font-medium text-ink">SKILL.md</span>
                            <span className="text-[11px] text-muted">
                              {preview.skillMdLength} 字符
                            </span>
                          </div>
                          <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-inksoft">
                            {preview.content}
                          </pre>
                        </>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-1.5 text-xs">
                            <span className="truncate font-mono font-medium text-ink">
                              {activeAuxFile.path}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {activeAuxFile.isScript ? (
                                <span className="rounded bg-warningsoft px-1.5 py-0.5 text-[10px] text-warning">
                                  脚本 · 只读
                                </span>
                              ) : null}
                              <span className="text-[11px] text-muted">
                                {formatBytes(activeAuxFile.sizeBytes)}
                              </span>
                            </div>
                          </div>
                          {!activeAuxFile.isText ? (
                            <div className="space-y-1 p-3 text-xs text-muted">
                              <p>该文件为二进制文件，不支持文本预览。</p>
                              <p className="font-mono text-[11px]">
                                SHA-256: {activeAuxFile.sha256}
                              </p>
                            </div>
                          ) : typeof activeAuxFile.previewContent === "string" ? (
                            <div className="min-w-0">
                              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-inksoft">
                                {activeAuxFile.previewContent}
                              </pre>
                              {activeAuxFile.previewTruncated ? (
                                <p className="border-t border-line px-3 py-1.5 text-[11px] text-muted">
                                  内容过长已截断，导入后可在编辑器中查看完整文件。
                                </p>
                              ) : null}
                            </div>
                          ) : (
                            <p className="p-3 text-xs text-muted">
                              该文件超出预检预览总上限，导入后可在编辑器中查看。
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line p-3">
            <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" size="sm" disabled={busy || !preview || !selectedFile}>
              {importMutation.isPending ? "导入中…" : replace ? "覆盖导入" : "确认导入"}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
