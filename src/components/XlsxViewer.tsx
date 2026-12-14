import { useCallback, useEffect, useRef, useState } from "react";
import * as XLSX from "xlsx";
import {
  Columns3,
  Minus,
  Plus,
  Rows3,
  Save,
  SaveAll,
  X,
} from "lucide-react";
import type { ZoomMode } from "../types/pdf";
import type { ViewportInfo } from "../types/viewport";
import { DocumentInkLayer, type InkLayerConfig } from "./DocumentInkLayer";

interface SheetCell {
  value: string;
  formula?: string;
}

interface XlsxViewerProps {
  isFullscreen?: boolean;
  fileBytes: Uint8Array;
  fileExtension: string;
  editMode: boolean;
  onCloseEditMode?: () => void;
  zoomMode: ZoomMode;
  customScale: number;
  onEffectiveScaleChange: (scale: number) => void;
  onViewportInfo: (info: ViewportInfo) => void;
  hasUnsavedChanges: boolean;
  onDirtyChange: (dirty: boolean) => void;
  isSaving: boolean;
  onSaveBytes: (bytes: Uint8Array) => Promise<void>;
  onSaveAsBytes: (bytes: Uint8Array) => Promise<void>;
  registerSaveHandlers: (handlers: {
    save: () => Promise<void>;
    saveAs: () => Promise<void>;
  } | null) => void;
  ink?: InkLayerConfig;
}

function parseWorkbook(bytes: Uint8Array): {
  sheetNames: string[];
  sheets: Record<string, SheetCell[][]>;
} {
  const wb = XLSX.read(bytes, { type: "array" });
  const sheetNames = wb.SheetNames.length > 0 ? wb.SheetNames : ["Sheet1"];
  const sheets: Record<string, SheetCell[][]> = {};

  for (const name of sheetNames) {
    const ws = wb.Sheets[name];
    if (!ws || !ws["!ref"]) {
      sheets[name] = Array.from({ length: 20 }, () =>
        Array.from({ length: 10 }, () => ({ value: "" }))
      );
      continue;
    }

    const range = XLSX.utils.decode_range(ws["!ref"]);
    const rowCount = Math.max(20, range.e.r + 1);
    const colCount = Math.max(10, range.e.c + 1);

    const grid: SheetCell[][] = [];
    for (let r = 0; r < rowCount; r++) {
      const row: SheetCell[] = [];
      for (let c = 0; c < colCount; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = ws[addr] as XLSX.CellObject | undefined;
        if (!cell) {
          row.push({ value: "" });
        } else {
          const formatted =
            cell.w !== undefined
              ? String(cell.w)
              : cell.v !== undefined
                ? String(cell.v)
                : "";
          row.push({
            value: formatted,
            formula: cell.f ? String(cell.f) : undefined,
          });
        }
      }
      grid.push(row);
    }
    sheets[name] = grid;
  }

  return { sheetNames, sheets };
}

export function XlsxViewer({
  isFullscreen = false,
  fileBytes,
  fileExtension,
  editMode,
  onCloseEditMode,
  zoomMode,
  customScale,
  onEffectiveScaleChange,
  onViewportInfo,
  hasUnsavedChanges,
  onDirtyChange,
  isSaving,
  onSaveBytes,
  onSaveAsBytes,
  registerSaveHandlers,
  ink,
}: XlsxViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const onEffectiveScaleChangeRef = useRef(onEffectiveScaleChange);
  const onViewportInfoRef = useRef(onViewportInfo);

  useEffect(() => {
    onEffectiveScaleChangeRef.current = onEffectiveScaleChange;
  }, [onEffectiveScaleChange]);
  useEffect(() => {
    onViewportInfoRef.current = onViewportInfo;
  }, [onViewportInfo]);

  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [sheets, setSheets] = useState<Record<string, SheetCell[][]>>({});
  const [activeSheet, setActiveSheet] = useState<string>("");
  const [selectedCell, setSelectedCell] = useState<{ r: number; c: number }>({
    r: 0,
    c: 0,
  });
  const [editingCell, setEditingCell] = useState<{ r: number; c: number } | null>(
    null
  );
  const [draftText, setDraftText] = useState("");
  const [parseError, setParseError] = useState<string | null>(null);
  const [containerSize, setContainerSize] = useState({ width: 960, height: 640 });
  const [tableSize, setTableSize] = useState({ width: 1100, height: 600 });

  useEffect(() => {
    try {
      setParseError(null);
      const parsed = parseWorkbook(fileBytes);
      setSheetNames(parsed.sheetNames);
      setSheets(parsed.sheets);
      setActiveSheet((prev) =>
        prev && parsed.sheetNames.includes(prev) ? prev : parsed.sheetNames[0]
      );
      setEditingCell(null);
      onDirtyChange(false);
    } catch (err) {
      setParseError(
        err instanceof Error ? err.message : "Failed to parse spreadsheet"
      );
    }
  }, [fileBytes, onDirtyChange]);

  const activeGrid = sheets[activeSheet] || [];

  const updateCellRaw = useCallback(
    (r: number, c: number, rawInput: string) => {
      setSheets((prev) => {
        const current = prev[activeSheet];
        if (!current) return prev;
        const nextGrid = current.map((row, ri) =>
          ri === r
            ? row.map((cell, ci) => {
                if (ci !== c) return cell;
                if (rawInput.startsWith("=")) {
                  return {
                    value: rawInput,
                    formula: rawInput.slice(1),
                  };
                }
                return { value: rawInput, formula: undefined };
              })
            : row
        );
        return { ...prev, [activeSheet]: nextGrid };
      });
      onDirtyChange(true);
    },
    [activeSheet, onDirtyChange]
  );

  const commitCellEdit = useCallback(() => {
    if (!editingCell) return;
    updateCellRaw(editingCell.r, editingCell.c, draftText);
    setEditingCell(null);
  }, [editingCell, draftText, updateCellRaw]);

  const startCellEdit = (r: number, c: number) => {
    setSelectedCell({ r, c });
    if (!editMode) return;
    const cell = activeGrid[r]?.[c];
    const initial = cell?.formula ? `=${cell.formula}` : cell?.value || "";
    setDraftText(initial);
    setEditingCell({ r, c });
  };

  const addRow = () => {
    if (!activeSheet) return;
    setSheets((prev) => {
      const grid = prev[activeSheet] || [];
      const colCount = grid[0]?.length || 10;
      const newRow = Array.from({ length: colCount }, () => ({ value: "" }));
      return { ...prev, [activeSheet]: [...grid, newRow] };
    });
    onDirtyChange(true);
  };

  const deleteLastRow = () => {
    if (!activeSheet || activeGrid.length <= 1) return;
    setSheets((prev) => ({
      ...prev,
      [activeSheet]: (prev[activeSheet] || []).slice(0, -1),
    }));
    onDirtyChange(true);
  };

  const addCol = () => {
    if (!activeSheet) return;
    setSheets((prev) => ({
      ...prev,
      [activeSheet]: (prev[activeSheet] || []).map((row) => [
        ...row,
        { value: "" },
      ]),
    }));
    onDirtyChange(true);
  };

  const deleteLastCol = () => {
    if (!activeSheet || (activeGrid[0]?.length || 0) <= 1) return;
    setSheets((prev) => ({
      ...prev,
      [activeSheet]: (prev[activeSheet] || []).map((row) => row.slice(0, -1)),
    }));
    onDirtyChange(true);
  };

  const buildWorkbookBytes = useCallback((): Uint8Array => {
    const wb = XLSX.utils.book_new();
    for (const name of sheetNames) {
      const grid = sheets[name] || [];
      const ws: XLSX.WorkSheet = {};
      let maxR = 0;
      let maxC = 0;

      grid.forEach((row, r) => {
        row.forEach((cell, c) => {
          const val = cell.value;
          const formula = cell.formula;
          if (!val && !formula) return;
          maxR = Math.max(maxR, r);
          maxC = Math.max(maxC, c);
          const addr = XLSX.utils.encode_cell({ r, c });
          if (formula) {
            ws[addr] = { t: "n", f: formula, v: 0 };
          } else {
            const num = Number(val);
            if (val.trim() !== "" && !Number.isNaN(num)) {
              ws[addr] = { t: "n", v: num };
            } else {
              ws[addr] = { t: "s", v: val };
            }
          }
        });
      });

      ws["!ref"] = XLSX.utils.encode_range({
        s: { r: 0, c: 0 },
        e: { r: maxR, c: maxC },
      });
      XLSX.utils.book_append_sheet(wb, ws, name);
    }

    const bookType: XLSX.BookType =
      fileExtension === "CSV" ? "csv" : "xlsx";
    const out = XLSX.write(wb, { type: "array", bookType }) as ArrayBuffer;
    return new Uint8Array(out);
  }, [sheetNames, sheets, fileExtension]);

  const handleSave = useCallback(async () => {
    commitCellEdit();
    await onSaveBytes(buildWorkbookBytes());
  }, [commitCellEdit, buildWorkbookBytes, onSaveBytes]);

  const handleSaveAs = useCallback(async () => {
    commitCellEdit();
    await onSaveAsBytes(buildWorkbookBytes());
  }, [commitCellEdit, buildWorkbookBytes, onSaveAsBytes]);

  useEffect(() => {
    if (!editMode) {
      registerSaveHandlers(null);
      return;
    }
    registerSaveHandlers({ save: handleSave, saveAs: handleSaveAs });
    return () => registerSaveHandlers(null);
  }, [editMode, handleSave, handleSaveAs, registerSaveHandlers]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setContainerSize({ width: el.clientWidth, height: el.clientHeight });
      }
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const tbl = tableRef.current;
    if (!tbl) return;
    const update = () => {
      setTableSize({
        width: tbl.offsetWidth || 1100,
        height: tbl.offsetHeight || 600,
      });
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(tbl);
    return () => obs.disconnect();
  }, [activeSheet, sheetNames.length]);

  const fitWidthScale = Math.max(
    0.45,
    Math.min(1.5, Math.max(320, containerSize.width - 24) / tableSize.width)
  );
  const fitHeightScale = Math.max(
    0.45,
    Math.min(1.5, Math.max(240, containerSize.height - 24) / tableSize.height)
  );

  const effectiveScale = (() => {
    if (zoomMode === "fit-width") return 1.0;
    if (zoomMode === "fit-page") return Math.min(fitWidthScale, fitHeightScale);
    return customScale;
  })();

  useEffect(() => {
    onEffectiveScaleChangeRef.current(effectiveScale);
  }, [effectiveScale]);

  useEffect(() => {
    onViewportInfoRef.current({
      scrollEl: scrollRef.current,
      contentEl: tableRef.current,
      fitWidthScale: 1.0,
      fitHeightScale: Math.min(fitWidthScale, fitHeightScale),
    });
  }, [activeSheet, sheetNames.length, fitWidthScale, fitHeightScale]);

  if (parseError) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="rounded-2xl border border-red-400/20 bg-red-500/10 px-6 py-4 text-sm text-red-200 backdrop-blur-xl">
          Failed to open spreadsheet: {parseError}
        </div>
      </div>
    );
  }

  const selectedCellObj = activeGrid[selectedCell.r]?.[selectedCell.c];
  const selectedCellDisplay = selectedCellObj?.formula
    ? `=${selectedCellObj.formula}`
    : selectedCellObj?.value || "";
  const selectedLabel = `${XLSX.utils.encode_col(selectedCell.c)}${selectedCell.r + 1}`;
  const colCount = activeGrid[0]?.length || 0;

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden">
      {/* Floating Glassmorphic Spreadsheet Edit Bar */}
      {editMode && (
        <div
          className={`pointer-events-none fixed left-1/2 z-40 -translate-x-1/2 ${
            isFullscreen ? "top-14" : "top-20"
          }`}
        >
          <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-zinc-900/85 px-3 py-1.5 shadow-2xl backdrop-blur-xl">
            <span className="rounded-lg border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] font-semibold text-sky-300">
              {selectedLabel}
            </span>
            <input
              type="text"
              value={
                editingCell &&
                editingCell.r === selectedCell.r &&
                editingCell.c === selectedCell.c
                  ? draftText
                  : selectedCellDisplay
              }
              onChange={(e) => {
                setEditingCell(selectedCell);
                setDraftText(e.target.value);
                updateCellRaw(selectedCell.r, selectedCell.c, e.target.value);
              }}
              placeholder="Value or =FORMULA"
              className="w-44 rounded-lg border border-white/10 bg-zinc-950/70 px-2 py-1 text-xs text-zinc-100 outline-none focus:border-sky-400/60"
            />

            <div className="h-4 w-px bg-white/10" />

            <button
              type="button"
              onClick={addRow}
              title="Add Row"
              className="inline-flex items-center gap-1 rounded-xl px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/10"
            >
              <Rows3 className="h-3.5 w-3.5 text-sky-400" />
              <Plus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={deleteLastRow}
              title="Delete Last Row"
              className="inline-flex items-center gap-1 rounded-xl px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/10"
            >
              <Rows3 className="h-3.5 w-3.5 text-rose-400" />
              <Minus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={addCol}
              title="Add Column"
              className="inline-flex items-center gap-1 rounded-xl px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/10"
            >
              <Columns3 className="h-3.5 w-3.5 text-sky-400" />
              <Plus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={deleteLastCol}
              title="Delete Last Column"
              className="inline-flex items-center gap-1 rounded-xl px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/10"
            >
              <Columns3 className="h-3.5 w-3.5 text-rose-400" />
              <Minus className="h-3 w-3" />
            </button>

            <div className="h-4 w-px bg-white/10" />

            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving || !hasUnsavedChanges}
              title="Save (Ctrl+S)"
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500/20 px-2.5 py-1.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/30 disabled:opacity-40"
            >
              <Save className="h-3.5 w-3.5" />
              {isSaving ? "Saving..." : "Save"}
            </button>
            <button
              type="button"
              onClick={handleSaveAs}
              disabled={isSaving}
              title="Save As (Ctrl+Shift+S)"
              className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-40"
            >
              <SaveAll className="h-3.5 w-3.5" />
              Save As
            </button>

            {onCloseEditMode && (
              <>
                <div className="h-4 w-px bg-white/10" />
                <button
                  type="button"
                  onClick={onCloseEditMode}
                  title="Close Edit Mode (Esc)"
                  className="inline-flex items-center gap-1 rounded-xl bg-white/10 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/20"
                >
                  <X className="h-3.5 w-3.5" />
                  Done
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Scrollable High-Contrast Spreadsheet Grid */}
      <div
        ref={scrollRef}
        className={`doc-scroll min-h-0 min-w-0 flex-1 overflow-auto ${editMode ? "pt-12" : ""}`}
      >
        <div style={{ width: "max-content", minWidth: "100%" }}>
          <div
            data-doc-surface="true"
            style={{
              width: Math.round(tableSize.width * effectiveScale),
              height: Math.round(tableSize.height * effectiveScale),
            }}
            className="relative"
          >
          <DocumentInkLayer
            baseWidth={tableSize.width}
            baseHeight={tableSize.height}
            ink={ink}
          />
          <table
            ref={tableRef}
            style={{
              transform: `scale(${effectiveScale})`,
              transformOrigin: "top left",
            }}
            className="w-max min-w-full border-collapse text-xs"
          >
          <thead className="sticky top-0 z-20 bg-zinc-900/95 backdrop-blur-md">
            <tr>
              <th className="sticky left-0 z-30 h-8 w-12 border border-white/10 bg-zinc-900/95 text-[11px] font-medium text-zinc-500" />
              {Array.from({ length: colCount }, (_, c) => (
                <th
                  key={c}
                  className="h-8 min-w-[110px] border border-white/10 px-2 text-center text-[11px] font-semibold tracking-wider text-zinc-300"
                >
                  {XLSX.utils.encode_col(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {activeGrid.map((row, r) => (
              <tr key={r} className="hover:bg-white/[0.02]">
                <td className="sticky left-0 z-10 h-7 w-12 border border-white/10 bg-zinc-900/90 text-center text-[11px] font-medium tabular-nums text-zinc-400 backdrop-blur-md">
                  {r + 1}
                </td>
                {row.map((cell, c) => {
                  const isSelected =
                    selectedCell.r === r && selectedCell.c === c;
                  const isEditing =
                    editMode && editingCell?.r === r && editingCell?.c === c;

                  return (
                    <td
                      key={c}
                      onClick={() => {
                        if (editingCell && (editingCell.r !== r || editingCell.c !== c)) {
                          commitCellEdit();
                        }
                        setSelectedCell({ r, c });
                      }}
                      onDoubleClick={() => startCellEdit(r, c)}
                      className={`h-7 max-w-[260px] border border-white/10 px-2 py-0.5 text-zinc-100 select-text ${
                        isSelected
                          ? "bg-sky-500/15 ring-1 ring-inset ring-sky-400/70"
                          : "bg-zinc-950/35"
                      }`}
                    >
                      {isEditing ? (
                        <input
                          autoFocus
                          value={draftText}
                          onChange={(e) => setDraftText(e.target.value)}
                          onBlur={commitCellEdit}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitCellEdit();
                            } else if (e.key === "Escape") {
                              setEditingCell(null);
                            }
                          }}
                          className="h-full w-full bg-transparent text-xs text-white outline-none"
                        />
                      ) : (
                        <div className="truncate">{cell.value}</div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        </div>
      </div>

      {/* Bottom Sheet Switcher Tabs */}
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-t border-white/10 bg-zinc-950/60 px-3 py-1.5 backdrop-blur-md">
        {sheetNames.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => {
              commitCellEdit();
              setActiveSheet(name);
              setSelectedCell({ r: 0, c: 0 });
            }}
            className={`shrink-0 rounded-lg px-3 py-1 text-xs font-medium transition-colors ${
              activeSheet === name
                ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-400/30"
                : "text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
            }`}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}
