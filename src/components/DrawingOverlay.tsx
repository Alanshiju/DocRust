import { useCallback, useEffect, useRef, useState } from "react";
import {
  Eraser,
  Highlighter,
  Pen,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import type { DrawStroke, DrawTool } from "../types/tab";

interface DrawingOverlayProps {
  drawMode: boolean;
  isFullscreen: boolean;
  zoom: number;
  strokes: DrawStroke[];
  onStrokesChange: (strokes: DrawStroke[]) => void;
  strokeSize: number;
  onStrokeSizeChange: (size: number) => void;
  activeTool: DrawTool;
  onActiveToolChange: (tool: DrawTool) => void;
  color: string;
  onColorChange: (color: string) => void;
  laserDurationSec: number;
  onLaserDurationSecChange: (sec: number) => void;
  sizeIndicator: string | null;
}

const COLORS = [
  { name: "Red", value: "#ef4444" },
  { name: "Yellow", value: "#facc15" },
  { name: "Cyan", value: "#22d3ee" },
  { name: "Green", value: "#4ade80" },
  { name: "White", value: "#ffffff" },
];

const SIZES = [
  { label: "Thin", value: 2.5 },
  { label: "Medium", value: 5 },
  { label: "Thick", value: 10 },
];

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return `rgba(239, 68, 68, ${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Viewport HUD overlay for Draw Mode: floating tool pill + solid cursor brush-size dot.
 * Ink strokes themselves are rendered inside each viewer's <DocumentInkLayer /> SVG.
 */
export function DrawingOverlay({
  drawMode,
  isFullscreen,
  zoom,
  strokes,
  onStrokesChange,
  strokeSize,
  onStrokeSizeChange,
  activeTool,
  onActiveToolChange,
  color,
  onColorChange,
  laserDurationSec,
  onLaserDurationSecChange,
  sizeIndicator,
}: DrawingOverlayProps) {
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(
    null
  );
  const [previewVisible, setPreviewVisible] = useState(false);

  const previewTimerRef = useRef<number | null>(null);
  const prevStrokeSizeRef = useRef<number>(strokeSize);
  const wasDrawModeRef = useRef<boolean>(drawMode);
  const strokesRef = useRef(strokes);
  const onStrokesChangeRef = useRef(onStrokesChange);

  useEffect(() => {
    strokesRef.current = strokes;
  }, [strokes]);

  useEffect(() => {
    onStrokesChangeRef.current = onStrokesChange;
  }, [onStrokesChange]);

  useEffect(() => {
    return () => {
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
      }
    };
  }, []);

  // Track cursor coordinates while Draw Mode is active so the solid dot centers on the cursor
  useEffect(() => {
    if (!drawMode) {
      setPreviewVisible(false);
      wasDrawModeRef.current = false;
      return;
    }

    const updateCursor = (e: MouseEvent) => {
      if (e.clientX > 0 || e.clientY > 0) {
        setCursorPos({ x: e.clientX, y: e.clientY });
      }
    };

    window.addEventListener("mousemove", updateCursor, { passive: true });
    window.addEventListener("pointermove", updateCursor, { passive: true });
    window.addEventListener("wheel", updateCursor, { passive: true });
    return () => {
      window.removeEventListener("mousemove", updateCursor);
      window.removeEventListener("pointermove", updateCursor);
      window.removeEventListener("wheel", updateCursor);
    };
  }, [drawMode]);

  // Show solid brush-size preview dot for 900ms whenever strokeSize changes in Draw Mode
  useEffect(() => {
    const sizeChanged = Math.abs(prevStrokeSizeRef.current - strokeSize) > 0.01;
    prevStrokeSizeRef.current = strokeSize;

    if (!drawMode) {
      wasDrawModeRef.current = false;
      return;
    }
    if (!wasDrawModeRef.current) {
      wasDrawModeRef.current = true;
      return;
    }
    if (!sizeChanged) return;

    setCursorPos((prev) =>
      prev ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 }
    );
    setPreviewVisible(true);
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
    }
    previewTimerRef.current = window.setTimeout(() => {
      previewTimerRef.current = null;
      setPreviewVisible(false);
    }, 900);
  }, [strokeSize, drawMode]);

  const handleUndo = useCallback(() => {
    if (strokesRef.current.length === 0) return;
    onStrokesChangeRef.current(strokesRef.current.slice(0, -1));
  }, []);

  const handleClearAll = useCallback(() => {
    onStrokesChangeRef.current([]);
  }, []);

  // Keyboard shortcuts while Draw Mode is active: Ctrl+Z (Undo), C (Clear All)
  useEffect(() => {
    if (!drawMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        handleUndo();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        handleClearAll();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawMode, handleUndo, handleClearAll]);

  const dotDiameter = Math.max(
    4,
    strokeSize *
      (activeTool === "highlighter"
        ? 3.2
        : activeTool === "eraser"
          ? 3.5
          : 1) *
      (zoom || 1)
  );

  return (
    <>
      {/* Floating Glassmorphic Drawing Toolbar (only visible when Draw Mode is ON) */}
      {drawMode && (
        <div
          className={`pointer-events-none fixed left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2 ${
            isFullscreen ? "top-14" : "top-20"
          }`}
        >
          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/10 bg-zinc-900/85 px-2.5 py-1.5 shadow-2xl backdrop-blur-xl">
            <button
              type="button"
              onClick={() => onActiveToolChange("pen")}
              title="Pen"
              className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors ${
                activeTool === "pen"
                  ? "bg-white/15 text-white"
                  : "text-zinc-300 hover:bg-white/10"
              }`}
            >
              <Pen className="h-3.5 w-3.5" />
              Pen
            </button>
            <button
              type="button"
              onClick={() => onActiveToolChange("highlighter")}
              title="Highlighter"
              className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors ${
                activeTool === "highlighter"
                  ? "bg-amber-500/25 text-amber-300"
                  : "text-zinc-300 hover:bg-white/10"
              }`}
            >
              <Highlighter className="h-3.5 w-3.5" />
              Highlight
            </button>
            <button
              type="button"
              onClick={() => onActiveToolChange("laser")}
              title={`Laser Pointer (fades in ${laserDurationSec.toFixed(1)}s)`}
              className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors ${
                activeTool === "laser"
                  ? "bg-rose-500/25 text-rose-300"
                  : "text-zinc-300 hover:bg-white/10"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Laser
            </button>
            <button
              type="button"
              onClick={() => onActiveToolChange("eraser")}
              title="Eraser"
              className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors ${
                activeTool === "eraser"
                  ? "bg-white/15 text-white"
                  : "text-zinc-300 hover:bg-white/10"
              }`}
            >
              <Eraser className="h-3.5 w-3.5" />
              Eraser
            </button>

            {/* Quick Color Swatches */}
            <div className="flex items-center gap-1 border-l border-white/10 pl-2">
              {COLORS.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => onColorChange(c.value)}
                  title={c.name}
                  style={{ backgroundColor: c.value }}
                  className={`h-4 w-4 rounded-full border transition-transform ${
                    color === c.value
                      ? "scale-115 border-sky-400 ring-1 ring-sky-400"
                      : "border-white/25"
                  }`}
                />
              ))}
            </div>

            {/* 3 Stroke Size Presets + live size readout */}
            <div className="flex items-center gap-1 border-l border-white/10 pl-2">
              {SIZES.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => onStrokeSizeChange(s.value)}
                  title={`${s.label} stroke`}
                  className={`flex h-6 w-6 items-center justify-center rounded-lg transition-colors ${
                    Math.abs(strokeSize - s.value) < 0.75
                      ? "bg-white/15 text-white"
                      : "text-zinc-400 hover:bg-white/10"
                  }`}
                >
                  <span
                    style={{
                      width: Math.max(3, s.value + 1),
                      height: Math.max(3, s.value + 1),
                    }}
                    className="rounded-full bg-current"
                  />
                </button>
              ))}
              <span className="ml-0.5 min-w-[30px] text-center text-[10px] font-medium tabular-nums text-zinc-400">
                {strokeSize.toFixed(1).replace(/\.0$/, "")}px
              </span>
            </div>

            {/* Laser Duration Slider (only shown when Laser is selected) */}
            {activeTool === "laser" && (
              <div className="flex items-center gap-1.5 border-l border-white/10 pl-2">
                <span className="text-[10px] font-medium text-zinc-400">
                  Fade
                </span>
                <input
                  type="range"
                  min={1}
                  max={8}
                  step={0.5}
                  value={laserDurationSec}
                  onChange={(e) =>
                    onLaserDurationSecChange(Number(e.target.value))
                  }
                  title={`Laser duration: ${laserDurationSec.toFixed(1)}s`}
                  className="h-1 w-16 cursor-pointer accent-rose-400"
                />
                <span className="min-w-[28px] text-right text-[10px] font-medium tabular-nums text-rose-300">
                  {laserDurationSec.toFixed(1)}s
                </span>
              </div>
            )}

            {/* Undo & Clear All */}
            <div className="flex items-center gap-1 border-l border-white/10 pl-2">
              <button
                type="button"
                onClick={handleUndo}
                disabled={strokes.length === 0}
                title="Undo (Ctrl+Z)"
                className="rounded-xl p-1.5 text-zinc-300 transition-colors hover:bg-white/10 disabled:opacity-35"
              >
                <Undo2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleClearAll}
                disabled={strokes.length === 0}
                title="Clear All (C)"
                className="rounded-xl p-1.5 text-zinc-300 transition-colors hover:bg-red-500/20 hover:text-red-300 disabled:opacity-35"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {sizeIndicator && (
            <div className="rounded-full border border-white/10 bg-zinc-900/85 px-3 py-1 text-[11px] font-medium text-zinc-200 shadow-lg backdrop-blur-xl">
              {sizeIndicator}
            </div>
          )}
        </div>
      )}

      {/* Live Solid Color-Matched Brush Size Preview Dot Centered on Cursor */}
      {drawMode && previewVisible && cursorPos && (
        <div
          style={{
            left: cursorPos.x,
            top: cursorPos.y,
            width: dotDiameter,
            height: dotDiameter,
            transform: "translate(-50%, -50%)",
            backgroundColor:
              activeTool === "eraser"
                ? "rgba(244, 244, 245, 0.8)"
                : activeTool === "highlighter"
                  ? hexToRgba(color, 0.48)
                  : color,
            border:
              activeTool === "eraser"
                ? "1.5px solid rgba(24, 24, 27, 0.85)"
                : "none",
            boxShadow:
              "0 0 0 1px rgba(0, 0, 0, 0.35), 0 0 0 2px rgba(255, 255, 255, 0.45)",
          }}
          className="pointer-events-none fixed z-45 rounded-full transition-[width,height] duration-75"
        />
      )}
    </>
  );
}
