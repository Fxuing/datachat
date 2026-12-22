import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  FilePlus2,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import {
  approveSkillScript,
  datasourceTypeLabel,
  deleteSkillFile,
  getSkillFile,
  revokeSkillScript,
  upsertSkillFile,
  type AdminSkillDetail,
  type DatasourceSummary,
  type SkillInput,
  type SkillScope,
} from "../../lib/api";
import { describeApiError } from "../../lib/errors";
import { queryKeys } from "../../lib/query";
import { formatClock } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from "../ui/sheet";
import { Textarea } from "../ui/textarea";
import { ConfirmDialog } from "./ConfirmDialog";
import { SkillFileTree } from "./SkillFileTree";

export interface SkillEditorProps {
  /** null creates a new skill. */
  skill: AdminSkillDetail | null;
  datasources: DatasourceSummary[];
  saving: boolean;
  deleting: boolean;
  error: string | null;
  deleteError: string | null;
  onSave: (input: SkillInput) => void;
  onDelete: () => void;
  onClose: () => void;
}

interface FormState {
  name: string;
  description: string;
  scope: SkillScope;
  datasourceId: string | null;
  enabled: boolean;
  content: string;
}

const SKILL_MD_KEY = "__SKILL_MD__";

function initialForm(skill: AdminSkillDetail | null): FormState {
  return {
    name: skill?.name ?? "",
    description: skill?.description ?? "",
    scope: skill?.scope ?? "global",
    datasourceId: skill?.datasourceId ?? null,
    enabled: skill?.enabled ?? true,
    content: skill?.content ?? "",
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const labelClass = "block text-xs font-medium text-muted";

export function SkillEditor({
  skill,
  datasources,
  saving,
  deleting,
  error,
  deleteError,
  onSave,
  onDelete,
  onClose,
}: SkillEditorProps) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState>(() => initialForm(skill));
  const [baseline] = useState<FormState>(() => initialForm(skill));
  const [discardOpen, setDiscardOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const [selectedPath, setSelectedPath] = useState<string>(SKILL_MD_KEY);
  const [fileDraft, setFileDraft] = useState<string>("");
  const [fileBaseline, setFileBaseline] = useState<string>("");
  const [loadedFileKey, setLoadedFileKey] = useState<string | null>(null);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState("");
  const [fileDeleteTarget, setFileDeleteTarget] = useState<string | null>(null);
  const [scriptApproveTarget, setScriptApproveTarget] = useState<{
    path: string;
    sha256: string;
  } | null>(null);
  const [fileNotice, setFileNotice] = useState<string | null>(null);

  const auxPath = skill && selectedPath !== SKILL_MD_KEY ? selectedPath : null;

  const fileQuery = useQuery({
    queryKey: queryKeys.skillFile(skill?.id ?? "", auxPath ?? ""),
    queryFn: () => getSkillFile(skill!.id, auxPath!),
    enabled: Boolean(skill && auxPath),
  });

  useEffect(() => {
    if (!auxPath) {
      setLoadedFileKey(null);
      setFileDraft("");
      setFileBaseline("");
      return;
    }
    const detail = fileQuery.data?.file;
    if (!detail || detail.path !== auxPath) return;
    const nextKey = `${detail.path}:${detail.updatedAt}:${detail.sha256}`;
    if (nextKey === loadedFileKey) return;
    const text = detail.content ?? "";
    setFileDraft(text);
    setFileBaseline(text);
    setLoadedFileKey(nextKey);
  }, [auxPath, fileQuery.data, loadedFileKey]);

  const invalidateSkillQueries = (skillId: string, relPath?: string) => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.skills });
    void queryClient.invalidateQueries({ queryKey: queryKeys.skill(skillId) });
    if (relPath) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.skillFile(skillId, relPath) });
    }
  };

  const saveFileMutation = useMutation({
    mutationFn: ({ skillId, path, content }: { skillId: string; path: string; content: string }) =>
      upsertSkillFile(skillId, { path, content }),
    onSuccess: (result, variables) => {
      setFileDraft(result.file.content ?? "");
      setFileBaseline(result.file.content ?? "");
      setLoadedFileKey(`${result.file.path}:${result.file.updatedAt}:${result.file.sha256}`);
      setNewFileOpen(false);
      setNewFilePath("");
      setSelectedPath(result.file.path);
      setFileNotice(`已保存文件「${result.file.path}」。`);
      invalidateSkillQueries(variables.skillId, result.file.path);
    },
  });

  const deleteFileMutation = useMutation({
    mutationFn: ({ skillId, path }: { skillId: string; path: string }) =>
      deleteSkillFile(skillId, path),
    onSuccess: (_res, variables) => {
      setFileDeleteTarget(null);
      setSelectedPath(SKILL_MD_KEY);
      setLoadedFileKey(null);
      setFileNotice(`已删除文件「${variables.path}」。`);
      invalidateSkillQueries(variables.skillId, variables.path);
    },
  });

  const approveScriptMutation = useMutation({
    mutationFn: ({ skillId, path, sha256 }: { skillId: string; path: string; sha256: string }) =>
      approveSkillScript(skillId, { path, sha256 }),
    onSuccess: (result, variables) => {
      setScriptApproveTarget(null);
      setFileNotice(`已审核脚本「${result.file.path}」，允许在沙箱中执行。`);
      invalidateSkillQueries(variables.skillId, result.file.path);
    },
  });

  const revokeScriptMutation = useMutation({
    mutationFn: ({ skillId, path }: { skillId: string; path: string }) =>
      revokeSkillScript(skillId, { path }),
    onSuccess: (result, variables) => {
      setFileNotice(`已撤销脚本「${result.file.path}」的执行权限。`);
      invalidateSkillQueries(variables.skillId, result.file.path);
    },
  });

  const formDirty = JSON.stringify(form) !== JSON.stringify(baseline);
  const fileDirty = Boolean(auxPath && loadedFileKey && fileDraft !== fileBaseline);
  const dirty = formDirty || fileDirty;
  const busy =
    saving ||
    deleting ||
    saveFileMutation.isPending ||
    deleteFileMutation.isPending ||
    approveScriptMutation.isPending ||
    revokeScriptMutation.isPending;

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const close = () => {
    if (busy) return;
    if (dirty) setDiscardOpen(true);
    else onClose();
  };

  const update = <K extends keyof FormState,>(key: K, value: FormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const changeScope = (scope: SkillScope) => {
    setForm((current) => ({
      ...current,
      scope,
      // A global skill must not keep a datasource id; switching to datasource
      // keeps the current selection when one was already chosen.
      datasourceId: scope === "global" ? null : current.datasourceId,
    }));
  };

  const submit = () => {
    if (busy) return;
    onSave({
      name: form.name.trim(),
      description: form.description.trim(),
      content: form.content,
      scope: form.scope,
      datasourceId: form.scope === "global" ? null : form.datasourceId,
      enabled: form.enabled,
    });
  };

  const selectFile = (nextPath: string) => {
    setFileNotice(null);
    saveFileMutation.reset();
    deleteFileMutation.reset();
    approveScriptMutation.reset();
    revokeScriptMutation.reset();
    setSelectedPath(nextPath);
  };

  const createAuxFile = () => {
    if (!skill || busy) return;
    const trimmed = newFilePath.trim();
    if (!trimmed) return;
    setFileNotice(null);
    saveFileMutation.mutate({
      skillId: skill.id,
      path: trimmed,
      content: "",
    });
  };

  const title = skill ? "编辑技能" : "新建技能";
  const auxFiles = skill?.files ?? [];
  const activeAuxMeta = auxPath ? auxFiles.find((file) => file.path === auxPath) : undefined;
  const activeAuxDetail =
    auxPath && fileQuery.data?.file.path === auxPath ? fileQuery.data.file : undefined;

  const fileError = saveFileMutation.isError
    ? describeApiError(saveFileMutation.error, "保存附带文件失败，请稍后重试。")
    : deleteFileMutation.isError
      ? describeApiError(deleteFileMutation.error, "删除附带文件失败，请稍后重试。")
      : approveScriptMutation.isError
        ? describeApiError(approveScriptMutation.error, "审核脚本失败，请稍后重试。")
        : revokeScriptMutation.isError
          ? describeApiError(revokeScriptMutation.error, "撤销脚本失败，请稍后重试。")
          : null;

  return (
    <>
      <Sheet open onOpenChange={(open) => { if (!open) close(); }}>
        <SheetContent hideClose className={skill ? "max-w-3xl" : "max-w-xl"}>
          <SheetHeader className="h-14 flex-row items-center justify-between gap-3 px-4 py-0">
            <SheetTitle className="text-sm">{title}</SheetTitle>
            <SheetClose asChild>
              <Button variant="ghost" size="icon" aria-label="关闭">
                <X className="h-4 w-4" />
              </Button>
            </SheetClose>
          </SheetHeader>

          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
              {error ? (
                <p role="alert" className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-xs text-danger">
                  {error}
                </p>
              ) : null}

              <div className="space-y-1.5">
                <label className={labelClass} htmlFor="skill-name">
                  名称
                </label>
                <Input
                  id="skill-name"
                  value={form.name}
                  placeholder="sales-rules"
                  autoComplete="off"
                  onChange={(event) => update("name", event.target.value)}
                />
                <p className="text-[11px] text-muted">
                  2-64 位小写字母、数字或短横线，且以字母或数字开头；同一范围内唯一。
                </p>
              </div>

              <div className="space-y-1.5">
                <label className={labelClass} htmlFor="skill-description">
                  描述
                </label>
                <Input
                  id="skill-description"
                  value={form.description}
                  placeholder="一句话说明技能用途（最多 500 字）"
                  onChange={(event) => update("description", event.target.value)}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className={labelClass} htmlFor="skill-scope">
                    范围
                  </label>
                  <Select
                    value={form.scope}
                    onValueChange={(value) => changeScope(value as SkillScope)}
                  >
                    <SelectTrigger id="skill-scope">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="global">全局</SelectItem>
                      <SelectItem value="datasource">数据源</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <label className={labelClass} htmlFor="skill-datasource">
                    数据源
                  </label>
                  <Select
                    value={form.datasourceId ?? "__none__"}
                    disabled={form.scope !== "datasource"}
                    onValueChange={(value) => update("datasourceId", value === "__none__" ? null : value)}
                  >
                    <SelectTrigger id="skill-datasource">
                      <SelectValue
                        placeholder={form.scope === "datasource" ? "请选择数据源" : "全局技能"}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">
                        {form.scope === "datasource" ? "请选择数据源" : "全局技能"}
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

              <label className="flex w-fit items-center gap-2 text-sm text-inksoft">
                <input
                  id="skill-enabled"
                  type="checkbox"
                  className="h-4 w-4 rounded border-linestrong"
                  checked={form.enabled}
                  onChange={(event) => update("enabled", event.target.checked)}
                />
                启用
              </label>

              {skill ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className={labelClass}>
                      技能包文件（{auxFiles.length + 1} 个文件）
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1 px-2 text-xs"
                      disabled={busy}
                      onClick={() => {
                        saveFileMutation.reset();
                        setNewFileOpen((open) => !open);
                      }}
                    >
                      <FilePlus2 className="h-3.5 w-3.5" />
                      新建文件
                    </Button>
                  </div>

                  {newFileOpen ? (
                    <div className="flex items-center gap-2 rounded-md border border-line bg-subtle/40 p-2">
                      <Input
                        aria-label="新文件路径"
                        placeholder="如 references/guide.md 或 scripts/calc.py"
                        value={newFilePath}
                        className="h-8 font-mono text-xs"
                        onChange={(event) => setNewFilePath(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            createAuxFile();
                          }
                        }}
                      />
                      <Button
                        type="button"
                        size="sm"
                        className="h-8 shrink-0"
                        disabled={busy || !newFilePath.trim()}
                        onClick={createAuxFile}
                      >
                        创建
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 shrink-0"
                        onClick={() => {
                          setNewFileOpen(false);
                          setNewFilePath("");
                        }}
                      >
                        取消
                      </Button>
                    </div>
                  ) : null}

                  {fileError ? (
                    <p
                      role="alert"
                      className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-xs text-danger"
                    >
                      {fileError}
                    </p>
                  ) : null}

                  {fileNotice ? (
                    <p
                      role="status"
                      className="rounded-md border border-line bg-subtle px-3 py-2 text-xs text-muted"
                    >
                      {fileNotice}
                    </p>
                  ) : null}

                  <div className="grid gap-3 rounded-lg border border-line bg-subtle/30 p-2.5 md:grid-cols-[14rem_minmax(0,1fr)]">
                    <SkillFileTree
                      mode="select"
                      files={auxFiles}
                      skillMdSelected={selectedPath === SKILL_MD_KEY}
                      selectedPath={selectedPath}
                      onSelectSkillMd={() => selectFile(SKILL_MD_KEY)}
                      onSelect={(path) => selectFile(path)}
                      className="max-h-72 overflow-y-auto pr-1"
                    />

                    <div className="min-w-0">
                      {selectedPath === SKILL_MD_KEY ? (
                        <div className="space-y-1.5">
                          <label className={labelClass} htmlFor="skill-content">
                            内容（SKILL.md）
                          </label>
                          <Textarea
                            id="skill-content"
                            rows={12}
                            spellCheck={false}
                            className="font-mono text-xs leading-relaxed"
                            placeholder={"技能的 Markdown 正文。可直接写正文，保存时会自动补齐 frontmatter。"}
                            value={form.content}
                            onChange={(event) => update("content", event.target.value)}
                          />
                        </div>
                      ) : fileQuery.isPending ? (
                        <div className="flex h-48 items-center justify-center rounded-md border border-line bg-surface text-xs text-muted">
                          加载文件内容…
                        </div>
                      ) : fileQuery.isError || !activeAuxDetail ? (
                        <div className="flex h-48 items-center justify-center rounded-md border border-line bg-surface px-4 text-center text-xs text-danger">
                          {describeApiError(fileQuery.error, "加载附带文件失败，请稍后重试。")}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate font-mono text-xs font-medium text-ink">
                                {activeAuxDetail.path}
                              </span>
                              <span className="text-[11px] text-muted">
                                {formatBytes(activeAuxDetail.sizeBytes)}
                              </span>
                              {activeAuxDetail.isScript ? (
                                activeAuxDetail.approved ? (
                                  <span className="rounded bg-successsoft px-1.5 py-0.5 text-[10px] text-success">
                                    已审核 · 允许执行
                                  </span>
                                ) : (
                                  <span className="rounded bg-warningsoft px-1.5 py-0.5 text-[10px] text-warning">
                                    脚本 · 只读
                                  </span>
                                )
                              ) : null}
                            </div>
                            <div className="flex items-center gap-1.5">
                              {activeAuxDetail.isText && !activeAuxDetail.truncated ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  className="h-7 px-2.5 text-xs"
                                  disabled={busy || !fileDirty}
                                  onClick={() =>
                                    saveFileMutation.mutate({
                                      skillId: skill.id,
                                      path: activeAuxDetail.path,
                                      content: fileDraft,
                                    })
                                  }
                                >
                                  {saveFileMutation.isPending ? "保存中…" : "保存文件"}
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="danger"
                                size="sm"
                                className="h-7 gap-1 px-2 text-xs"
                                disabled={busy}
                                onClick={() => setFileDeleteTarget(activeAuxDetail.path)}
                              >
                                <Trash2 className="h-3 w-3" />
                                删除文件
                              </Button>
                            </div>
                          </div>

                          {activeAuxDetail.isScript ? (
                            activeAuxDetail.executable !== false && activeAuxDetail.isText ? (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface px-2.5 py-2 text-[11px]">
                                <div className="flex min-w-0 items-center gap-1.5 text-inksoft">
                                  {activeAuxDetail.approved ? (
                                    <>
                                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
                                      <span>
                                        已审核（SHA-256{" "}
                                        <code className="font-mono">
                                          {activeAuxDetail.sha256.slice(0, 12)}
                                        </code>
                                        {activeAuxDetail.approvedAt
                                          ? `，${formatClock(activeAuxDetail.approvedAt)}`
                                          : ""}
                                        ）；修改代码后需重新审核。
                                      </span>
                                    </>
                                  ) : (
                                    <>
                                      <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-warning" />
                                      <span>
                                        {fileDirty
                                          ? "当前脚本有未保存修改，请先保存后再审核执行。"
                                          : "未审核脚本仅作只读查阅，不会在沙箱中执行。"}
                                      </span>
                                    </>
                                  )}
                                </div>
                                {activeAuxDetail.approved ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-7 px-2 text-xs"
                                    disabled={busy}
                                    onClick={() =>
                                      revokeScriptMutation.mutate({
                                        skillId: skill.id,
                                        path: activeAuxDetail.path,
                                      })
                                    }
                                  >
                                    撤销执行
                                  </Button>
                                ) : (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-7 px-2 text-xs"
                                    disabled={busy || fileDirty}
                                    onClick={() =>
                                      setScriptApproveTarget({
                                        path: activeAuxDetail.path,
                                        sha256: activeAuxDetail.sha256,
                                      })
                                    }
                                  >
                                    审核并允许执行
                                  </Button>
                                )}
                              </div>
                            ) : (
                              <p className="rounded-md border border-warning/30 bg-warningsoft px-2.5 py-1.5 text-[11px] text-inksoft">
                                该文件位于 <code className="font-mono">scripts/</code>{" "}
                                目录，当前仅支持 UTF-8 Python（`.py`）脚本在审核后执行，其余脚本仅供只读查阅。
                              </p>
                            )
                          ) : null}

                          {activeAuxDetail.isText && !activeAuxDetail.truncated ? (
                            <Textarea
                              id="aux-file-content"
                              aria-label="附带文件内容"
                              rows={11}
                              spellCheck={false}
                              className="font-mono text-xs leading-relaxed"
                              value={fileDraft}
                              onChange={(event) => setFileDraft(event.target.value)}
                            />
                          ) : (
                            <div className="space-y-1 rounded-md border border-line bg-surface p-3 text-xs text-muted">
                              <p>
                                {activeAuxDetail.truncated
                                  ? "该文本文件超过在线编辑上限（256 KB），不支持在线编辑。"
                                  : "该文件为二进制文件，不支持在线文本编辑。"}
                              </p>
                              <p className="font-mono text-[11px]">
                                SHA-256: {activeAuxMeta?.sha256 ?? activeAuxDetail.sha256}
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className={labelClass} htmlFor="skill-content">
                    内容（SKILL.md）
                  </label>
                  <Textarea
                    id="skill-content"
                    rows={12}
                    spellCheck={false}
                    className="font-mono text-xs leading-relaxed"
                    placeholder={"技能的 Markdown 正文。可直接写正文，保存时会自动补齐 frontmatter。"}
                    value={form.content}
                    onChange={(event) => update("content", event.target.value)}
                  />
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line p-3">
              <div>
                {skill ? (
                  <Button variant="danger" size="sm" disabled={busy} onClick={() => setDeleteOpen(true)}>
                    删除
                  </Button>
                ) : null}
              </div>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={busy} onClick={close}>
                  取消
                </Button>
                <Button type="submit" size="sm" disabled={busy}>
                  {saving ? "保存中…" : "保存"}
                </Button>
              </div>
            </div>
          </form>
        </SheetContent>
      </Sheet>

      {deleteOpen ? (
        <ConfirmDialog
          title="删除技能"
          description={`确定删除“${skill?.name ?? ""}”？此操作不可恢复。`}
          confirmLabel="确认删除"
          variant="danger"
          pending={deleting}
          error={deleteError}
          onConfirm={onDelete}
          onCancel={() => setDeleteOpen(false)}
        />
      ) : null}

      {fileDeleteTarget && skill ? (
        <ConfirmDialog
          title="删除附带文件"
          description={`确定删除附带文件“${fileDeleteTarget}”？此操作不可恢复。`}
          confirmLabel="确认删除"
          variant="danger"
          pending={deleteFileMutation.isPending}
          error={
            deleteFileMutation.isError
              ? describeApiError(deleteFileMutation.error, "删除失败，请稍后重试。")
              : null
          }
          onConfirm={() =>
            deleteFileMutation.mutate({ skillId: skill.id, path: fileDeleteTarget })
          }
          onCancel={() => setFileDeleteTarget(null)}
        />
      ) : null}

      {scriptApproveTarget && skill ? (
        <ConfirmDialog
          title="审核并允许执行脚本"
          description={`请确认已完整审阅“${scriptApproveTarget.path}”（SHA-256: ${scriptApproveTarget.sha256.slice(0, 12)}）。批准后拥有 skill.script.run 权限的成员可在无网 Python 沙箱中执行该版本脚本；任何修改都会自动撤销授权。`}
          confirmLabel="确认批准"
          pending={approveScriptMutation.isPending}
          error={
            approveScriptMutation.isError
              ? describeApiError(approveScriptMutation.error, "审核失败，请稍后重试。")
              : null
          }
          onConfirm={() =>
            approveScriptMutation.mutate({
              skillId: skill.id,
              path: scriptApproveTarget.path,
              sha256: scriptApproveTarget.sha256,
            })
          }
          onCancel={() => setScriptApproveTarget(null)}
        />
      ) : null}

      {discardOpen ? (
        <ConfirmDialog
          title="放弃未保存的修改？"
          description="关闭后本次修改不会保留。"
          confirmLabel="放弃修改"
          cancelLabel="继续编辑"
          variant="danger"
          onConfirm={onClose}
          onCancel={() => setDiscardOpen(false)}
        />
      ) : null}
    </>
  );
}
