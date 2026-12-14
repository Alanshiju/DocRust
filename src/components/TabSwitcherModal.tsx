import { FileText } from "lucide-react";
import type { OpenDocTab } from "../types/tab";

interface TabSwitcherModalProps {
  isOpen: boolean;
  tabs: OpenDocTab[];
  selectedIndex: number;
  onSelectAndCommit: (tabId: string) => void;
}

function badgeColors(ext: string) {
  switch (ext) {
    case "PDF":
      return "border-rose-400/30 bg-rose-500/15 text-rose-300";
    case "DOCX":
      return "border-sky-400/30 bg-sky-500/15 text-sky-300";
    case "XLSX":
    case "XLS":
    case "CSV":
      return "border-emerald-400/30 bg-emerald-500/15 text-emerald-300";
    case "PPTX":
      return "border-amber-400/30 bg-amber-500/15 text-amber-300";
    default:
      return "border-white/15 bg-white/10 text-zinc-300";
  }
}

export function TabSwitcherModal({
  isOpen,
  tabs,
  selectedIndex,
  onSelectAndCommit,
}: TabSwitcherModalProps) {
  if (!isOpen || tabs.length <= 1) return null;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 p-6 backdrop-blur-sm">
      <div className="max-w-3xl rounded-3xl border border-white/15 bg-zinc-900/85 p-5 shadow-2xl backdrop-blur-2xl">
        <div className="mb-3 flex items-center justify-between px-1">
          <span className="text-xs font-medium tracking-wide text-zinc-400">
            Switch Document
          </span>
          <span className="text-[11px] text-zinc-500">
            Tab to cycle · Release Alt to switch
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-3">
          {tabs.map((tab, idx) => {
            const isSelected = idx === selectedIndex;
            const isDirty =
              tab.extension === "PDF"
                ? tab.structuralDirty ||
                  tab.textAnnotations.length > 0 ||
                  tab.boxAnnotations.length > 0
                : tab.nonPdfDirty;

            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectAndCommit(tab.id)}
                className={`flex w-44 flex-col items-start gap-2.5 rounded-2xl border p-3.5 text-left transition-all duration-150 ${
                  isSelected
                    ? "scale-[1.03] border-sky-400/75 bg-sky-500/15 shadow-[0_0_24px_rgba(56,189,248,0.28)] ring-2 ring-sky-400/50"
                    : "border-white/10 bg-white/[0.04] hover:bg-white/[0.08]"
                }`}
              >
                <div className="flex w-full items-center justify-between">
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold tracking-wider ${badgeColors(
                      tab.extension
                    )}`}
                  >
                    {tab.extension}
                  </span>
                  <FileText className="h-4 w-4 text-zinc-400" />
                </div>

                <div className="flex w-full items-center gap-1.5">
                  <span className="truncate text-xs font-medium text-zinc-100">
                    {tab.name}
                  </span>
                  {isDirty && (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
