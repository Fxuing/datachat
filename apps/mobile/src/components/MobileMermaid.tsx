import { useEffect, useId, useState } from "react";
import { cn } from "../lib/utils";

let mermaidPromise: Promise<typeof import("mermaid").default> | null = null;

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => {
      const mermaid = mod.default;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "default",
      });
      return mermaid;
    });
  }
  return mermaidPromise;
}

export function MobileMermaid({
  source,
  className,
}: {
  source: string;
  className?: string;
}) {
  const rawId = useId();
  const safeId = `dc-mermaid-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    setSvg(null);

    void loadMermaid()
      .then((mermaid) => mermaid.render(safeId, source.trim()))
      .then((result) => {
        if (!cancelled) setSvg(result.svg);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [safeId, source]);

  if (failed) {
    return (
      <pre className={cn("overflow-x-auto rounded-xl bg-slate-50 p-3 text-xs text-slate-600", className)}>
        <code>{source}</code>
      </pre>
    );
  }

  if (!svg) {
    return (
      <div
        className={cn(
          "flex h-28 items-center justify-center rounded-xl bg-slate-50 text-xs text-muted",
          className,
        )}
      >
        正在渲染示意图…
      </div>
    );
  }

  return (
    <div
      className={cn("overflow-x-auto [&_svg]:mx-auto [&_svg]:max-w-full", className)}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
