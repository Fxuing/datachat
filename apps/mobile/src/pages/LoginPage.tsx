import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Eye,
  EyeOff,
  Keyboard,
  Lock,
  Settings2,
  ShieldCheck,
  User,
  X,
} from "lucide-react";
import type { RunStreamTransport } from "@datachat/client-core";
import { describeApiError, fetchMe, login } from "../lib/api";
import {
  getExternalSsoProvider,
  getServerBaseUrl,
  getStreamTransport,
  getStreamTransportLabel,
  setAccessToken,
  setServerBaseUrl,
  setStreamTransport,
} from "../lib/platform";
import { mobileQueryKeys } from "../lib/query";
import { cn } from "../lib/utils";
import { useBranding } from "../components/BrandingProvider";
import { BottomSheet } from "../components/ui/bottom-sheet";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Spinner } from "../components/ui/spinner";
import { useToast } from "../components/ui/toast";

const TRANSPORT_OPTIONS: Array<{
  value: RunStreamTransport;
  title: string;
  desc: string;
}> = [
  { value: "auto", title: "自动（推荐）", desc: "优先 SSE 流式输出，网关异常时自动降级轮询" },
  { value: "sse", title: "仅 SSE 流式", desc: "始终使用长连接流式接收回答" },
  { value: "poll", title: "仅轮询模式", desc: "适配缓冲或拦截长连接的移动警务/专网网关" },
];

export default function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const branding = useBranding();
  const { showToast } = useToast();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [ssoPending, setSsoPending] = useState(false);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [serverUrlDraft, setServerUrlDraft] = useState(() => getServerBaseUrl());
  const [transportDraft, setTransportDraft] = useState<RunStreamTransport>(() =>
    getStreamTransport(),
  );

  const ssoProvider = getExternalSsoProvider();

  const loginMutation = useMutation({
    mutationFn: () => login({ username: username.trim(), password }),
    onSuccess: async () => {
      setErrorMessage(null);
      await queryClient.prefetchQuery({
        queryKey: mobileQueryKeys.me,
        queryFn: fetchMe,
      });
      await queryClient.invalidateQueries({ queryKey: mobileQueryKeys.branding });
      navigate("/chat", { replace: true });
    },
    onError: (err) => {
      setErrorMessage(describeApiError(err, "登录失败，请检查用户名和密码"));
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setErrorMessage("请输入用户名和密码");
      return;
    }
    setErrorMessage(null);
    loginMutation.mutate();
  };

  const handleSsoLogin = async () => {
    if (!ssoProvider || ssoPending) return;
    setSsoPending(true);
    setErrorMessage(null);
    try {
      const token = await ssoProvider.run();
      if (!token) {
        setErrorMessage("未获取到统一认证凭据，请使用账号密码登录");
        return;
      }
      setAccessToken(token);
      await queryClient.fetchQuery({
        queryKey: mobileQueryKeys.me,
        queryFn: fetchMe,
      });
      navigate("/chat", { replace: true });
    } catch (err) {
      setErrorMessage(describeApiError(err, "统一认证登录失败，请重试"));
    } finally {
      setSsoPending(false);
    }
  };

  const handleSaveSettings = () => {
    const trimmed = serverUrlDraft.trim();
    if (trimmed && !/^https?:\/\//i.test(trimmed)) {
      showToast("服务地址需以 http:// 或 https:// 开头", "error");
      return;
    }
    setServerBaseUrl(trimmed);
    setStreamTransport(transportDraft);
    setSettingsOpen(false);
    void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.branding });
    showToast("连接设置已保存", "success");
  };

  const currentUrl = getServerBaseUrl();

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-y-auto overflow-x-hidden bg-[#DCE9FF]">
      {/* Dedicated standalone vertical mobile background (offline local asset) */}
      <img
        src="/login-bg-mobile.webp"
        alt=""
        aria-hidden="true"
        draggable={false}
        className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover object-right-top"
      />

        {/* Top brand bar */}
        <header className="relative z-10 pt-safe">
          <div className="flex items-center justify-between px-6 pt-6">
            <div className="flex items-center gap-2.5">
              <img
                src={branding.iconUrl}
                alt={branding.title}
                className="h-9 w-9 rounded-[11px] shadow-[0_6px_16px_rgba(37,99,235,0.45)]"
              />
              <span className="text-[18px] font-bold tracking-tight text-white drop-shadow-[0_1px_6px_rgba(4,12,40,0.3)]">
                {branding.title}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setServerUrlDraft(getServerBaseUrl());
                setTransportDraft(getStreamTransport());
                setSettingsOpen(true);
              }}
              aria-label="连接设置"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/80 backdrop-blur-sm transition active:bg-white/20"
            >
              <Settings2 className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Hero headline + large overlapping hologram console */}
        <section className="relative z-10 px-6 pt-5">
          <div className="relative z-10 max-w-[82%]">
            <h1 className="origin-left -skew-x-[8deg] text-[30px] font-extrabold leading-[1.25] tracking-[0.02em] text-white drop-shadow-[0_2px_12px_rgba(4,12,40,0.35)]">
              <span className="block">用自然语言</span>
              <span className="block">
                探索
                <span className="bg-gradient-to-r from-[#58E0FF] via-[#75CEFF] to-[#A5B4FC] bg-clip-text text-transparent">
                  数据
                </span>
                的无限可能
              </span>
            </h1>
            <p className="mt-2.5 text-[12.5px] leading-[1.65] text-[#DCE8FF]/85">
              让数据开口说话，让洞察触手可及，
              <br />
              开启你的智能数据分析之旅。
            </p>
            <div className="mt-3 h-[3.5px] w-10 rounded-full bg-gradient-to-r from-[#38D6FF] via-[#60A5FA] to-[#818CF8]" />
          </div>

          <div className="pointer-events-none relative -mt-3 mb-2 -mr-2 flex justify-end">
            <img
              src="/login-hologram.svg"
              alt=""
              aria-hidden="true"
              draggable={false}
              className="h-auto w-[74%] max-w-[285px] select-none drop-shadow-[0_12px_28px_rgba(14,165,233,0.42)]"
            />
          </div>
        </section>

        {/* Floating frosted login card */}
        <main className="relative z-20 mx-3.5 mt-4 mb-8 pb-safe">
          <div className="relative overflow-hidden rounded-[30px] border border-white/90 bg-gradient-to-b from-white/95 via-white/92 to-[#F4F8FF]/82 px-6 pt-6 pb-6 shadow-[0_18px_46px_-14px_rgba(37,99,235,0.22),0_4px_14px_rgba(15,23,42,0.06)] backdrop-blur-xl">
            <div className="flex flex-col items-center text-center">
              <img
                src={branding.iconUrl}
                alt={branding.title}
                className="h-[54px] w-[54px] rounded-[15px] shadow-[0_10px_24px_-6px_rgba(59,130,246,0.52)]"
              />
              <h2 className="mt-2.5 text-[23px] font-extrabold tracking-tight text-[#0F172A]">
                {branding.title}
              </h2>
              <p className="mt-0.5 text-[13.5px] text-slate-500">开启你的数据分析之旅</p>
            </div>

            <form onSubmit={handleSubmit} className="mt-5 space-y-3.5" noValidate>
              <div className="relative">
                <User
                  aria-hidden="true"
                  className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-slate-400"
                />
                <Input
                  type="text"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="请输入用户名"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  className="h-12 rounded-[14px] border-slate-200/90 bg-[#F7F9FD] pl-11 pr-10 text-[14.5px]"
                />
                {username ? (
                  <button
                    type="button"
                    aria-label="清空用户名"
                    onClick={() => setUsername("")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1 text-slate-400 active:bg-slate-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                ) : (
                  <Keyboard
                    aria-hidden="true"
                    className="pointer-events-none absolute right-3.5 top-1/2 h-[17px] w-[17px] -translate-y-1/2 text-slate-300"
                  />
                )}
              </div>

              <div className="relative">
                <Lock
                  aria-hidden="true"
                  className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-slate-400"
                />
                <Input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="请输入密码"
                  autoComplete="current-password"
                  className="h-12 rounded-[14px] border-slate-200/90 bg-[#F7F9FD] pl-11 pr-11 text-[14.5px]"
                />
                <button
                  type="button"
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1 text-slate-400 active:bg-slate-200"
                >
                  {showPassword ? (
                    <Eye className="h-[18px] w-[18px]" />
                  ) : (
                    <EyeOff className="h-[18px] w-[18px]" />
                  )}
                </button>
              </div>

              {errorMessage ? (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200/80 bg-red-50 px-3.5 py-2.5 text-xs leading-relaxed text-red-600"
                >
                  {errorMessage}
                </div>
              ) : null}

              <Button
                type="submit"
                size="lg"
                disabled={loginMutation.isPending}
                className="mt-4 h-12 w-full rounded-[14px] bg-gradient-to-r from-[#0066FF] via-[#3A5BFF] to-[#7455F7] text-[15.5px] font-semibold tracking-wide text-white shadow-[0_10px_24px_-6px_rgba(37,99,235,0.55)]"
              >
                {loginMutation.isPending ? (
                  <>
                    <Spinner className="h-4 w-4 text-white" />
                    <span>登录中…</span>
                  </>
                ) : (
                  <>
                    <span>登录</span>
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </Button>
            </form>

            {ssoProvider ? (
              <div className="mt-5">
                <div className="flex items-center gap-3">
                  <span className="h-px flex-1 bg-slate-200/90" />
                  <span className="text-[12px] text-slate-400">或使用其他方式登录</span>
                  <span className="h-px flex-1 bg-slate-200/90" />
                </div>
                <div className="mt-3.5 flex justify-center">
                  <button
                    type="button"
                    disabled={ssoPending}
                    onClick={() => void handleSsoLogin()}
                    aria-label={ssoProvider.label}
                    className="flex h-11 min-w-[44px] items-center justify-center gap-2 rounded-full border border-slate-200 bg-white px-4 text-xs font-medium text-slate-600 shadow-sm active:bg-slate-50 disabled:opacity-60"
                  >
                    {ssoPending ? (
                      <Spinner className="h-4 w-4 text-brand" />
                    ) : (
                      <ShieldCheck className="h-4 w-4 text-brand" />
                    )}
                    <span>{ssoProvider.label}</span>
                  </button>
                </div>
              </div>
            ) : null}

            <div className="mt-5 flex flex-col items-center gap-1 text-center">
              <div className="inline-flex items-center gap-1.5 text-[12px] text-[#7B8BA5]">
                <ShieldCheck className="h-3.5 w-3.5 fill-[#4C82F7] text-white" />
                <span>数据安全 · 专业可靠</span>
              </div>
              {currentUrl ? (
                <p className="max-w-full truncate text-[11px] text-slate-400">
                  当前服务：{currentUrl}
                </p>
              ) : null}
            </div>
          </div>
        </main>

      <BottomSheet
        open={settingsOpen}
        title="连接设置"
        description="用于 APK / 跨域部署指定服务地址，或切换受限网关兼容模式"
        onClose={() => setSettingsOpen(false)}
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="mobile-server-url" className="block text-xs font-medium text-inksoft">
              服务地址（同源 H5 请留空）
            </label>
            <Input
              id="mobile-server-url"
              type="url"
              value={serverUrlDraft}
              onChange={(event) => setServerUrlDraft(event.target.value)}
              placeholder="例如 https://data.example.com"
              className="mt-1.5"
            />
          </div>

          <div>
            <span className="block text-xs font-medium text-inksoft">消息传输方式</span>
            <p className="mt-0.5 text-[11px] text-muted">
              当前：{getStreamTransportLabel(transportDraft)}
            </p>
            <div className="mt-2 space-y-2">
              {TRANSPORT_OPTIONS.map((option) => {
                const selected = transportDraft === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setTransportDraft(option.value)}
                    className={cn(
                      "w-full rounded-2xl border px-3.5 py-2.5 text-left transition",
                      selected
                        ? "border-blue-500 bg-blue-50/70"
                        : "border-slate-200 bg-slate-50/60",
                    )}
                  >
                    <div className="text-[13px] font-medium text-ink">{option.title}</div>
                    <div className="mt-0.5 text-[11px] text-muted">{option.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex gap-2.5 pt-1">
            <Button
              variant="secondary"
              className="flex-1"
              onClick={() => setSettingsOpen(false)}
            >
              取消
            </Button>
            <Button className="flex-1" onClick={handleSaveSettings}>
              保存设置
            </Button>
          </div>
        </div>
      </BottomSheet>
    </div>
  );
}
