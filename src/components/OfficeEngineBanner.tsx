import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Download, Loader2, Sparkles, X } from "lucide-react";

interface EngineProgressPayload {
  stage: string;
  percent: number;
  message: string;
}

interface OfficeEngineBannerProps {
  isFullscreen?: boolean;
  onEngineInstalled: () => void;
  onDismiss: () => void;
}

export function OfficeEngineBanner({
  isFullscreen = false,
  onEngineInstalled,
  onDismiss,
}: OfficeEngineBannerProps) {
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<EngineProgressPayload>({
    stage: "idle",
    percent: 0,
    message: "",
  });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<EngineProgressPayload>("office-engine-progress", (event) => {
      setProgress(event.payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const handleInstall = async () => {
    if (installing) return;
    setInstalling(true);
    setError(null);
    setProgress({
      stage: "resolving",
      percent: 2,
      message: "Preparing Print Layout engine...",
    });
    try {
      await invoke("install_office_engine");
      onEngineInstalled();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setInstalling(false);
    }
  };

  return (
    <div
      className={`pointer-events-none fixed left-1/2 z-40 -translate-x-1/2 ${
        isFullscreen ? "top-3" : "top-12"
      }`}
    >
      <div className="pointer-events-auto flex min-w-[340px] max-w-[90vw] flex-col gap-1.5 rounded-2xl border border-white/15 bg-zinc-900/85 px-3.5 py-2 shadow-2xl backdrop-blur-xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-zinc-200">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <span>
              {installing
                ? progress.message || "Enabling Office Engine..."
                : "Exact Print Layout available — Enable Office Engine"}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {!installing && (
              <button
                type="button"
                onClick={handleInstall}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500/25 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/35"
              >
                <Download className="h-3 w-3" />
                Download &amp; Enable
              </button>
            )}
            {installing && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium tabular-nums text-sky-300">
                <Loader2 className="h-3 w-3 animate-spin" />
                {progress.percent}%
              </span>
            )}
            {!installing && (
              <button
                type="button"
                onClick={onDismiss}
                title="Dismiss"
                className="rounded-lg p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {installing && (
          <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
            <div
              style={{ width: `${Math.max(3, Math.min(100, progress.percent))}%` }}
              className="h-full rounded-full bg-sky-400 transition-all duration-300"
            />
          </div>
        )}

        {error && (
          <p className="text-[11px] text-rose-300">{error}</p>
        )}
      </div>
    </div>
  );
}
