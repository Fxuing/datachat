import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Download, FileSpreadsheet, KeyRound, Plus, Search, Shield, Upload, X } from "lucide-react";
import { AdminShell } from "../../components/admin/AdminShell";
import { DepartmentMultiSelect } from "../../components/admin/DepartmentMultiSelect";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { PageSpinner } from "../../components/ui/spinner";
import {
  createAdminUser,
  downloadAdminUsersImportTemplate,
  fetchMe,
  importAdminUsers,
  listAdminUsers,
  listDepartments,
  listRoles,
  resetAdminUserPassword,
  setUserDepartments,
  updateAdminUser,
  type AdminUser,
  type CreateAdminUserInput,
  type DepartmentRow,
  type ImportAdminUsersResponse,
  type ResetAdminUserPasswordResponse,
  type RoleSummary,
  type UpdateAdminUserInput,
} from "../../lib/api";
import { downloadBlobFile } from "../../lib/conversation-export";
import { describeApiError } from "../../lib/errors";
import { queryKeys } from "../../lib/query";
import { cn, formatDateTime } from "../../lib/utils";

const labelClass = "block text-xs font-medium text-muted";

const MEMBER_ROLE_ID = "role_member";

const statusLabel: Record<AdminUser["status"], string> = {
  active: "启用",
  disabled: "禁用",
};

type SavePayload =
  | {
      mode: "create";
      input: CreateAdminUserInput;
      departmentIds: string[];
      primaryDepartmentId: string | null;
    }
  | {
      mode: "edit";
      id: string;
      input: UpdateAdminUserInput;
      departmentIds: string[];
      primaryDepartmentId: string | null;
    };

interface UserEditorProps {
  /** null creates a new user. */
  user: AdminUser | null;
  roles: RoleSummary[];
  rolesError: string | null;
  departments: DepartmentRow[];
  canManageDepartments: boolean;
  isSelf: boolean;
  saving: boolean;
  error: string | null;
  onSave: (payload: SavePayload) => void;
  onCancel: () => void;
}

function UserEditor({
  user,
  roles,
  rolesError,
  departments,
  canManageDepartments,
  isSelf,
  saving,
  error,
  onSave,
  onCancel,
}: UserEditorProps) {
  const editing = user !== null;
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<AdminUser["status"]>(user?.status ?? "active");
  const [isAdmin, setIsAdmin] = useState(user?.role === "admin");
  const [roleIds, setRoleIds] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        user
          ? user.roleIds
          : roles.some((role) => role.id === MEMBER_ROLE_ID)
            ? [MEMBER_ROLE_ID]
            : [],
      ),
  );

  const [departmentIds, setDepartmentIds] = useState<ReadonlySet<string>>(
    () => new Set((user?.departments ?? []).map((row) => row.id)),
  );
  const [primaryDepartmentId, setPrimaryDepartmentId] = useState<string | null>(
    user?.departments?.find((row) => row.isPrimary)?.id ?? null,
  );

  const passwordValid = editing ? password === "" || password.length >= 8 : password.length >= 8;
  const usernameValid = username.trim().length >= 2;
  const canSubmit = roleIds.size > 0 && passwordValid && (editing || usernameValid);

  const orderedRoleIds = roles.filter((role) => roleIds.has(role.id)).map((role) => role.id);

  const submit = () => {
    if (saving || !canSubmit) return;
    const trimmedDisplayName = displayName.trim();
    if (editing) {
      onSave({
        mode: "edit",
        id: user.id,
        input: {
          displayName: trimmedDisplayName === "" ? null : trimmedDisplayName,
          roleIds: orderedRoleIds,
          status,
          role: isAdmin ? "admin" : "user",
          ...(password === "" ? {} : { password }),
        },
        departmentIds: [...departmentIds],
        primaryDepartmentId:
          primaryDepartmentId && departmentIds.has(primaryDepartmentId) ? primaryDepartmentId : null,
      });
      return;
    }
    onSave({
      mode: "create",
      input: {
        username: username.trim(),
        password,
        ...(trimmedDisplayName === "" ? {} : { displayName: trimmedDisplayName }),
        role: isAdmin ? "admin" : "user",
        roleIds: orderedRoleIds,
      },
      departmentIds: [...departmentIds],
      primaryDepartmentId:
        primaryDepartmentId && departmentIds.has(primaryDepartmentId) ? primaryDepartmentId : null,
    });
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-xs text-danger"
          >
            {error}
          </p>
        ) : null}

        {editing ? null : (
          <div className="space-y-1.5">
            <label className={labelClass} htmlFor="user-username">
              用户名
            </label>
            <Input
              id="user-username"
              value={username}
              maxLength={64}
              disabled={saving}
              placeholder="登录名"
              autoComplete="off"
              onChange={(event) => setUsername(event.target.value)}
            />
            {username !== "" && !usernameValid ? (
              <p className="text-[11px] text-danger">用户名至少 2 个字符。</p>
            ) : null}
          </div>
        )}

        <div className="space-y-1.5">
          <label className={labelClass} htmlFor="user-display-name">
            显示名称
          </label>
          <Input
            id="user-display-name"
            value={displayName}
            maxLength={64}
            disabled={saving}
            placeholder="用于界面展示（可选）"
            autoComplete="off"
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </div>

        <div className="space-y-1.5">
          <label className={labelClass} htmlFor="user-password">
            {editing ? "新密码（可选）" : "密码"}
          </label>
          <Input
            id="user-password"
            type="password"
            value={password}
            maxLength={200}
            disabled={saving}
            placeholder={editing ? "留空则不修改" : "至少 8 个字符"}
            autoComplete="new-password"
            onChange={(event) => setPassword(event.target.value)}
          />
          {password !== "" && password.length < 8 ? (
            <p className="text-[11px] text-danger">密码至少 8 个字符。</p>
          ) : null}
        </div>

        {editing ? (
          <div className="space-y-1.5">
            <label className={labelClass} htmlFor="user-status">
              状态
            </label>
            <Select
              value={status}
              disabled={saving || isSelf}
              onValueChange={(value) => setStatus(value as AdminUser["status"])}
            >
              <SelectTrigger id="user-status" aria-label="状态">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">启用</SelectItem>
                <SelectItem value="disabled">禁用</SelectItem>
              </SelectContent>
            </Select>
            {isSelf ? (
              <p className="text-[11px] text-muted">不能禁用自己的账号。</p>
            ) : null}
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-inksoft">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-brand"
              checked={isAdmin}
              disabled={saving || isSelf}
              onChange={(event) => setIsAdmin(event.target.checked)}
            />
            <span>系统管理员</span>
          </label>
          <p className="text-[11px] text-muted">
            {isSelf
              ? "不能修改自己的管理员角色。"
              : "管理员不受角色与数据源限制，可进入所有管理页面。"}
          </p>
        </div>

        <fieldset className="space-y-1.5">
          <legend className={labelClass}>角色</legend>
          {rolesError ? (
            <p role="alert" className="rounded-md bg-dangersoft px-3 py-2 text-xs text-danger">
              {rolesError}
            </p>
          ) : null}
          <div className="rounded-md border border-line">
            {roles.length === 0 ? (
              <p className="px-3 py-2 text-xs text-muted">暂无角色。</p>
            ) : (
              roles.map((role) => (
                <label
                  key={role.id}
                  className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs text-inksoft hover:bg-subtle"
                >
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 accent-brand"
                    checked={roleIds.has(role.id)}
                    disabled={saving}
                    onChange={() =>
                      setRoleIds((current) => {
                        const next = new Set(current);
                        if (next.has(role.id)) next.delete(role.id);
                        else next.add(role.id);
                        return next;
                      })
                    }
                  />
                  <span className="truncate">{role.name}</span>
                </label>
              ))
            )}
          </div>
          {roleIds.size === 0 ? (
            <p className="text-[11px] text-danger">至少选择一个角色。</p>
          ) : null}
        </fieldset>

        {canManageDepartments ? (
          <fieldset className="space-y-1.5">
            <legend className={labelClass}>部门</legend>
            {departments.length === 0 ? (
              <p className="rounded-md border border-line px-3 py-2 text-xs text-muted">
                还没有部门，可先在部门管理中创建。
              </p>
            ) : (
              <DepartmentMultiSelect
                departments={departments}
                value={departmentIds}
                primaryId={primaryDepartmentId}
                disabled={saving}
                onChange={(ids, primaryId) => {
                  setDepartmentIds(new Set(ids));
                  setPrimaryDepartmentId(primaryId);
                }}
              />
            )}
            <p className="text-[11px] text-muted">
              部门决定数据边界；主部门仅用于展示，数据权限按所有部门子树取并集。
            </p>
          </fieldset>
        ) : null}
      </div>

      <DialogFooter>
        <Button variant="outline" size="sm" disabled={saving} onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" size="sm" disabled={saving || !canSubmit}>
          {saving ? "保存中…" : "保存"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export default function UsersPage() {
  const queryClient = useQueryClient();

  const [editor, setEditor] = useState<{ mode: "new" } | { mode: "edit"; user: AdminUser } | null>(
    null,
  );
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [search, setSearch] = useState("");

  const meQuery = useQuery({ queryKey: queryKeys.me, queryFn: fetchMe });
  const usersQuery = useQuery({ queryKey: queryKeys.adminUsers, queryFn: listAdminUsers });
  const rolesQuery = useQuery({ queryKey: queryKeys.roles, queryFn: listRoles });
  const canManageDepartments = Boolean(
    meQuery.data &&
      (meQuery.data.user.role === "admin" ||
        meQuery.data.permissions.includes("admin.departments")),
  );
  const departmentsQuery = useQuery({
    queryKey: queryKeys.departments,
    queryFn: listDepartments,
    enabled: canManageDepartments,
  });

  const saveMutation = useMutation({
    mutationFn: async (payload: SavePayload) => {
      const saved =
        payload.mode === "create"
          ? await createAdminUser(payload.input)
          : await updateAdminUser(payload.id, payload.input);
      if (canManageDepartments) {
        await setUserDepartments(
          saved.user.id,
          payload.departmentIds,
          payload.primaryDepartmentId,
        );
      }
      return saved;
    },
    onSuccess: () => {
      setEditor(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminUsers });
      void queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
  });

  const openCreate = () => {
    saveMutation.reset();
    setEditor({ mode: "new" });
  };

  const openEdit = (user: AdminUser) => {
    saveMutation.reset();
    setEditor({ mode: "edit", user });
  };

  const closeEditor = () => {
    setEditor(null);
    saveMutation.reset();
  };

  const user = meQuery.data?.user;
  if (!user) return <PageSpinner />;

  const users = usersQuery.data?.users ?? [];
  const trimmedSearch = search.trim().toLowerCase();
  const filteredUsers = trimmedSearch
    ? users.filter((row) => {
        if (row.username.toLowerCase().includes(trimmedSearch)) return true;
        if ((row.displayName ?? "").toLowerCase().includes(trimmedSearch)) return true;
        return (row.departments ?? []).some((department) =>
          department.name.toLowerCase().includes(trimmedSearch),
        );
      })
    : users;
  const roles = rolesQuery.data?.roles ?? [];
  const departmentRows = departmentsQuery.data?.flat ?? [];
  const rolesError = rolesQuery.isError
    ? describeApiError(rolesQuery.error, "角色列表加载失败，请稍后重试。")
    : null;
  const saveError = saveMutation.error
    ? describeApiError(saveMutation.error, "保存用户失败，请稍后重试。")
    : null;


  return (
    <AdminShell user={user}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-6 py-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-ink">用户管理</h1>
              <p className="mt-1 text-sm text-muted">
                用户拥有多个角色时功能权限取并集；数据源访问由部门授权与特例直授决定，管理员不受限制。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => setImportOpen(true)}
              >
                <Upload className="h-3.5 w-3.5" />
                批量导入
              </Button>
              <Button size="sm" className="gap-1.5" onClick={openCreate}>
                <Plus className="h-3.5 w-3.5" />
                新建用户
              </Button>
            </div>
          </div>

          {!usersQuery.isPending && !usersQuery.isError && users.length > 0 ? (
            <div className="mt-4 flex items-center gap-2">
              <div className="relative w-full max-w-xs">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <Input
                  aria-label="搜索用户"
                  placeholder="搜索用户名、显示名称或部门…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className="h-9 pl-8 pr-8 text-xs"
                />
                {search ? (
                  <button
                    type="button"
                    aria-label="清除搜索"
                    onClick={() => setSearch("")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:bg-subtle hover:text-ink"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              {trimmedSearch ? (
                <span className="text-xs text-muted">
                  共 {filteredUsers.length} / {users.length} 人
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="mt-4 overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            {usersQuery.isPending ? (
              <div className="px-4 py-10 text-center text-sm text-muted">加载中…</div>
            ) : usersQuery.isError ? (
              <div className="flex flex-col items-center gap-3 px-4 py-10 text-sm text-muted">
                <p>{describeApiError(usersQuery.error, "用户列表加载失败，请稍后重试。")}</p>
                <Button variant="outline" size="sm" onClick={() => void usersQuery.refetch()}>
                  重试
                </Button>
              </div>
            ) : users.length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-muted">
                还没有用户，点击右上角新建。
              </div>
            ) : filteredUsers.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-10 text-sm text-muted">
                <p>没有匹配的用户。</p>
                <Button variant="outline" size="sm" onClick={() => setSearch("")}>
                  清除搜索
                </Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-subtle text-xs text-muted">
                    <tr>
                      <th className="px-4 py-2 font-medium">用户</th>
                      <th className="px-4 py-2 font-medium">角色</th>
                      <th className="px-4 py-2 font-medium">部门</th>
                      <th className="px-4 py-2 font-medium">状态</th>
                      <th className="px-4 py-2 font-medium">创建时间</th>
                      <th className="px-4 py-2 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map((row) => (
                      <tr key={row.id} className="border-t border-line">
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-ink">{row.displayName ?? row.username}</div>
                          <div className="text-[11px] text-muted">@{row.username}</div>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-1">
                            {row.role === "admin" ? (
                              <span className="inline-flex items-center gap-1 rounded bg-subtle px-1.5 py-0.5 text-[10px] text-muted">
                                <Shield className="h-3 w-3" aria-hidden />
                                管理员
                              </span>
                            ) : null}
                            {row.roles.map((role) => (
                              <span
                                key={role.id}
                                className="rounded bg-brandsoft px-1.5 py-0.5 text-[10px] font-medium text-brandtext"
                              >
                                {role.name}
                              </span>
                            ))}
                            {row.role !== "admin" && row.roles.length === 0 ? (
                              <span className="text-xs text-muted">—</span>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-1">
                            {(row.departments ?? []).length > 0 ? (
                              (row.departments ?? []).map((department) => (
                                <span
                                  key={department.id}
                                  className={cn(
                                    "rounded px-1.5 py-0.5 text-[10px]",
                                    department.isPrimary
                                      ? "bg-brandsoft/70 font-medium text-brandtext"
                                      : "bg-subtle text-inksoft",
                                  )}
                                >
                                  {department.name}
                                </span>
                              ))
                            ) : (
                              <span className="text-xs text-muted">—</span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={cn(
                              "text-xs",
                              row.status === "active" ? "text-success" : "text-muted",
                            )}
                          >
                            {statusLabel[row.status]}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-xs text-muted">
                          {formatDateTime(row.createdAt)}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex justify-end gap-1">
                            {row.id !== user.id ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="gap-1"
                                onClick={() => setResetTarget(row)}
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                                重置密码
                              </Button>
                            ) : null}
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openEdit(row)}
                            >
                              编辑
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {editor !== null ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !saveMutation.isPending) closeEditor();
          }}
        >
          <DialogContent className="max-w-xl gap-0 p-0">
            <DialogHeader>
              <DialogTitle>{editor.mode === "edit" ? "编辑用户" : "新建用户"}</DialogTitle>
              <DialogDescription>
                {editor.mode === "edit"
                  ? "调整用户的角色、状态，或重置密码。"
                  : "创建账号并选择至少一个角色，默认分配成员角色。"}
              </DialogDescription>
            </DialogHeader>
            {rolesQuery.isPending ? (
              <div className="p-8">
                <PageSpinner label="加载角色…" />
              </div>
            ) : (
              <UserEditor
                key={editor.mode === "edit" ? editor.user.id : "new"}
                user={editor.mode === "edit" ? editor.user : null}
                roles={roles}
                rolesError={rolesError}
                departments={departmentRows}
                canManageDepartments={canManageDepartments}
                isSelf={editor.mode === "edit" && editor.user.id === user.id}
                saving={saveMutation.isPending}
                error={saveError}
                onSave={(payload) => saveMutation.mutate(payload)}
                onCancel={closeEditor}
              />
            )}
          </DialogContent>
        </Dialog>
      ) : null}

      {resetTarget !== null ? (
        <ResetPasswordDialog
          target={resetTarget}
          onClose={() => setResetTarget(null)}
          onReset={() => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.adminUsers });
          }}
        />
      ) : null}

      {importOpen ? (
        <ImportUsersDialog
          canManageDepartments={canManageDepartments}
          onClose={() => setImportOpen(false)}
          onImported={() => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.adminUsers });
          }}
        />
      ) : null}
    </AdminShell>
  );
}

function csvCell(value: string, guardFormula = false): string {
  const safe = guardFormula && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function downloadCsvFile(fileName: string, rows: string[][], guardFormula = false): void {
  const csvText =
    "\uFEFF" +
    rows.map((row) => row.map((cell) => csvCell(cell, guardFormula)).join(",")).join("\r\n");
  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function ResetPasswordDialog({
  target,
  onClose,
  onReset,
}: {
  target: AdminUser;
  onClose: () => void;
  onReset: () => void;
}) {
  const [mode, setMode] = useState<"auto" | "manual">("auto");
  const [password, setPassword] = useState("");
  const [result, setResult] = useState<ResetAdminUserPasswordResponse | null>(null);
  const [copied, setCopied] = useState(false);

  const mutation = useMutation({
    mutationFn: () =>
      resetAdminUserPassword(target.id, mode === "manual" ? { password } : {}),
    onSuccess: (data) => {
      setResult(data);
      onReset();
    },
  });

  const canSubmit = mode === "auto" || password.length >= 8;
  const errorMessage = mutation.error
    ? describeApiError(mutation.error, "重置密码失败，请稍后重试。")
    : null;

  const copyPassword = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.temporaryPassword);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API may be unavailable in insecure contexts.
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose();
      }}
    >
      <DialogContent className="max-w-md gap-0 p-0">
        <DialogHeader>
          <DialogTitle>重置用户密码</DialogTitle>
          <DialogDescription>
            为用户「{target.displayName ?? target.username}（@{target.username}）」重置密码。重置后该用户的现有登录会话将立即失效，适用于忘记密码或员工离职账号交接。
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <>
            <div className="space-y-3 p-4">
              <div className="rounded-lg border border-success/30 bg-subtle p-3">
                <p className="text-xs font-medium text-ink">
                  {result.generated ? "已生成新的临时密码：" : "已设置新密码："}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <code className="flex-1 rounded border border-line bg-surface px-2.5 py-1.5 font-mono text-sm text-ink select-all">
                    {result.temporaryPassword}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="gap-1.5 shrink-0"
                    onClick={() => void copyPassword()}
                  >
                    {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? "已复制" : "复制密码"}
                  </Button>
                </div>
                <p className="mt-2 text-[11px] text-warning">
                  此密码仅展示一次，关闭后无法再次查看，请妥善保存并转交对应人员。
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" size="sm" onClick={onClose}>
                完成
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!canSubmit || mutation.isPending) return;
              mutation.mutate();
            }}
          >
            <div className="space-y-3.5 p-4">
              {errorMessage ? (
                <p
                  role="alert"
                  className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-xs text-danger"
                >
                  {errorMessage}
                </p>
              ) : null}
              <div className="space-y-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
                  <input
                    type="radio"
                    name="reset-mode"
                    checked={mode === "auto"}
                    disabled={mutation.isPending}
                    onChange={() => setMode("auto")}
                  />
                  <span>自动生成随机强密码（推荐）</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
                  <input
                    type="radio"
                    name="reset-mode"
                    checked={mode === "manual"}
                    disabled={mutation.isPending}
                    onChange={() => setMode("manual")}
                  />
                  <span>手动输入新密码</span>
                </label>
              </div>
              {mode === "manual" ? (
                <div className="space-y-1.5">
                  <label className={labelClass} htmlFor="admin-reset-password-input">
                    新密码
                  </label>
                  <Input
                    id="admin-reset-password-input"
                    type="password"
                    value={password}
                    maxLength={200}
                    disabled={mutation.isPending}
                    placeholder="至少 8 个字符"
                    autoComplete="new-password"
                    onChange={(event) => setPassword(event.target.value)}
                  />
                  {password !== "" && password.length < 8 ? (
                    <p className="text-[11px] text-danger">密码至少 8 个字符。</p>
                  ) : null}
                </div>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={mutation.isPending}
                onClick={onClose}
              >
                取消
              </Button>
              <Button type="submit" size="sm" disabled={mutation.isPending || !canSubmit}>
                {mutation.isPending ? "重置中…" : "确认重置"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ImportUsersDialog({
  canManageDepartments,
  onClose,
  onImported,
}: {
  canManageDepartments: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [defaultPassword, setDefaultPassword] = useState("");
  const [result, setResult] = useState<ImportAdminUsersResponse | null>(null);

  const pickFile = (nextFile: File | null) => {
    setFile(nextFile);
    setResult(null);
  };

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const mutation = useMutation({
    mutationFn: () => {
      if (!file) throw new Error("请选择要导入的文件");
      return importAdminUsers({
        file,
        ...(defaultPassword.trim() ? { defaultPassword: defaultPassword.trim() } : {}),
      });
    },
    onSuccess: (data) => {
      setResult(data);
      if (data.created.length > 0) {
        onImported();
      }
    },
  });

  const templateMutation = useMutation({
    mutationFn: downloadAdminUsersImportTemplate,
    onSuccess: (blob) => {
      downloadBlobFile("datachat-users-template.xlsx", blob);
    },
  });

  const passwordValid = defaultPassword === "" || defaultPassword.trim().length >= 8;
  const canSubmit = file !== null && passwordValid && !mutation.isPending;
  const errorMessage = mutation.error
    ? describeApiError(mutation.error, "批量导入失败，请稍后重试。")
    : templateMutation.error
      ? describeApiError(templateMutation.error, "下载导入模板失败，请稍后重试。")
      : null;

  const exportCredentials = () => {
    if (!result || result.created.length === 0) return;
    downloadCsvFile(
      "datachat-imported-users-credentials.csv",
      [
        ["行号", "用户名", "显示名称", "系统角色", "功能角色", "部门", "初始密码", "密码来源"],
        ...result.created.map((item) => [
          String(item.row),
          item.username,
          item.displayName ?? "",
          item.role,
          item.roles.join(";"),
          item.departments.join(";"),
          item.initialPassword,
          item.passwordGenerated ? "系统随机生成" : "导入/默认密码",
        ]),
      ],
      true,
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose();
      }}
    >
      <DialogContent className="max-w-xl gap-0 p-0">
        <DialogHeader>
          <DialogTitle>批量导入用户</DialogTitle>
          <DialogDescription>
            上传{" "}
            <code className="rounded bg-subtle px-1 text-[11px]">.csv</code> 或{" "}
            <code className="rounded bg-subtle px-1 text-[11px]">.xlsx</code>{" "}
            文件批量创建账号（单次最多 200 行）。未填写密码的行将使用下方统一默认密码或自动生成 12 位随机密码。
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[70vh] space-y-4 overflow-y-auto p-4">
          {errorMessage ? (
            <p
              role="alert"
              className="rounded-md border border-danger/20 bg-dangersoft px-3 py-2 text-xs text-danger"
            >
              {errorMessage}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-subtle/60 px-3 py-2.5 text-xs">
            <div className="text-muted">
              支持列：<span className="text-ink">用户名</span>（必填）、显示名称、初始密码、系统角色、功能角色
              {canManageDepartments ? "、部门编码" : ""}；Excel 模板已按当前系统数据预置下拉选项，多值请用 ; 分隔。
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={templateMutation.isPending}
              onClick={() => templateMutation.mutate()}
            >
              <Download className="h-3.5 w-3.5" />
              {templateMutation.isPending ? "生成模板中…" : "下载导入模板（Excel）"}
            </Button>
          </div>

          <div className="space-y-1.5">
            <label className={labelClass} htmlFor="user-import-file">
              选择文件（.csv / .xlsx）
            </label>
            <input
              ref={fileInputRef}
              id="user-import-file"
              type="file"
              accept=".csv,.xlsx"
              className="sr-only"
              disabled={mutation.isPending}
              onChange={(event) => {
                const picked = event.target.files?.[0] ?? null;
                event.target.value = "";
                if (picked) pickFile(picked);
              }}
            />
            <div
              onDragOver={(event) => {
                event.preventDefault();
                if (!mutation.isPending) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                if (mutation.isPending) return;
                const dropped = event.dataTransfer.files?.[0] ?? null;
                if (dropped) pickFile(dropped);
              }}
              className={cn(
                "flex items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-3 transition-colors",
                dragging
                  ? "border-brand bg-brandsoft/40"
                  : "border-line bg-surface hover:border-brand/50",
              )}
            >
              {file ? (
                <>
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-brandsoft text-brandtext">
                      <FileSpreadsheet className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-ink">{file.name}</p>
                      <p className="text-[11px] text-muted">{formatSize(file.size)}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={mutation.isPending}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      更换
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="移除文件"
                      disabled={mutation.isPending}
                      onClick={() => pickFile(null)}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex min-w-0 items-center gap-2.5 text-xs text-muted">
                    <Upload className="h-4 w-4 shrink-0" />
                    <span className="truncate">点击选择或拖拽 .csv / .xlsx 文件到此处（≤ 2 MB）</span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0"
                    disabled={mutation.isPending}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    选择文件
                  </Button>
                </>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className={labelClass} htmlFor="user-import-default-password">
              统一默认初始密码（可选）
            </label>
            <Input
              id="user-import-default-password"
              type="password"
              value={defaultPassword}
              maxLength={200}
              disabled={mutation.isPending}
              placeholder="留空则为未填密码的行自动生成随机密码（至少 8 位）"
              autoComplete="new-password"
              onChange={(event) => setDefaultPassword(event.target.value)}
            />
            {!passwordValid ? (
              <p className="text-[11px] text-danger">统一默认密码至少 8 个字符。</p>
            ) : null}
          </div>

          {result ? (
            <div className="space-y-3 rounded-lg border border-line bg-surface p-3">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-md bg-subtle px-2 py-2">
                  <div className="text-[11px] text-muted">成功创建</div>
                  <div className="mt-0.5 text-base font-semibold text-success">
                    {result.summary.created}
                  </div>
                </div>
                <div className="rounded-md bg-subtle px-2 py-2">
                  <div className="text-[11px] text-muted">已跳过</div>
                  <div className="mt-0.5 text-base font-semibold text-ink">
                    {result.summary.skipped}
                  </div>
                </div>
                <div className="rounded-md bg-subtle px-2 py-2">
                  <div className="text-[11px] text-muted">失败</div>
                  <div className="mt-0.5 text-base font-semibold text-danger">
                    {result.summary.failed}
                  </div>
                </div>
              </div>

              {result.created.length > 0 ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-line bg-subtle/50 px-3 py-2">
                  <span className="text-xs text-ink">
                    初始密码仅本次返回，建议立即导出分发。
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="gap-1.5 shrink-0"
                    onClick={exportCredentials}
                  >
                    <Download className="h-3.5 w-3.5" />
                    导出初始账号密码（CSV）
                  </Button>
                </div>
              ) : null}

              {result.skipped.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted">跳过明细（{result.skipped.length}）</p>
                  <ul className="max-h-28 space-y-1 overflow-y-auto rounded border border-line p-2 text-xs text-inksoft">
                    {result.skipped.map((item) => (
                      <li key={`${item.row}-${item.username}`}>
                        第 {item.row} 行（@{item.username}）：{item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {result.errors.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-danger">失败明细（{result.errors.length}）</p>
                  <ul className="max-h-28 space-y-1 overflow-y-auto rounded border border-danger/20 bg-dangersoft/40 p-2 text-xs text-danger">
                    {result.errors.map((item, idx) => (
                      <li key={`${item.row}-${idx}`}>
                        第 {item.row} 行{item.username ? `（@${item.username}）` : ""}：{item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={mutation.isPending}
            onClick={onClose}
          >
            关闭
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!canSubmit}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? "导入中…" : "开始导入"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
