import { Globe, RefreshCw } from "lucide-react";
import { cn } from "../../lib/cn";

/**
 * Preview surface.
 *
 * With no dev server wired yet, showing a labelled grey box would look broken.
 * Instead this renders a small CSS-only page skeleton that demonstrates the
 * frame (chrome / sidebar / card grid) at a glance, in product colors.
 */
export function PreviewPanel({ url }: { url?: string }) {
  if (url) {
    return (
      <iframe
        src={url}
        title="预览"
        className="h-full w-full border-0 bg-white"
        sandbox="allow-scripts allow-same-origin allow-forms"
      />
    );
  }

  const thumbs = [
    "bg-[var(--color-line-strong)]",
    "bg-[var(--color-line)]",
    "bg-[var(--color-elevated)]",
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-[var(--color-line)] px-2.5">
        <Globe size={16} strokeWidth={1.5} className="text-[var(--color-muted)]" />
        <span className="truncate text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
          未连接
        </span>
        <span className="ml-auto text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
          localhost 未启动
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {/* A miniature page frame, drawn with borders only. */}
        <div className="overflow-hidden rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)]">
          {/* fake browser chrome */}
          <div className="flex h-6 items-center gap-1 border-b border-[var(--color-line)] px-2">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-line-strong)]" />
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-line-strong)]" />
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-line-strong)]" />
            <span className="ml-2 h-3 flex-1 rounded-[var(--radius-tiny)] bg-[var(--color-line)]" />
          </div>

          <div className="flex">
            {/* fake sidebar */}
            <div className="w-[var(--sidebar-width)] shrink-0 space-y-1.5 border-r border-[var(--color-line)] p-2">
              <div className="h-2 w-10 rounded-[var(--radius-tiny)] bg-[var(--color-line-strong)]" />
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-1.5 rounded-[var(--radius-tiny)] bg-[var(--color-line)]"
                  style={{ width: `${56 - i * 8}%` }}
                />
              ))}
            </div>

            {/* fake content: heading + card grid */}
            <div className="min-w-0 flex-1 p-2.5">
              <div className="mb-2 h-2.5 w-[var(--empty-max)] rounded-[var(--radius-tiny)] bg-[var(--color-line-strong)]" />
              <div className="mb-2.5 h-1.5 w-[var(--transcript-max)] rounded-[var(--radius-tiny)] bg-[var(--color-line)]" />
              <div className="grid grid-cols-3 gap-1.5">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div
                    key={i}
                    className="overflow-hidden rounded-[var(--radius-tiny)] border border-[var(--color-line)]"
                  >
                    <div className={cn("aspect-video", thumbs[i % 3])} />
                    <div className="space-y-1 p-1">
                      <div className="h-1 w-full rounded-[var(--radius-tiny)] bg-[var(--color-line)]" />
                      <div className="h-1 w-2/3 rounded-[var(--radius-tiny)] bg-[var(--color-line)]" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <p className="m-0 mt-2.5 flex items-center gap-1.5 text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
          <RefreshCw size={12} strokeWidth={1.5} />
          启动工作区 dev server 后，这里会加载真实页面
        </p>
      </div>
    </div>
  );
}
