import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  ArrowDown,
  ArrowUp,
  FilePlus2,
  RotateCcw,
  RotateCw,
  Trash2,
  X,
} from "lucide-react";

interface PageThumbnailProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
}

function PageThumbnail({ pdfDoc, pageNumber }: PageThumbnailProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;

    const renderThumb = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale: 0.22 });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const task = page.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        renderTask = task;
        await task.promise;
        if (!cancelled) setRendered(true);
      } catch {
        // ignore cancelled render
      }
    };

    renderThumb();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNumber]);

  return (
    <div className="relative flex min-h-[100px] items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-zinc-900/80">
      <canvas
        ref={canvasRef}
        className={`block transition-opacity duration-200 ${rendered ? "opacity-100" : "opacity-0"}`}
      />
    </div>
  );
}

interface PageManagerDrawerProps {
  pdfDoc: PDFDocumentProxy | null;
  numPages: number;
  currentPage: number;
  onJumpToPage: (pageNumber: number) => void;
  onRotatePage: (pageIndex: number, delta: 90 | -90) => void;
  onMovePage: (pageIndex: number, direction: -1 | 1) => void;
  onInsertBlank: (afterIndex: number) => void;
  onDeletePage: (pageIndex: number) => void;
  onClose: () => void;
}

export function PageManagerDrawer({
  pdfDoc,
  numPages,
  currentPage,
  onJumpToPage,
  onRotatePage,
  onMovePage,
  onInsertBlank,
  onDeletePage,
  onClose,
}: PageManagerDrawerProps) {
  if (!pdfDoc) return null;

  return (
    <aside className="absolute inset-y-3 left-3 z-30 flex w-56 flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-950/80 shadow-2xl backdrop-blur-xl">
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-2.5">
        <span className="text-xs font-medium text-zinc-200">
          Pages ({numPages})
        </span>
        <button
          type="button"
          onClick={onClose}
          title="Close page drawer"
          className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="doc-scroll flex-1 space-y-3 overflow-y-auto p-3">
        {Array.from({ length: numPages }, (_, idx) => {
          const pageNumber = idx + 1;
          const isCurrent = pageNumber === currentPage;

          return (
            <div
              key={`${pageNumber}-${numPages}`}
              className={`group rounded-xl border p-2 transition-all ${
                isCurrent
                  ? "border-sky-400/50 bg-sky-500/10"
                  : "border-white/10 bg-white/[0.03] hover:border-white/20"
              }`}
            >
              <button
                type="button"
                onClick={() => onJumpToPage(pageNumber)}
                className="flex w-full flex-col items-center gap-1.5"
              >
                <PageThumbnail pdfDoc={pdfDoc} pageNumber={pageNumber} />
                <span className="text-[11px] font-medium text-zinc-300">
                  Page {pageNumber}
                </span>
              </button>

              <div className="mt-2 flex items-center justify-between gap-0.5 border-t border-white/10 pt-1.5">
                <button
                  type="button"
                  onClick={() => onRotatePage(idx, -90)}
                  title="Rotate 90° CCW"
                  className="rounded p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onRotatePage(idx, 90)}
                  title="Rotate 90° CW"
                  className="rounded p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100"
                >
                  <RotateCw className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onMovePage(idx, -1)}
                  disabled={idx === 0}
                  title="Move Up"
                  className="rounded p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 disabled:opacity-30"
                >
                  <ArrowUp className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onMovePage(idx, 1)}
                  disabled={idx === numPages - 1}
                  title="Move Down"
                  className="rounded p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 disabled:opacity-30"
                >
                  <ArrowDown className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onInsertBlank(idx)}
                  title="Insert Blank Page After"
                  className="rounded p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-sky-300"
                >
                  <FilePlus2 className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onDeletePage(idx)}
                  disabled={numPages <= 1}
                  title="Delete Page"
                  className="rounded p-1 text-zinc-400 transition-colors hover:bg-red-500/20 hover:text-red-300 disabled:opacity-30"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
