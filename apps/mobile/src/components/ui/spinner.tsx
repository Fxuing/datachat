import { cn } from "../../lib/utils";

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent",
        className,
      )}
    />
  );
}

export function PageSpinner({ label = "正在加载…" }: { label?: string }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-canvas text-muted">
      <Spinner className="h-5 w-5 text-brand" />
      <span className="text-xs">{label}</span>
    </div>
  );
}
