import { useCallback, useEffect, useState } from "react";
import { Globe, RefreshCw } from "lucide-react";
import { IconButton } from "../../ui/primitives/IconButton";
import { EmptyState } from "../../ui/composites/EmptyState";

/**
 * Preview surface: probes common local dev-server ports and embeds the
 * first reachable one in an iframe. Probing uses `no-cors` — an opaque
 * response still proves something is listening, which is all we need;
 * the iframe itself then loads with its own policies.
 */

const PROBE_PORTS = [5173, 5174, 3000, 4173, 8080];

async function probePort(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, {
      mode: "no-cors",
      signal: AbortSignal.timeout(700),
    });
    return true;
  } catch {
    return false;
  }
}

export function PreviewPanel({ url: presetUrl }: { url?: string }) {
  const [url, setUrl] = useState<string | undefined>(presetUrl);
  const [probing, setProbing] = useState(!presetUrl);
  const [nonce, setNonce] = useState(0);

  const probe = useCallback(async () => {
    if (presetUrl) return;
    setProbing(true);
    for (const port of PROBE_PORTS) {
      if (await probePort(port)) {
        setUrl(`http://127.0.0.1:${port}/`);
        setProbing(false);
        return;
      }
    }
    setUrl(undefined);
    setProbing(false);
  }, [presetUrl]);

  useEffect(() => {
    void probe();
  }, [probe, nonce]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-[var(--color-line)] px-2.5">
        <Globe size={16} strokeWidth={1.5} className="text-[var(--color-muted)]" />
        <span className="truncate font-code text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
          {url ? url.replace(/^http:\/\//, "") : probing ? "检测中…" : "未连接"}
        </span>
        <IconButton
          label="重新检测"
          icon={RefreshCw}
          iconSize="sm"
          className="ml-auto"
          onClick={() => setNonce((n) => n + 1)}
        />
      </div>

      <div className="min-h-0 flex-1">
        {url ? (
          <iframe
            key={nonce}
            src={url}
            title="预览"
            className="h-full w-full border-0 bg-white"
            sandbox="allow-scripts allow-same-origin allow-forms"
          />
        ) : (
          <EmptyState
            icon={Globe}
            text={probing ? "正在检测本地开发服务器…" : "未检测到本地开发服务器（5173/3000 等常见端口）"}
            action={probing ? undefined : "重新检测"}
            onAction={() => setNonce((n) => n + 1)}
          />
        )}
      </div>
    </div>
  );
}
