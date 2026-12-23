import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  ChevronRight,
  KeyRound,
  LogOut,
  Menu,
  Radio,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import type { RunStreamTransport } from "@datachat/client-core";
import {
  changePassword,
  describeApiError,
  fetchMe,
  listNotifications,
  logout,
  markAllNotificationsRead,
  markNotificationRead,
} from "../lib/api";
import {
  getStreamTransport,
  getStreamTransportLabel,
  setStreamTransport,
} from "../lib/platform";
import { mobileQueryKeys } from "../lib/query";
import { cn, formatRelativeTime } from "../lib/utils";
import { useMobileDrawer } from "../components/MobileDrawerShell";
import { BottomSheet } from "../components/ui/bottom-sheet";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Spinner } from "../components/ui/spinner";
import { useToast } from "../components/ui/toast";

const TRANSPORT_CHOICES: Array<{ value: RunStreamTransport; title: string; desc: string }> = [
  { value: "auto", title: "自动（推荐）", desc: "SSE 优先，受限网关异常时自动降级轮询" },
  { value: "sse", title: "仅 SSE 流式", desc: "始终使用长连接流式输出" },
  { value: "poll", title: "仅轮询模式", desc: "适用于禁止长连接的移动警务/专网网关" },
];

export default function ProfilePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { openDrawer } = useMobileDrawer();
  const { showToast } = useToast();

  const [pwdSheetOpen, setPwdSheetOpen] = useState(false);
  const [transportSheetOpen, setTransportSheetOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pwdError, setPwdError] = useState<string | null>(null);
  const [transport, setTransport] = useState<RunStreamTransport>(() => getStreamTransport());

  const meQuery = useQuery({
    queryKey: mobileQueryKeys.me,
    queryFn: fetchMe,
  });

  const notificationsQuery = useQuery({
    queryKey: mobileQueryKeys.notifications,
    queryFn: listNotifications,
  });

  const logoutMutation = useMutation({
    mutationFn: logout,
    onSettled: () => {
      queryClient.clear();
      navigate("/login", { replace: true });
    },
  });

  const pwdMutation = useMutation({
    mutationFn: () => changePassword({ currentPassword, newPassword }),
    onSuccess: () => {
      setPwdSheetOpen(false);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPwdError(null);
      showToast("密码已修改", "success");
    },
    onError: (err) => {
      setPwdError(describeApiError(err, "修改密码失败"));
    },
  });

  const readAllMutation = useMutation({
    mutationFn: markAllNotificationsRead,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.notifications });
    },
  });

  const handlePasswordSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!currentPassword || newPassword.length < 8) {
      setPwdError("新密码至少需要 8 位字符");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdError("两次输入的新密码不一致");
      return;
    }
    setPwdError(null);
    pwdMutation.mutate();
  };

  const handleNotificationTap = async (id: string, href: string | null) => {
    try {
      await markNotificationRead(id);
      void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.notifications });
    } catch {
      // Ignore read-state error during navigation.
    }
    if (href?.startsWith("/reports/")) {
      navigate(href);
    } else if (href?.startsWith("/chat/")) {
      navigate(href);
    }
  };

  const user = meQuery.data?.user;
  const displayName = user?.displayName || user?.username || "加载中…";
  const initial = (user?.displayName || user?.username || "D").slice(0, 1).toUpperCase();
  const departments = meQuery.data?.departmentNames ?? [];
  const notifications = notificationsQuery.data?.notifications ?? [];
  const unread = notificationsQuery.data?.unread ?? 0;

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col bg-canvas">
      <header className="shrink-0 border-b border-line bg-surface/95 backdrop-blur-md pt-safe">
        <div className="flex h-[52px] items-center gap-1.5 px-3">
          <button
            type="button"
            onClick={openDrawer}
            aria-label="打开侧边栏"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-ink transition hover:bg-subtle active:bg-subtle"
          >
            <Menu className="h-5 w-5" />
          </button>
          <h1 className="text-[16px] font-semibold tracking-tight text-ink">我的</h1>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto pb-safe">
        <div className="px-3.5 py-4 space-y-3.5">
        {/* Flat workbench user identity card */}
        <section className="panel p-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-brandsoft text-[18px] font-semibold text-brandtext">
              {initial}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-[15.5px] font-semibold text-ink">
                  {displayName}
                </h2>
                <span className="shrink-0 rounded-md bg-subtle px-1.5 py-0.5 text-[10.5px] font-medium text-inksoft">
                  {user?.role === "admin" ? "管理员" : "成员"}
                </span>
              </div>
              <p className="mt-0.5 truncate text-xs text-muted">@{user?.username}</p>
            </div>
          </div>
          {departments.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-line/70 pt-3">
              {departments.map((dept) => (
                <span
                  key={dept}
                  className="rounded-md border border-line bg-canvas px-2 py-0.5 text-[11px] text-inksoft"
                >
                  {dept}
                </span>
              ))}
            </div>
          ) : null}
        </section>

        {/* Notifications */}
        <section className="panel overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
              <Bell className="h-4 w-4 text-muted" />
              <span>消息通知</span>
              {unread > 0 ? (
                <span className="rounded-full bg-danger px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-white">
                  {unread > 99 ? "99+" : unread}
                </span>
              ) : null}
            </div>
            {unread > 0 ? (
              <button
                type="button"
                onClick={() => readAllMutation.mutate()}
                className="text-xs font-medium text-brandtext"
              >
                全部已读
              </button>
            ) : null}
          </div>

          {notificationsQuery.isPending ? (
            <div className="flex h-20 items-center justify-center">
              <Spinner className="h-4 w-4 text-brand" />
            </div>
          ) : notifications.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-muted">暂无通知</p>
          ) : (
            <div className="divide-y divide-line">
              {notifications.slice(0, 8).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleNotificationTap(item.id, item.href)}
                  className="flex w-full items-start gap-2.5 px-4 py-3 text-left transition active:bg-subtle"
                >
                  <span
                    className={cn(
                      "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full",
                      item.readAt ? "bg-line" : "bg-brand",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-ink">
                      {item.title}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11.5px] text-muted">{item.body}</p>
                    <p className="mt-1 text-[10.5px] tabular-nums text-muted/80">
                      {formatRelativeTime(item.createdAt)}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Settings */}
        <section className="panel overflow-hidden divide-y divide-line">
          <button
            type="button"
            onClick={() => setTransportSheetOpen(true)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition active:bg-subtle"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-subtle text-inksoft">
                <Radio className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-ink">传输与网络模式</div>
                <div className="truncate text-[11px] text-muted">
                  {getStreamTransportLabel(transport)}
                </div>
              </div>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
          </button>

          <button
            type="button"
            onClick={() => setPwdSheetOpen(true)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition active:bg-subtle"
          >
            <div className="flex items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-subtle text-inksoft">
                <KeyRound className="h-3.5 w-3.5" />
              </span>
              <span className="text-[13px] font-medium text-ink">修改登录密码</span>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
          </button>
        </section>

        <Button
          variant="danger"
          size="lg"
          className="w-full"
          disabled={logoutMutation.isPending}
          onClick={() => logoutMutation.mutate()}
        >
          <LogOut className="h-4 w-4" />
          <span>退出登录</span>
        </Button>

        <p className="pb-2 text-center text-[11px] text-muted">
          查询结果仅保存在内存中，退出后自动清空
        </p>
        </div>
      </main>

      {/* Transport mode sheet */}
      <BottomSheet
        open={transportSheetOpen}
        title="传输模式"
        description="遇到代理缓冲或专网拦截长连接时可切换为轮询"
        onClose={() => setTransportSheetOpen(false)}
      >
        <div className="space-y-2">
          {TRANSPORT_CHOICES.map((choice) => {
            const active = transport === choice.value;
            return (
              <button
                key={choice.value}
                type="button"
                onClick={() => {
                  setStreamTransport(choice.value);
                  setTransport(choice.value);
                  setTransportSheetOpen(false);
                  showToast(`已切换为：${choice.title}`, "success");
                }}
                className={cn(
                  "w-full rounded-xl border px-3.5 py-3 text-left transition",
                  active ? "border-brand/40 bg-brandsoft/60" : "border-line bg-surface active:bg-subtle",
                )}
              >
                <div className="text-[13px] font-semibold text-ink">{choice.title}</div>
                <div className="mt-0.5 text-[11px] text-muted">{choice.desc}</div>
              </button>
            );
          })}
        </div>
      </BottomSheet>

      {/* Change password sheet */}
      <BottomSheet
        open={pwdSheetOpen}
        title="修改密码"
        description="修改后其他设备会话将立即失效"
        onClose={() => setPwdSheetOpen(false)}
      >
        <form onSubmit={handlePasswordSubmit} className="space-y-3">
          <Input
            type="password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            placeholder="当前密码"
            autoComplete="current-password"
          />
          <Input
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            placeholder="新密码（至少 8 位）"
            autoComplete="new-password"
          />
          <Input
            type="password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            placeholder="确认新密码"
            autoComplete="new-password"
          />
          {pwdError ? (
            <div
              role="alert"
              className="rounded-lg border border-danger/25 bg-dangersoft px-3 py-2 text-xs text-danger"
            >
              {pwdError}
            </div>
          ) : null}
          <Button type="submit" size="lg" className="w-full" disabled={pwdMutation.isPending}>
            {pwdMutation.isPending ? "提交中…" : "确认修改"}
          </Button>
        </form>
      </BottomSheet>
    </div>
  );
}
