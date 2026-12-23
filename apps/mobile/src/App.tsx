import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useNavigate,
} from "react-router-dom";
import { fetchMe } from "./lib/api";
import { installUnauthorizedHandler, mobileQueryKeys, queryClient } from "./lib/query";
import { BrandingProvider } from "./components/BrandingProvider";
import { MobileDrawerShell } from "./components/MobileDrawerShell";
import { WatermarkOverlay } from "./components/WatermarkOverlay";
import { PageSpinner } from "./components/ui/spinner";
import { ToastProvider } from "./components/ui/toast";
import LoginPage from "./pages/LoginPage";

const ChatPage = lazy(() => import("./pages/ChatPage"));
const ReportsPage = lazy(() => import("./pages/ReportsPage"));
const ReportDetailPage = lazy(() => import("./pages/ReportDetailPage"));
const ProfilePage = lazy(() => import("./pages/ProfilePage"));

function MobileViewport({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-[100dvh] w-full bg-canvas sm:flex sm:items-center sm:justify-center sm:bg-subtle sm:p-4">
      <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-canvas sm:h-[min(860px,calc(100dvh-2rem))] sm:w-full sm:max-w-[430px] sm:rounded-[32px] sm:border sm:border-line sm:shadow-[0_24px_80px_rgba(24,24,27,0.14)]">
        {children}
      </div>
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const meQuery = useQuery({
    queryKey: mobileQueryKeys.me,
    queryFn: fetchMe,
    retry: false,
    staleTime: 60_000,
  });

  if (meQuery.isPending) {
    return <PageSpinner label="正在验证登录状态…" />;
  }
  if (meQuery.isError) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function AppRoutes() {
  const navigate = useNavigate();

  useEffect(
    () => installUnauthorizedHandler((path) => navigate(path, { replace: true })),
    [navigate],
  );

  return (
    <Suspense fallback={<PageSpinner />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          element={
            <RequireAuth>
              <MobileDrawerShell />
            </RequireAuth>
          }
        >
          <Route path="/chat" element={<ChatPage />} />
          <Route path="/chat/:conversationId" element={<ChatPage />} />
          <Route path="/reports" element={<ReportsPage />} />
          <Route path="/me" element={<ProfilePage />} />
        </Route>
        <Route
          path="/reports/:reportId"
          element={
            <RequireAuth>
              <ReportDetailPage />
            </RequireAuth>
          }
        />
        <Route path="*" element={<Navigate to="/chat" replace />} />
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrandingProvider>
        <MobileViewport>
          <ToastProvider>
            <BrowserRouter>
              <AppRoutes />
              <WatermarkOverlay />
            </BrowserRouter>
          </ToastProvider>
        </MobileViewport>
      </BrandingProvider>
    </QueryClientProvider>
  );
}
