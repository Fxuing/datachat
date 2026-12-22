import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_CONTENT_MAX_LENGTH,
  FEEDBACK_STATUSES,
  FEEDBACK_STATUS_LABELS,
  type FeedbackCategory,
  type FeedbackStatus,
} from "@datachat/shared";
import { MessageSquareText, Paperclip, Search, Send, Trash2 } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { AdminShell } from "../../components/admin/AdminShell";
import { ConfirmDialog } from "../../components/admin/ConfirmDialog";
import {
  extractPastedFeedbackFiles,
  FeedbackFilePicker,
  validatePickedFeedbackFiles,
} from "../../components/feedback/FeedbackFilePicker";
import {
  FeedbackCategoryBadge,
  FeedbackStatusBadge,
} from "../../components/feedback/FeedbackMeta";
import { FeedbackThread } from "../../components/feedback/FeedbackThread";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { PageSpinner } from "../../components/ui/spinner";
import { Textarea } from "../../components/ui/textarea";
import { useToast } from "../../components/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip";
import {
  deleteAdminFeedback,
  fetchMe,
  getAdminFeedback,
  listAdminFeedback,
  replyAdminFeedback,
  updateAdminFeedbackStatus,
} from "../../lib/api";
import { describeApiError } from "../../lib/errors";
import { queryKeys } from "../../lib/query";
import { cn, formatClock, formatDateTime } from "../../lib/utils";

const PAGE_SIZE = 20;

export default function FeedbackAdminPage() {
  const { feedbackId } = useParams<{ feedbackId?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [offset, setOffset] = useState(0);

  const [replyContent, setReplyContent] = useState("");
  const [replyStatus, setReplyStatus] = useState<string>("keep");
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const meQuery = useQuery({ queryKey: queryKeys.me, queryFn: fetchMe });

  const trimmedQuery = searchInput.trim();
  const filters = {
    ...(statusFilter !== "all" ? { status: statusFilter as FeedbackStatus } : {}),
    ...(categoryFilter !== "all" ? { category: categoryFilter as FeedbackCategory } : {}),
    ...(unreadOnly ? { unreadOnly: true } : {}),
    ...(trimmedQuery ? { q: trimmedQuery } : {}),
    limit: PAGE_SIZE,
    offset,
  };

  const listQuery = useQuery({
    queryKey: queryKeys.adminFeedbackList(filters),
    queryFn: () => listAdminFeedback(filters),
  });

  const detailQuery = useQuery({
    queryKey: queryKeys.adminFeedbackDetail(feedbackId ?? ""),
    queryFn: () => getAdminFeedback(feedbackId!),
    enabled: Boolean(feedbackId),
  });

  useEffect(() => {
    setReplyContent("");
    setReplyStatus("keep");
    setReplyFiles([]);
    setReplyError(null);
  }, [feedbackId]);

  useEffect(() => {
    if (!detailQuery.isSuccess || !feedbackId) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.feedbackUnread });
    void queryClient.invalidateQueries({ queryKey: queryKeys.adminFeedbackListAll });
  }, [detailQuery.isSuccess, detailQuery.dataUpdatedAt, feedbackId, queryClient]);

  const replyMutation = useMutation({
    mutationFn: () =>
      replyAdminFeedback(feedbackId!, {
        content: replyContent.trim(),
        ...(replyStatus !== "keep" ? { status: replyStatus as FeedbackStatus } : {}),
        files: replyFiles,
      }),
    onSuccess: async (data) => {
      setReplyContent("");
      setReplyStatus("keep");
      setReplyFiles([]);
      setReplyError(null);
      queryClient.setQueryData(queryKeys.adminFeedbackDetail(feedbackId!), {
        feedback: data.feedback,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.adminFeedbackListAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.feedbackUnread }),
      ]);
      toast.success("回复已发送");
    },
    onError: (err) => setReplyError(describeApiError(err, "发送回复失败")),
  });

  const statusMutation = useMutation({
    mutationFn: (nextStatus: FeedbackStatus) => updateAdminFeedbackStatus(feedbackId!, nextStatus),
    onSuccess: async (data) => {
      queryClient.setQueryData(queryKeys.adminFeedbackDetail(feedbackId!), {
        feedback: data.feedback,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.adminFeedbackListAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.feedbackUnread }),
      ]);
      toast.success("状态已更新");
    },
    onError: (err) => toast.error(describeApiError(err, "状态更新失败")),
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteAdminFeedback(feedbackId!),
    onSuccess: async () => {
      setConfirmDeleteOpen(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.adminFeedbackListAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.feedbackUnread }),
      ]);
      toast.success("反馈已删除");
      navigate("/admin/feedback");
    },
    onError: (err) => toast.error(describeApiError(err, "删除失败")),
  });

  if (meQuery.isPending) {
    return <PageSpinner label="正在加载…" />;
  }
  if (meQuery.isError) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-danger">
        无法获取用户信息，请刷新重试。
      </div>
    );
  }

  const items = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;
  const stats = listQuery.data?.stats ?? {
    open: 0,
    inProgress: 0,
    resolved: 0,
    closed: 0,
    unread: 0,
  };
  const activeDetail = detailQuery.data?.feedback ?? null;

  const canSendReply =
    Boolean(feedbackId) && replyContent.trim().length > 0 && !replyMutation.isPending;

  return (
    <AdminShell user={meQuery.data.user}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Top bar & summary stats */}
        <header className="shrink-0 space-y-3 border-b border-line bg-surface px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <MessageSquareText className="h-5 w-5 text-brand" />
              <div>
                <h1 className="text-base font-semibold text-ink">用户反馈</h1>
                <p className="text-xs text-muted">查看并回复用户提交的问题与建议</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { key: "open", label: "待处理", value: stats.open, tone: "text-warning" },
                  { key: "in_progress", label: "处理中", value: stats.inProgress, tone: "text-brandtext" },
                  { key: "resolved", label: "已解决", value: stats.resolved, tone: "text-success" },
                  { key: "closed", label: "已关闭", value: stats.closed, tone: "text-muted" },
                ] as const
              ).map((stat) => (
                <button
                  key={stat.key}
                  type="button"
                  onClick={() => {
                    setStatusFilter((prev) => (prev === stat.key ? "all" : stat.key));
                    setOffset(0);
                  }}
                  className={cn(
                    "flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors",
                    statusFilter === stat.key
                      ? "border-brand/40 bg-brandsoft/60 text-brandtext"
                      : "border-line bg-canvas text-inksoft hover:bg-subtle",
                  )}
                >
                  <span>{stat.label}</span>
                  <span className={cn("font-semibold tabular-nums", stat.tone)}>{stat.value}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  setOffset(0);
                }}
                placeholder="搜索标题或提交人…"
                aria-label="搜索标题或提交人"
                className="h-8 pl-8 text-xs"
              />
            </div>

            <Select
              value={categoryFilter}
              onValueChange={(value) => {
                setCategoryFilter(value);
                setOffset(0);
              }}
            >
              <SelectTrigger aria-label="按分类筛选" className="h-8 w-32 text-xs">
                <SelectValue placeholder="全部分类" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部分类</SelectItem>
                {FEEDBACK_CATEGORIES.map((category) => (
                  <SelectItem key={category} value={category}>
                    {FEEDBACK_CATEGORY_LABELS[category]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              type="button"
              variant={unreadOnly ? "primary" : "outline"}
              size="sm"
              className="h-8 text-xs"
              onClick={() => {
                setUnreadOnly((prev) => !prev);
                setOffset(0);
              }}
            >
              仅看未读{stats.unread > 0 ? ` (${stats.unread})` : ""}
            </Button>
          </div>
        </header>

        {/* Split list & thread */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <section
            aria-label="反馈队列"
            className={cn(
              "flex min-h-0 w-full flex-col border-r border-line bg-surface md:w-80 md:shrink-0",
              feedbackId && "hidden md:flex",
            )}
          >
            <div className="min-h-0 flex-1 overflow-y-auto">
              {listQuery.isPending ? (
                <p className="px-4 py-8 text-center text-xs text-muted">加载中…</p>
              ) : listQuery.isError ? (
                <div className="space-y-2 px-4 py-8 text-center text-xs text-danger">
                  <p>{describeApiError(listQuery.error, "加载反馈列表失败")}</p>
                  <Button variant="outline" size="sm" onClick={() => void listQuery.refetch()}>
                    重试
                  </Button>
                </div>
              ) : items.length === 0 ? (
                <p className="px-4 py-10 text-center text-xs text-muted">没有匹配的反馈记录</p>
              ) : (
                <ul className="divide-y divide-line/60">
                  {items.map((item) => {
                    const active = item.id === feedbackId;
                    const submitter = item.displayName ?? item.username;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => navigate(`/admin/feedback/${item.id}`)}
                          className={cn(
                            "block w-full px-3.5 py-3 text-left transition-colors hover:bg-subtle",
                            active && "bg-brandsoft/50",
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="flex min-w-0 flex-1 items-start gap-1.5">
                              {item.hasUnreadForAdmin ? (
                                <span
                                  aria-label="未读"
                                  className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-danger"
                                />
                              ) : null}
                              <span className="line-clamp-2 text-[13px] font-medium text-ink">
                                {item.title}
                              </span>
                            </span>
                            <span className="shrink-0 text-[11px] text-muted">
                              {formatClock(item.lastMessageAt)}
                            </span>
                          </div>
                          <p className="mt-1 truncate text-[11px] text-muted">
                            {submitter} (@{item.username}) · {item.messageCount} 条留言
                          </p>
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            <FeedbackStatusBadge status={item.status} />
                            <FeedbackCategoryBadge category={item.category} />
                            {item.attachmentCount > 0 ? (
                              <span className="ml-auto inline-flex items-center gap-0.5 text-[11px] text-muted">
                                <Paperclip className="h-3 w-3" />
                                {item.attachmentCount}
                              </span>
                            ) : null}
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {total > PAGE_SIZE ? (
              <div className="flex shrink-0 items-center justify-between border-t border-line px-3 py-2 text-xs text-muted">
                <span>
                  {offset + 1}–{Math.min(offset + PAGE_SIZE, total)} / {total}
                </span>
                <div className="flex gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  >
                    上一页
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={offset + PAGE_SIZE >= total}
                    onClick={() => setOffset(offset + PAGE_SIZE)}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            ) : null}
          </section>

          <section
            aria-label="反馈处理详情"
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas",
              !feedbackId && "hidden md:flex",
            )}
          >
            {!feedbackId ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-muted">
                <MessageSquareText className="h-10 w-10 text-muted/50" />
                <p className="text-sm font-medium text-ink">从左侧选择一条反馈进行回复与处理</p>
              </div>
            ) : detailQuery.isPending ? (
              <div className="flex flex-1 items-center justify-center">
                <PageSpinner label="正在加载反馈详情…" />
              </div>
            ) : detailQuery.isError || !activeDetail ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-danger">
                <p>{describeApiError(detailQuery.error, "无法加载该反馈")}</p>
                <Button variant="outline" size="sm" onClick={() => navigate("/admin/feedback")}>
                  返回列表
                </Button>
              </div>
            ) : (
              <>
                <header className="shrink-0 border-b border-line bg-surface px-5 py-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="md:hidden">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => navigate("/admin/feedback")}
                        >
                          返回列表
                        </Button>
                      </div>
                      <h2 className="break-words text-base font-semibold text-ink">
                        {activeDetail.title}
                      </h2>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                        <FeedbackStatusBadge status={activeDetail.status} />
                        <FeedbackCategoryBadge category={activeDetail.category} />
                        <span>
                          提交人：{activeDetail.displayName ?? activeDetail.username} (@
                          {activeDetail.username})
                        </span>
                        <span>· {formatDateTime(activeDetail.createdAt)}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <Select
                        value={activeDetail.status}
                        disabled={statusMutation.isPending}
                        onValueChange={(value) => statusMutation.mutate(value as FeedbackStatus)}
                      >
                        <SelectTrigger aria-label="更新状态" className="h-8 w-28 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {FEEDBACK_STATUSES.map((status) => (
                            <SelectItem key={status} value={status}>
                              {FEEDBACK_STATUS_LABELS[status]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="删除反馈"
                            className="h-8 w-8 text-muted hover:text-danger"
                            onClick={() => setConfirmDeleteOpen(true)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="bottom">删除反馈</TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                </header>

                <div className="min-h-0 flex-1 overflow-y-auto p-5">
                  <div className="mx-auto max-w-3xl">
                    <FeedbackThread messages={activeDetail.messages} isAdmin />
                  </div>
                </div>

                <div className="shrink-0 border-t border-line bg-surface px-5 py-3.5">
                  <div className="mx-auto max-w-3xl space-y-2.5">
                    <Textarea
                      rows={3}
                      maxLength={FEEDBACK_CONTENT_MAX_LENGTH}
                      value={replyContent}
                      onChange={(e) => setReplyContent(e.target.value)}
                      onKeyDown={(e) => {
                        if (
                          (e.metaKey || e.ctrlKey) &&
                          e.key === "Enter" &&
                          !e.nativeEvent.isComposing &&
                          canSendReply
                        ) {
                          e.preventDefault();
                          replyMutation.mutate();
                        }
                      }}
                      onPaste={(e) => {
                        const pasted = extractPastedFeedbackFiles(e);
                        if (pasted.length === 0) return;
                        e.preventDefault();
                        const result = validatePickedFeedbackFiles(replyFiles, pasted);
                        setReplyFiles(result.accepted);
                        setReplyError(result.error);
                      }}
                      placeholder="输入回复内容…（支持 Ctrl+V 粘贴截图）"
                      aria-label="管理员回复内容"
                      disabled={replyMutation.isPending}
                    />
                    {replyError ? (
                      <p className="text-xs text-danger" role="alert">
                        {replyError}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <FeedbackFilePicker
                        files={replyFiles}
                        onChange={setReplyFiles}
                        onError={setReplyError}
                        disabled={replyMutation.isPending}
                        compact
                      />
                      <div className="flex items-center gap-2">
                        <Select value={replyStatus} onValueChange={setReplyStatus}>
                          <SelectTrigger aria-label="回复后状态" className="h-8 w-36 text-xs">
                            <SelectValue placeholder="回复后状态" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="keep">自动/保持状态</SelectItem>
                            {FEEDBACK_STATUSES.map((status) => (
                              <SelectItem key={status} value={status}>
                                标记为{FEEDBACK_STATUS_LABELS[status]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button
                          size="sm"
                          className="gap-1.5"
                          disabled={!canSendReply}
                          onClick={() => replyMutation.mutate()}
                        >
                          <Send className="h-3.5 w-3.5" />
                          {replyMutation.isPending ? "发送中…" : "发送回复"}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      </div>

      {confirmDeleteOpen ? (
        <ConfirmDialog
          title="删除反馈"
          description="删除后将同步移除所有对话记录与附件文件，且无法恢复。确定继续吗？"
          confirmLabel="确认删除"
          variant="danger"
          pending={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate()}
          onCancel={() => setConfirmDeleteOpen(false)}
        />
      ) : null}
    </AdminShell>
  );
}
