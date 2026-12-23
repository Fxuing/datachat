import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type TouchEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  ChevronRight,
  FileText,
  MessageSquare,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  deleteConversation,
  fetchMe,
  listConversations,
  listNotifications,
} from "../lib/api";
import { mobileQueryKeys } from "../lib/query";
import { cn } from "../lib/utils";
import { useBranding } from "./BrandingProvider";
import { Input } from "./ui/input";
import { Spinner } from "./ui/spinner";
import { useToast } from "./ui/toast";

const DRAWER_WIDTH = 288;
const EDGE_SWIPE_PX = 36;

interface MobileDrawerContextValue {
  isOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
}

const MobileDrawerContext = createContext<MobileDrawerContextValue>({
  isOpen: false,
  openDrawer: () => undefined,
  closeDrawer: () => undefined,
  toggleDrawer: () => undefined,
});

// eslint-disable-next-line react-refresh/only-export-components
export function useMobileDrawer(): MobileDrawerContextValue {
  return useContext(MobileDrawerContext);
}

function hasHorizontalScrollAncestor(target: EventTarget | null, boundary: HTMLElement | null): boolean {
  let node = target instanceof HTMLElement ? target : null;
  while (node && node !== boundary) {
    const style = window.getComputedStyle(node);
    const overflowX = style.overflowX;
    if (
      (overflowX === "auto" || overflowX === "scroll") &&
      node.scrollWidth > node.clientWidth + 2
    ) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

interface GestureState {
  active: boolean;
  locked: "horizontal" | "vertical" | null;
  startX: number;
  startY: number;
  startTime: number;
  startOffset: number;
  startedOpen: boolean;
}

/**
 * Doubao-style push-aside left sidebar shell. Supports right-swipe anywhere
 * (or left-edge swipe inside horizontally scrollable tables) to reveal
 * navigation, recent conversations, notifications, and profile.
 */
export function MobileDrawerShell() {
  const navigate = useNavigate();
  const location = useLocation();
  const { conversationId } = useParams<{ conversationId?: string }>();
  const queryClient = useQueryClient();
  const branding = useBranding();
  const { showToast } = useToast();

  const [isOpen, setIsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [dragOffset, setDragOffset] = useState<number | null>(null);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<GestureState>({
    active: false,
    locked: null,
    startX: 0,
    startY: 0,
    startTime: 0,
    startOffset: 0,
    startedOpen: false,
  });

  const openDrawer = useCallback(() => {
    setDragOffset(null);
    setIsOpen(true);
  }, []);

  const closeDrawer = useCallback(() => {
    setDragOffset(null);
    setIsOpen(false);
  }, []);

  const toggleDrawer = useCallback(() => {
    setDragOffset(null);
    setIsOpen((prev) => !prev);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeDrawer();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, closeDrawer]);

  const meQuery = useQuery({
    queryKey: mobileQueryKeys.me,
    queryFn: fetchMe,
    staleTime: 60_000,
  });

  const notificationsQuery = useQuery({
    queryKey: mobileQueryKeys.notifications,
    queryFn: listNotifications,
    staleTime: 60_000,
    retry: false,
  });

  const conversationsQuery = useQuery({
    queryKey: mobileQueryKeys.conversationList(searchText.trim()),
    queryFn: () => listConversations({ q: searchText.trim() || undefined }),
    staleTime: 15_000,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteConversation(id),
    onSuccess: (_, id) => {
      void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.conversations });
      if (conversationId === id) {
        navigate("/chat", { replace: true });
      }
      showToast("已删除会话", "success");
    },
    onError: () => showToast("删除失败", "error"),
  });

  const go = useCallback(
    (path: string) => {
      closeDrawer();
      navigate(path);
    },
    [closeDrawer, navigate],
  );

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 1) return;
    const touch = event.touches[0]!;
    const rect = shellRef.current?.getBoundingClientRect();
    const localX = touch.clientX - (rect?.left ?? 0);

    // Avoid hijacking horizontal scroll inside wide tables unless swiping from the left edge.
    if (
      !isOpen &&
      localX > EDGE_SWIPE_PX &&
      hasHorizontalScrollAncestor(event.target, shellRef.current)
    ) {
      gestureRef.current.active = false;
      return;
    }

    gestureRef.current = {
      active: true,
      locked: null,
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: Date.now(),
      startOffset: isOpen ? DRAWER_WIDTH : 0,
      startedOpen: isOpen,
    };
  };

  const handleTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g.active || event.touches.length !== 1) return;
    const touch = event.touches[0]!;
    const dx = touch.clientX - g.startX;
    const dy = touch.clientY - g.startY;

    if (!g.locked) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dy) > Math.abs(dx) * 0.9) {
        g.locked = "vertical";
        g.active = false;
        return;
      }
      // Opening requires rightward movement; closing requires leftward movement.
      if ((!g.startedOpen && dx <= 0) || (g.startedOpen && dx >= 0)) {
        g.active = false;
        return;
      }
      g.locked = "horizontal";
    }

    if (g.locked === "horizontal") {
      const next = Math.max(0, Math.min(DRAWER_WIDTH, g.startOffset + dx));
      setDragOffset(next);
    }
  };

  const handleTouchEnd = () => {
    const g = gestureRef.current;
    if (!g.active) {
      setDragOffset(null);
      return;
    }
    const elapsed = Math.max(1, Date.now() - g.startTime);
    const current = dragOffset ?? g.startOffset;
    const delta = current - g.startOffset;
    const velocity = delta / elapsed;

    let shouldOpen = g.startedOpen;
    if (!g.startedOpen) {
      shouldOpen = current > DRAWER_WIDTH * 0.28 || velocity > 0.35;
    } else {
      shouldOpen = !(current < DRAWER_WIDTH * 0.75 || velocity < -0.35);
    }

    g.active = false;
    g.locked = null;
    setDragOffset(null);
    setIsOpen(shouldOpen);
  };

  const currentOffset = dragOffset !== null ? dragOffset : isOpen ? DRAWER_WIDTH : 0;
  const isRevealed = currentOffset > 0;
  const isDragging = dragOffset !== null;

  const user = meQuery.data?.user;
  const displayName = user?.displayName || user?.username || "个人中心";
  const initial = (user?.displayName || user?.username || "D").slice(0, 1).toUpperCase();
  const unread = notificationsQuery.data?.unread ?? 0;

  const isNewChatActive = location.pathname === "/chat" && !conversationId;
  const isReportsActive = location.pathname.startsWith("/reports");
  const isProfileActive = location.pathname.startsWith("/me");

  const contextValue = useMemo<MobileDrawerContextValue>(
    () => ({ isOpen, openDrawer, closeDrawer, toggleDrawer }),
    [isOpen, openDrawer, closeDrawer, toggleDrawer],
  );

  return (
    <MobileDrawerContext.Provider value={contextValue}>
      <div
        ref={shellRef}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        className="relative flex h-full min-h-0 flex-1 overflow-hidden bg-surface"
      >
        {/* Left Navigation Drawer (sits beneath the pushed main pane) */}
        <aside
          aria-label="侧边导航"
          aria-hidden={!isRevealed}
          className="absolute inset-y-0 left-0 flex w-[288px] flex-col bg-surface pt-safe pb-safe"
        >
          {/* Brand row */}
          <div className="flex h-12 shrink-0 items-center justify-between px-4">
            <span className="text-[19px] font-bold tracking-tight text-ink">
              {branding.title}
            </span>
            <button
              type="button"
              aria-label={searchOpen ? "关闭搜索" : "搜索会话"}
              onClick={() => {
                setSearchOpen((prev) => {
                  if (prev) setSearchText("");
                  return !prev;
                });
              }}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-inksoft transition hover:bg-subtle active:bg-subtle"
            >
              {searchOpen ? <X className="h-4 w-4" /> : <Search className="h-4 w-4" />}
            </button>
          </div>

          {searchOpen ? (
            <div className="px-3 pb-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <Input
                  value={searchText}
                  onChange={(event) => setSearchText(event.target.value)}
                  placeholder="搜索最近对话…"
                  autoFocus
                  className="h-9 bg-subtle/70 pl-8 text-xs shadow-none"
                />
              </div>
            </div>
          ) : null}

          {/* Primary navigation items */}
          <nav className="shrink-0 space-y-0.5 px-2.5 pt-1 pb-2">
            <button
              type="button"
              onClick={() => go("/chat")}
              className={cn(
                "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[14px] transition active:bg-subtle",
                isNewChatActive
                  ? "bg-subtle font-semibold text-ink"
                  : "font-medium text-inksoft",
              )}
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brandsoft text-brandtext">
                <SquarePen className="h-4 w-4" />
              </span>
              <span>新对话</span>
            </button>

            <button
              type="button"
              onClick={() => go("/reports")}
              className={cn(
                "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[14px] transition active:bg-subtle",
                isReportsActive
                  ? "bg-subtle font-semibold text-ink"
                  : "font-medium text-inksoft",
              )}
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-subtle text-inksoft">
                <FileText className="h-4 w-4" />
              </span>
              <span>分析报告</span>
            </button>

            <button
              type="button"
              onClick={() => go("/me")}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-[14px] transition active:bg-subtle",
                isProfileActive
                  ? "bg-subtle font-semibold text-ink"
                  : "font-medium text-inksoft",
              )}
            >
              <span className="flex items-center gap-3">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-subtle text-inksoft">
                  <Bell className="h-4 w-4" />
                </span>
                <span>消息通知</span>
              </span>
              {unread > 0 ? (
                <span
                  aria-label={`${unread} 条未读通知`}
                  className="rounded-full bg-danger px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-white"
                >
                  {unread > 99 ? "99+" : unread}
                </span>
              ) : null}
            </button>
          </nav>

          {/* Divider + Recent conversations */}
          <div className="mx-4 my-1 border-t border-line" />
          <div className="px-4 pt-2 pb-1.5">
            <span className="section-label">最近</span>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2 space-y-0.5">
            {conversationsQuery.isPending ? (
              <div className="flex h-20 items-center justify-center">
                <Spinner className="h-4 w-4 text-brand" />
              </div>
            ) : (conversationsQuery.data?.items ?? []).length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted">
                {searchText.trim() ? "没有匹配的对话" : "暂无历史对话"}
              </p>
            ) : (
              (conversationsQuery.data?.items ?? []).map((conv) => {
                const active = conv.id === conversationId;
                return (
                  <div
                    key={conv.id}
                    className={cn(
                      "flex items-center gap-1 rounded-xl px-2 py-1.5 transition",
                      active ? "bg-brandsoft text-brandtext" : "text-inksoft active:bg-subtle",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => go(`/chat/${conv.id}`)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 py-1 text-left"
                    >
                      <span
                        className={cn(
                          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
                          active
                            ? "bg-brand/15 text-brandtext"
                            : "bg-subtle text-muted",
                        )}
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                      </span>
                      <span
                        className={cn(
                          "truncate text-[13.5px]",
                          active ? "font-semibold" : "font-normal",
                        )}
                      >
                        {conv.title || "新对话"}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label="删除会话"
                      onClick={() => deleteMutation.mutate(conv.id)}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted/80 transition active:bg-dangersoft active:text-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Bottom sticky user profile row */}
          <button
            type="button"
            onClick={() => go("/me")}
            className="flex shrink-0 items-center gap-3 border-t border-line px-4 py-3 text-left transition active:bg-subtle"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brandsoft text-[14px] font-semibold text-brandtext">
              {initial}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-semibold text-ink">
                {displayName}
              </span>
              {user?.username ? (
                <span className="block truncate text-[11px] text-muted">
                  @{user.username}
                </span>
              ) : null}
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
          </button>
        </aside>

        {/* Pushed-aside main content pane */}
        <div
          style={{
            transform: isRevealed ? `translateX(${currentOffset}px)` : undefined,
          }}
          className={cn(
            "relative z-10 flex h-full min-h-0 w-full flex-col bg-canvas will-change-transform",
            !isDragging &&
              "transition-[transform,border-radius,box-shadow] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
            isRevealed &&
              "overflow-hidden rounded-l-[24px] shadow-[-12px_0_36px_rgba(24,24,27,0.14)]",
          )}
        >
          <Outlet />

          {isOpen ? (
            <button
              type="button"
              aria-label="关闭侧边栏"
              onClick={closeDrawer}
              className="absolute inset-0 z-30 bg-ink/10"
            />
          ) : null}
        </div>
      </div>
    </MobileDrawerContext.Provider>
  );
}
