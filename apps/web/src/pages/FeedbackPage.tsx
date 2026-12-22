import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_CONTENT_MAX_LENGTH,
  FEEDBACK_STATUSES,
  FEEDBACK_STATUS_LABELS,
  FEEDBACK_TITLE_MAX_LENGTH,
  type FeedbackCategory,
  type FeedbackStatus,
} from "@datachat/shared";
import { MessageSquareText, Paperclip, Plus, Search, Send } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { AppShell } from "../components/AppShell";
import { ConfirmDialog } from "../components/admin/ConfirmDialog";
import { ConversationSidebar } from "../components/chat/ConversationSidebar";
import {
  extractPastedFeedbackFiles,
  FeedbackFilePicker,
  validatePickedFeedbackFiles,
} from "../components/feedback/FeedbackFilePicker";
import {
  FeedbackCategoryBadge,
  FeedbackStatusBadge,
} from "../components/feedback/FeedbackMeta";
import { FeedbackThread } from "../components/feedback/FeedbackThread";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { PageSpinner } from "../components/ui/spinner";
import { Textarea } from "../components/ui/textarea";
import { useToast } from "../components/ui/toast";
import {
  createFeedback,
  fetchMe,
  getMyFeedback,
  listMyFeedback,
  replyMyFeedback,
} from "../lib/api";
import { describeApiError } from "../lib/errors";
import { queryKeys } from "../lib/query";
import { cn, formatClock, formatDateTime } from "../lib/utils";

const PAGE_SIZE = 20;

export default function FeedbackPage() {
  const { feedbackId } = useParams<{ feedbackId?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchInput, setSearchInput] = useState("");
  const [offset, setOffset] = useState(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [createCategory, setCreateCategory] = useState<FeedbackCategory>("bug");
  const [createTitle, setCreateTitle] = useState("");
  const [createContent, setCreateContent] = useState("");
  const [createFiles, setCreateFiles] = useState<File[]>([]);
  const [createError, setCreateError] = useState<string | null>(null);

  const [replyContent, setReplyContent] = useState("");
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [replyError, setReplyError] = useState<string | null>(null);

  const meQuery = useQuery({ queryKey: queryKeys.me, queryFn: fetchMe });

  const trimmedQuery = searchInput.trim();
  const filters = {
    ...(statusFilter !== "all" ? { status: statusFilter as FeedbackStatus } : {}),
    ...(trimmedQuery ? { q: trimmedQuery } : {}),
    limit: PAGE_SIZE,
    offset,
  };

  const listQuery = useQuery({
    queryKey: queryKeys.feedbackList(filters),
    queryFn: () => listMyFeedback(filters),
  });

  const detailQuery = useQuery({
    queryKey: queryKeys.feedbackDetail(feedbackId ?? ""),
    queryFn: () => getMyFeedback(feedbackId!),
    enabled: Boolean(feedbackId),
  });

  useEffect(() => {
    setReplyContent("");
    setReplyFiles([]);
    setReplyError(null);
  }, [feedbackId]);

  useEffect(() => {
    if (!detailQuery.isSuccess || !feedbackId) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.feedbackUnread });
    void queryClient.invalidateQueries({ queryKey: queryKeys.feedbackListAll });
  }, [detailQuery.isSuccess, detailQuery.dataUpdatedAt, feedbackId, queryClient]);

  const createMutation = useMutation({
    mutationFn: () =>
      createFeedback({
        category: createCategory,
        title: createTitle.trim(),
        content: createContent.trim(),
        files: createFiles,
      }),
    onSuccess: async (data) => {
      setCreateOpen(false);
      setCreateCategory("bug");
      setCreateTitle("");
      setCreateContent("");
      setCreateFiles([]);
      setCreateError(null);
      queryClient.setQueryData(queryKeys.feedbackDetail(data.feedback.id), {
        feedback: data.feedback,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.feedbackListAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.feedbackUnread }),
      ]);
      toast.success("反馈已提交，感谢您的意见");
      navigate(`/feedback/${data.feedback.id}`);
    },
    onError: (err) => setCreateError(describeApiError(err, "提交反馈失败")),
  });

  const replyMutation = useMutation({
    mutationFn: () =>
      replyMyFeedback(feedbackId!, {
        content: replyContent.trim(),
        files: replyFiles,
      }),
    onSuccess: async (data) => {
      setReplyContent("");
      setReplyFiles([]);
      setReplyError(null);
      queryClient.setQueryData(queryKeys.feedbackDetail(feedbackId!), { feedback: data.feedback });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.feedbackListAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.feedbackUnread }),
      ]);
      toast.success("补充留言已发送");
    },
    onError: (err) => setReplyError(describeApiError(err, "发送失败")),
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
  const activeDetail = detailQuery.data?.feedback ?? null;

  const isCreateDirty =
    createTitle.trim().length > 0 || createContent.trim().length > 0 || createFiles.length > 0;

  const resetCreateForm = () => {
    setCreateCategory("bug");
    setCreateTitle("");
    setCreateContent("");
    setCreateFiles([]);
    setCreateError(null);
  };

  const requestCloseCreate = () => {
    if (createMutation.isPending) return;
    if (isCreateDirty) {
      setDiscardConfirmOpen(true);
      return;
    }
    setCreateOpen(false);
    resetCreateForm();
  };

  const canSubmitCreate =
    createTitle.trim().length > 0 &&
    createContent.trim().length > 0 &&
    !createMutation.isPending;

  const canSubmitReply =
    Boolean(feedbackId) &&
    activeDetail?.status !== "closed" &&
    replyContent.trim().length > 0 &&
    !replyMutation.isPending;

  return (
    <AppShell
      user={meQuery.data.user}
      sidebar={<ConversationSidebar />}
      topbar={
        <div className="flex w-full items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <MessageSquareText className="h-4 w-4 shrink-0 text-brand" />
            <h1 className="truncate text-sm font-semibold text-ink">意见反馈</h1>
          </div>
          <Button
            size="sm"
            className="gap-1.5"
            onClick={() => {
              setCreateError(null);
              setCreateOpen(true);
            }}
          >
            <Plus className="h-4 w-4" />
            提交反馈
          </Button>
        </div>
      }
    >
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left: feedback list */}
        <section
          aria-label="我的反馈列表"
          className={cn(
            "flex min-h-0 w-full flex-col border-r border-line bg-surface md:w-80 md:shrink-0",
            feedbackId && "hidden md:flex",
          )}
        >
          <div className="shrink-0 space-y-2 border-b border-line p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  setOffset(0);
                }}
                placeholder="搜索反馈标题…"
                aria-label="搜索反馈标题"
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Select
              value={statusFilter}
              onValueChange={(value) => {
                setStatusFilter(value);
                setOffset(0);
              }}
            >
              <SelectTrigger aria-label="按状态筛选" className="h-8 text-xs">
                <SelectValue placeholder="全部状态" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部状态</SelectItem>
                {FEEDBACK_STATUSES.map((status) => (
                  <SelectItem key={status} value={status}>
                    {FEEDBACK_STATUS_LABELS[status]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {listQuery.isPending ? (
              <p className="px-4 py-8 text-center text-xs text-muted">加载中…</p>
            ) : listQuery.isError ? (
              <div className="space-y-2 px-4 py-8 text-center text-xs text-danger">
                <p>{describeApiError(listQuery.error, "反馈列表加载失败")}</p>
                <Button variant="outline" size="sm" onClick={() => void listQuery.refetch()}>
                  重试
                </Button>
              </div>
            ) : items.length === 0 ? (
              <div className="space-y-2 px-4 py-10 text-center">
                <p className="text-xs text-muted">暂无反馈记录</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setCreateError(null);
                    setCreateOpen(true);
                  }}
                >
                  提交第一条反馈
                </Button>
              </div>
            ) : (
              <ul className="divide-y divide-line/60">
                {items.map((item) => {
                  const active = item.id === feedbackId;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => navigate(`/feedback/${item.id}`)}
                        className={cn(
                          "block w-full px-3.5 py-3 text-left transition-colors hover:bg-subtle",
                          active && "bg-brandsoft/50",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="line-clamp-2 min-w-0 flex-1 text-[13px] font-medium text-ink">
                            {item.title}
                          </span>
                          <span className="shrink-0 text-[11px] text-muted">
                            {formatClock(item.lastMessageAt)}
                          </span>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <FeedbackStatusBadge status={item.status} />
                          <FeedbackCategoryBadge category={item.category} />
                          {item.hasUnreadReply ? (
                            <span className="inline-flex items-center rounded-full bg-danger px-1.5 py-0.5 text-[10px] font-semibold leading-none text-canvas">
                              有新回复
                            </span>
                          ) : null}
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

        {/* Right: detail & multi-turn thread */}
        <section
          aria-label="反馈详情"
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas",
            !feedbackId && "hidden md:flex",
          )}
        >
          {!feedbackId ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <MessageSquareText className="h-10 w-10 text-muted/50" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-ink">选择一条反馈查看进度</p>
                <p className="text-xs text-muted">
                  遇到问题、有功能建议或使用疑问，都可以随时提交并附带截图或日志。
                </p>
              </div>
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" />
                提交反馈
              </Button>
            </div>
          ) : detailQuery.isPending ? (
            <div className="flex flex-1 items-center justify-center">
              <PageSpinner label="正在加载反馈详情…" />
            </div>
          ) : detailQuery.isError || !activeDetail ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-danger">
              <p>{describeApiError(detailQuery.error, "无法加载该反馈")}</p>
              <Button variant="outline" size="sm" onClick={() => navigate("/feedback")}>
                返回列表
              </Button>
            </div>
          ) : (
            <>
              <header className="shrink-0 border-b border-line bg-surface px-5 py-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center gap-2 md:hidden">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() => navigate("/feedback")}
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
                      <span>提交于 {formatDateTime(activeDetail.createdAt)}</span>
                      <span>· {activeDetail.messageCount} 条留言</span>
                    </div>
                  </div>
                </div>
              </header>

              <div className="min-h-0 flex-1 overflow-y-auto p-5">
                <div className="mx-auto max-w-3xl">
                  <FeedbackThread messages={activeDetail.messages} />
                </div>
              </div>

              <div className="shrink-0 border-t border-line bg-surface px-5 py-3.5">
                <div className="mx-auto max-w-3xl space-y-2.5">
                  {activeDetail.status === "closed" ? (
                    <p className="rounded-lg border border-line bg-subtle/60 px-3 py-2 text-xs text-muted">
                      该反馈已关闭，如需继续沟通请提交新的反馈。
                    </p>
                  ) : (
                    <>
                      {activeDetail.status === "resolved" ? (
                        <p className="text-[11px] text-muted">
                          此反馈已标记为「已解决」，发送补充留言后将自动重新打开为「待处理」。
                        </p>
                      ) : null}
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
                            canSubmitReply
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
                        placeholder="继续补充说明或回复管理员…（支持 Ctrl+V 粘贴截图）"
                        aria-label="补充留言"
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
                        <Button
                          size="sm"
                          className="gap-1.5"
                          disabled={!canSubmitReply}
                          onClick={() => replyMutation.mutate()}
                        >
                          <Send className="h-3.5 w-3.5" />
                          {replyMutation.isPending ? "发送中…" : "发送留言"}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Create feedback dialog */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (open) {
            setCreateError(null);
            setCreateOpen(true);
          } else {
            requestCloseCreate();
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>提交意见反馈</DialogTitle>
            <DialogDescription>
              请描述您遇到的问题或建议，支持附带截图与日志文件，管理员会尽快回复。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="feedback-category" className="text-xs font-medium text-ink">
                反馈分类
              </label>
              <Select
                value={createCategory}
                onValueChange={(value) => setCreateCategory(value as FeedbackCategory)}
              >
                <SelectTrigger id="feedback-category" aria-label="反馈分类">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FEEDBACK_CATEGORIES.map((category) => (
                    <SelectItem key={category} value={category}>
                      {FEEDBACK_CATEGORY_LABELS[category]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="feedback-title" className="text-xs font-medium text-ink">
                标题
              </label>
              <Input
                id="feedback-title"
                autoFocus
                maxLength={FEEDBACK_TITLE_MAX_LENGTH}
                value={createTitle}
                onChange={(e) => setCreateTitle(e.target.value)}
                placeholder="简要概括问题或建议"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="feedback-content" className="text-xs font-medium text-ink">
                详细描述
              </label>
              <Textarea
                id="feedback-content"
                rows={5}
                maxLength={FEEDBACK_CONTENT_MAX_LENGTH}
                value={createContent}
                onChange={(e) => setCreateContent(e.target.value)}
                onPaste={(e) => {
                  const pasted = extractPastedFeedbackFiles(e);
                  if (pasted.length === 0) return;
                  e.preventDefault();
                  const result = validatePickedFeedbackFiles(createFiles, pasted);
                  setCreateFiles(result.accepted);
                  setCreateError(result.error);
                }}
                placeholder="请说明操作步骤、预期结果与实际表现…（支持直接粘贴截图）"
              />
            </div>

            <FeedbackFilePicker
              files={createFiles}
              onChange={setCreateFiles}
              onError={setCreateError}
              disabled={createMutation.isPending}
            />

            {createError ? (
              <p className="text-xs text-danger" role="alert">
                {createError}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={createMutation.isPending}
              onClick={requestCloseCreate}
            >
              取消
            </Button>
            <Button disabled={!canSubmitCreate} onClick={() => createMutation.mutate()}>
              {createMutation.isPending ? "提交中…" : "提交反馈"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {discardConfirmOpen ? (
        <ConfirmDialog
          title="放弃未保存的反馈内容？"
          description="当前已填写的标题、描述或附件将被清空，无法恢复。"
          confirmLabel="放弃并关闭"
          cancelLabel="继续编辑"
          variant="danger"
          onConfirm={() => {
            setDiscardConfirmOpen(false);
            setCreateOpen(false);
            resetCreateForm();
          }}
          onCancel={() => setDiscardConfirmOpen(false)}
        />
      ) : null}
    </AppShell>
  );
}
