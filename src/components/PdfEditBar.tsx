import {
  Highlighter,
  Layers,
  MousePointer,
  Save,
  SaveAll,
  TextCursorInput,
  Type,
  X,
} from "lucide-react";
import type { EditTool } from "../types/pdf";

interface PdfEditBarProps {
  isFullscreen?: boolean;
  activeTool: EditTool;
  onSelectTool: (tool: EditTool) => void;
  textFontSize: number;
  onTextFontSizeChange: (size: number) => void;
  textColor: string;
  onTextColorChange: (color: string) => void;
  highlightColor: string;
  onHighlightColorChange: (color: string) => void;
  pageDrawerOpen: boolean;
  onTogglePageDrawer: () => void;
  hasUnsavedChanges: boolean;
  isSaving: boolean;
  onSave: () => void;
  onSaveAs: () => void;
  onCloseEditMode: () => void;
}

const TEXT_COLORS = ["#111827", "#ef4444", "#2563eb", "#16a34a", "#ffffff"];
const HIGHLIGHT_COLORS = ["#facc15", "#4ade80", "#38bdf8", "#f472b6"];
const FONT_SIZES = [12, 16, 20, 28];

export function PdfEditBar({
  isFullscreen = false,
  activeTool,
  onSelectTool,
  textFontSize,
  onTextFontSizeChange,
  textColor,
  onTextColorChange,
  highlightColor,
  onHighlightColorChange,
  pageDrawerOpen,
  onTogglePageDrawer,
  hasUnsavedChanges,
  isSaving,
  onSave,
  onSaveAs,
  onCloseEditMode,
}: PdfEditBarProps) {
  return (
    <div
      className={`pointer-events-none fixed left-1/2 z-40 -translate-x-1/2 ${
        isFullscreen ? "top-14" : "top-20"
      }`}
    >
      <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/10 bg-zinc-900/85 px-2.5 py-1.5 shadow-2xl backdrop-blur-xl">
        {/* Core Edit Tools */}
        <button
          type="button"
          onClick={() => onSelectTool("direct-text")}
          title="Click existing PDF text to edit in-place in the PDF stream"
          className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors ${
            activeTool === "direct-text"
              ? "bg-sky-500/25 text-sky-300"
              : "text-zinc-300 hover:bg-white/10"
          }`}
        >
          <TextCursorInput className="h-3.5 w-3.5" />
          Edit Text
        </button>

        <button
          type="button"
          onClick={() => onSelectTool("select")}
          title="Select Text"
          className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors ${
            activeTool === "select"
              ? "bg-white/15 text-white"
              : "text-zinc-300 hover:bg-white/10"
          }`}
        >
          <MousePointer className="h-3.5 w-3.5" />
          Select
        </button>

        <button
          type="button"
          onClick={() => onSelectTool("text")}
          title="Click anywhere on a page to add new text"
          className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors ${
            activeTool === "text"
              ? "bg-sky-500/25 text-sky-300"
              : "text-zinc-300 hover:bg-white/10"
          }`}
        >
          <Type className="h-3.5 w-3.5" />
          Add Text
        </button>

        <button
          type="button"
          onClick={() => onSelectTool("highlight")}
          title="Drag to highlight"
          className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors ${
            activeTool === "highlight"
              ? "bg-amber-500/25 text-amber-300"
              : "text-zinc-300 hover:bg-white/10"
          }`}
        >
          <Highlighter className="h-3.5 w-3.5" />
          Highlight
        </button>

        {/* Contextual Tool Options */}
        {activeTool === "direct-text" && (
          <div className="flex items-center gap-2 border-l border-white/10 pl-2">
            <span className="text-[11px] text-zinc-400">
              Click text to edit stream in-place
            </span>
          </div>
        )}

        {activeTool === "text" && (
          <div className="flex items-center gap-2 border-l border-white/10 pl-2">
            <select
              value={textFontSize}
              onChange={(e) => onTextFontSizeChange(Number(e.target.value))}
              title="Font size"
              className="rounded-lg border border-white/10 bg-zinc-950/70 px-1.5 py-1 text-[11px] text-zinc-200 outline-none"
            >
              {FONT_SIZES.map((sz) => (
                <option key={sz} value={sz}>
                  {sz}px
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1">
              {TEXT_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => onTextColorChange(color)}
                  style={{ backgroundColor: color }}
                  className={`h-4 w-4 rounded-full border transition-transform ${
                    textColor === color
                      ? "scale-110 border-sky-400 ring-1 ring-sky-400"
                      : "border-white/25"
                  }`}
                />
              ))}
            </div>
          </div>
        )}

        {activeTool === "highlight" && (
          <div className="flex items-center gap-1 border-l border-white/10 pl-2">
            {HIGHLIGHT_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                onClick={() => onHighlightColorChange(color)}
                style={{ backgroundColor: color }}
                className={`h-4 w-4 rounded-full border transition-transform ${
                  highlightColor === color
                    ? "scale-110 border-white ring-1 ring-white"
                    : "border-white/25"
                }`}
              />
            ))}
          </div>
        )}

        {/* Page Management Drawer Toggle */}
        <div className="border-l border-white/10 pl-1.5">
          <button
            type="button"
            onClick={onTogglePageDrawer}
            title="Manage Pages"
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors ${
              pageDrawerOpen
                ? "bg-sky-500/25 text-sky-300"
                : "text-zinc-300 hover:bg-white/10"
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Pages
          </button>
        </div>

        {/* Save / Save As */}
        <div className="flex items-center gap-1 border-l border-white/10 pl-1.5">
          <button
            type="button"
            onClick={onSave}
            disabled={isSaving || !hasUnsavedChanges}
            title="Save (Ctrl+S)"
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500/20 px-2.5 py-1.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/30 disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" />
            {isSaving ? "Saving..." : "Save"}
          </button>
          <button
            type="button"
            onClick={onSaveAs}
            disabled={isSaving}
            title="Save As (Ctrl+Shift+S)"
            className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-40"
          >
            <SaveAll className="h-3.5 w-3.5" />
            Save As
          </button>
        </div>

        {/* Exit Edit Mode */}
        <div className="border-l border-white/10 pl-1.5">
          <button
            type="button"
            onClick={onCloseEditMode}
            title="Close Edit Mode (Esc)"
            className="inline-flex items-center gap-1 rounded-xl bg-white/10 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/20"
          >
            <X className="h-3.5 w-3.5" />
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
