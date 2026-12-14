import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from "pdfjs-dist";
import { Check, Loader2, X } from "lucide-react";
import type {
  BoxAnnotation,
  EditTool,
  TextAnnotation,
  ZoomMode,
} from "../types/pdf";
import type { ViewportInfo } from "../types/viewport";
import { DocumentInkLayer, type InkLayerConfig } from "./DocumentInkLayer";
import { PageManagerDrawer } from "./PageManagerDrawer";

// Configure pdf.js worker locally for Vite (100% offline, zero CDN dependency)
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

export interface InlineStreamEditState {
  pageNumber: number;
  xPct: number;
  yPct: number;
  originalText: string;
  occurrenceIndex: number;
  draftText: string;
  applying: boolean;
  editableHint: boolean | null;
}

interface PdfPageViewProps {
  pdfDoc: PDFDocumentProxy;
  pdfBytes: Uint8Array;
  pageNumber: number;
  isTabActive: boolean;
  currentPage: number;
  defaultPageSize: { width: number; height: number };
  displayScale: number;
  rasterScale: number;
  isZoomSettled: boolean;
  editMode: boolean;
  activeTool: EditTool;
  textColor: string;
  textFontSize: number;
  highlightColor: string;
  textAnnotations: TextAnnotation[];
  boxAnnotations: BoxAnnotation[];
  activeStreamEdit: InlineStreamEditState | null;
  onOpenStreamEdit: (edit: InlineStreamEditState) => void;
  onAddText: (item: TextAnnotation) => void;
  onUpdateText: (id: string, text: string) => void;
  onDeleteText: (id: string) => void;
  onAddBox: (box: BoxAnnotation) => void;
  onDeleteBox: (id: string) => void;
  onVisibilityChange: (pageNumber: number, ratio: number) => void;
  onPageBaseSize: (pageNumber: number, width: number, height: number) => void;
  registerPageRef: (pageNumber: number, el: HTMLDivElement | null) => void;
  scrollRoot: HTMLDivElement | null;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while (true) {
    const found = haystack.indexOf(needle, idx);
    if (found === -1) break;
    count += 1;
    idx = found + Math.max(1, needle.length);
  }
  return count;
}

function clearCanvasHost(
  host: HTMLDivElement | null,
  keepCanvas?: HTMLCanvasElement | null
) {
  if (!host) return;
  const children = Array.from(host.children);
  for (const child of children) {
    if (keepCanvas && child === keepCanvas) continue;
    if (child instanceof HTMLCanvasElement) {
      child.width = 0;
      child.height = 0;
    }
    child.remove();
  }
}

function scheduleDoubleRaf(cb: () => void): () => void {
  let raf1 = 0;
  let raf2 = 0;
  let cancelled = false;
  raf1 = window.requestAnimationFrame(() => {
    if (cancelled) return;
    raf2 = window.requestAnimationFrame(() => {
      if (cancelled) return;
      cb();
    });
  });
  return () => {
    cancelled = true;
    if (raf1) window.cancelAnimationFrame(raf1);
    if (raf2) window.cancelAnimationFrame(raf2);
  };
}

function PdfPageView({
  pdfDoc,
  pdfBytes,
  pageNumber,
  isTabActive,
  currentPage,
  defaultPageSize,
  displayScale,
  rasterScale,
  isZoomSettled,
  editMode,
  activeTool,
  textColor,
  textFontSize,
  highlightColor,
  textAnnotations,
  boxAnnotations,
  activeStreamEdit,
  onOpenStreamEdit,
  onAddText,
  onUpdateText,
  onDeleteText,
  onAddBox,
  onDeleteBox,
  onVisibilityChange,
  onPageBaseSize,
  registerPageRef,
  scrollRoot,
}: PdfPageViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const baseLayerHostRef = useRef<HTMLDivElement | null>(null);
  const tileLayerHostRef = useRef<HTMLDivElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [textScale, setTextScale] = useState(rasterScale);
  const [baseSize, setBaseSize] = useState<{ width: number; height: number }>(
    defaultPageSize
  );
  const [dragBox, setDragBox] = useState<{
    startX: number;
    startY: number;
    currX: number;
    currY: number;
  } | null>(null);

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      containerRef.current = el;
      registerPageRef(pageNumber, el);
    },
    [pageNumber, registerPageRef]
  );

  // Lazy visibility detection via IntersectionObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !scrollRoot) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setIsVisible(entry.isIntersecting);
          onVisibilityChange(pageNumber, entry.intersectionRatio);
        }
      },
      {
        root: scrollRoot,
        rootMargin: "450px 0px",
        threshold: [0, 0.15, 0.35, 0.6, 0.85],
      }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [pageNumber, scrollRoot, onVisibilityChange]);

  // Measure unscaled page dimensions cleanly
  useEffect(() => {
    let cancelled = false;
    pdfDoc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const vp = page.getViewport({ scale: 1 });
      setBaseSize({ width: vp.width, height: vp.height });
      onPageBaseSize(pageNumber, vp.width, vp.height);
    });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, onPageBaseSize]);

  const rawKeepCanvas =
    isTabActive && (isVisible || Math.abs(pageNumber - currentPage) <= 4);
  const [shouldKeepCanvas, setShouldKeepCanvas] = useState<boolean>(rawKeepCanvas);
  const unloadTimerRef = useRef<number | null>(null);

  // Debounce offscreen canvas unloading by 450ms and never unload mid-zoom
  useEffect(() => {
    if (unloadTimerRef.current !== null) {
      window.clearTimeout(unloadTimerRef.current);
      unloadTimerRef.current = null;
    }
    if (rawKeepCanvas) {
      setShouldKeepCanvas(true);
      return;
    }
    if (!isZoomSettled) {
      return;
    }
    unloadTimerRef.current = window.setTimeout(() => {
      unloadTimerRef.current = null;
      setShouldKeepCanvas(false);
    }, 450);

    return () => {
      if (unloadTimerRef.current !== null) {
        window.clearTimeout(unloadTimerRef.current);
        unloadTimerRef.current = null;
      }
    };
  }, [rawKeepCanvas, isZoomSettled]);

  // Stacked-layer DOM double-buffered base canvas render (never mutates a mounted canvas)
  useEffect(() => {
    if (!shouldKeepCanvas) {
      clearCanvasHost(baseLayerHostRef.current);
      clearCanvasHost(tileLayerHostRef.current);
      if (textLayerRef.current && textLayerRef.current.innerHTML !== "") {
        textLayerRef.current.innerHTML = "";
      }
      return;
    }

    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    let textLayerInstance: pdfjsLib.TextLayer | null = null;
    let loadedPage: PDFPageProxy | null = null;
    let cancelSwapRaf: (() => void) | null = null;

    const renderPage = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        loadedPage = page;

        const baseVp = page.getViewport({ scale: 1 });
        setBaseSize((prev) =>
          Math.abs(prev.width - baseVp.width) < 0.1 &&
          Math.abs(prev.height - baseVp.height) < 0.1
            ? prev
            : { width: baseVp.width, height: baseVp.height }
        );

        const viewport: PageViewport = page.getViewport({ scale: rasterScale });
        const dpr = window.devicePixelRatio || 1;
        // Cap full-page base canvas width at <= 2200px to keep RAM & GPU textures fast
        const effectiveDpr = Math.min(dpr, 2200 / Math.max(1, viewport.width));

        const nextCanvas = document.createElement("canvas");
        nextCanvas.width = Math.max(1, Math.floor(viewport.width * effectiveDpr));
        nextCanvas.height = Math.max(1, Math.floor(viewport.height * effectiveDpr));

        const task = page.render({
          canvas: nextCanvas,
          viewport,
          transform:
            Math.abs(effectiveDpr - 1) > 0.001
              ? [effectiveDpr, 0, 0, effectiveDpr, 0, 0]
              : undefined,
        });
        renderTask = task;
        await task.promise;
        if (cancelled) {
          nextCanvas.width = 0;
          nextCanvas.height = 0;
          return;
        }

        const host = baseLayerHostRef.current;
        if (!host) {
          nextCanvas.width = 0;
          nextCanvas.height = 0;
          return;
        }

        nextCanvas.style.position = "absolute";
        nextCanvas.style.inset = "0";
        nextCanvas.style.width = "100%";
        nextCanvas.style.height = "100%";
        nextCanvas.style.display = "block";
        host.appendChild(nextCanvas);

        const shouldRetireTiles = viewport.width <= 1500;
        cancelSwapRaf = scheduleDoubleRaf(() => {
          if (host.lastElementChild === nextCanvas) {
            clearCanvasHost(host, nextCanvas);
          }
          if (shouldRetireTiles) {
            clearCanvasHost(tileLayerHostRef.current);
          }
        });

        // Render TextLayer for native text selection & stream click targeting
        const textContainer = textLayerRef.current;
        if (textContainer) {
          textContainer.innerHTML = "";
          pdfjsLib.setLayerDimensions(textContainer, viewport);
          const textContent = await page.getTextContent();
          if (cancelled) return;

          const textLayer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textContainer,
            viewport,
          });
          textLayerInstance = textLayer;
          await textLayer.render();
          if (!cancelled) {
            setTextScale(rasterScale);
          }
        }
      } catch {
        // ignore RenderingCancelledException
      }
    };

    renderPage();

    return () => {
      cancelled = true;
      cancelSwapRaf?.();
      renderTask?.cancel();
      textLayerInstance?.cancel();
      loadedPage?.cleanup();
    };
  }, [shouldKeepCanvas, pdfDoc, pageNumber, rasterScale]);

  // Synchronous CSS page sizing from committed scale + percentage-aligned tile overlay
  const displayW = baseSize.width * displayScale;
  const displayH = baseSize.height * displayScale;

  useEffect(() => {
    if (!shouldKeepCanvas || !scrollRoot) {
      clearCanvasHost(tileLayerHostRef.current);
      return;
    }

    // Keep existing percentage-positioned tiles aligned during zoom and while waiting on 350ms settle
    if (!isZoomSettled || displayW <= 1500) {
      return;
    }

    let cancelled = false;
    let scrollTimer: number | null = null;
    let tileTask: { cancel: () => void; promise: Promise<void> } | null = null;
    let cancelTileSwapRaf: (() => void) | null = null;

    const renderVisibleTile = async () => {
      if (cancelled) return;
      const pageEl = containerRef.current;
      if (!pageEl || !scrollRoot) return;

      const pageRect = pageEl.getBoundingClientRect();
      const vpRect = scrollRoot.getBoundingClientRect();
      const pageDisplayW = pageRect.width || displayW;
      const pageDisplayH = pageRect.height || displayH;

      const interLeft = Math.max(pageRect.left, vpRect.left) - 160;
      const interTop = Math.max(pageRect.top, vpRect.top) - 160;
      const interRight = Math.min(pageRect.right, vpRect.right) + 160;
      const interBottom = Math.min(pageRect.bottom, vpRect.bottom) + 160;

      const tileLeftPx = Math.max(0, Math.floor(interLeft - pageRect.left));
      const tileTopPx = Math.max(0, Math.floor(interTop - pageRect.top));
      const tileRightPx = Math.min(
        Math.ceil(pageDisplayW),
        Math.ceil(interRight - pageRect.left)
      );
      const tileBottomPx = Math.min(
        Math.ceil(pageDisplayH),
        Math.ceil(interBottom - pageRect.top)
      );
      const tileWidthPx = tileRightPx - tileLeftPx;
      const tileHeightPx = tileBottomPx - tileTopPx;

      if (tileWidthPx <= 8 || tileHeightPx <= 8) {
        clearCanvasHost(tileLayerHostRef.current);
        return;
      }

      const nativeDpr = window.devicePixelRatio || 1;
      const tileDpr = Math.min(
        nativeDpr,
        2800 / Math.max(1, tileWidthPx),
        2800 / Math.max(1, tileHeightPx)
      );

      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const nextTile = document.createElement("canvas");
        nextTile.width = Math.max(1, Math.floor(tileWidthPx * tileDpr));
        nextTile.height = Math.max(1, Math.floor(tileHeightPx * tileDpr));

        const hiResViewport = page.getViewport({ scale: rasterScale * tileDpr });
        tileTask?.cancel();
        const task = page.render({
          canvas: nextTile,
          viewport: hiResViewport,
          transform: [1, 0, 0, 1, -tileLeftPx * tileDpr, -tileTopPx * tileDpr],
        });
        tileTask = task;
        await task.promise;
        if (cancelled) {
          nextTile.width = 0;
          nextTile.height = 0;
          return;
        }

        const tileHost = tileLayerHostRef.current;
        if (!tileHost) {
          nextTile.width = 0;
          nextTile.height = 0;
          return;
        }

        nextTile.style.position = "absolute";
        nextTile.style.left = `${(tileLeftPx / pageDisplayW) * 100}%`;
        nextTile.style.top = `${(tileTopPx / pageDisplayH) * 100}%`;
        nextTile.style.width = `${(tileWidthPx / pageDisplayW) * 100}%`;
        nextTile.style.height = `${(tileHeightPx / pageDisplayH) * 100}%`;
        nextTile.style.display = "block";
        nextTile.style.pointerEvents = "none";
        tileHost.appendChild(nextTile);

        cancelTileSwapRaf?.();
        cancelTileSwapRaf = scheduleDoubleRaf(() => {
          if (tileHost.lastElementChild === nextTile) {
            clearCanvasHost(tileHost, nextTile);
          }
        });
      } catch {
        // ignore RenderingCancelledException
      }
    };

    // Initial deep-zoom tile render runs right away after 350ms zoom-idle
    renderVisibleTile();

    const onScrollOrResize = () => {
      if (scrollTimer !== null) {
        window.clearTimeout(scrollTimer);
      }
      scrollTimer = window.setTimeout(() => {
        scrollTimer = null;
        renderVisibleTile();
      }, 150);
    };

    scrollRoot.addEventListener("scroll", onScrollOrResize, { passive: true });
    window.addEventListener("resize", onScrollOrResize, { passive: true });
    return () => {
      cancelled = true;
      cancelTileSwapRaf?.();
      if (scrollTimer !== null) window.clearTimeout(scrollTimer);
      tileTask?.cancel();
      scrollRoot.removeEventListener("scroll", onScrollOrResize);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [
    shouldKeepCanvas,
    displayW,
    displayH,
    isZoomSettled,
    rasterScale,
    scrollRoot,
    pdfDoc,
    pageNumber,
  ]);

  const handleTextLayerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!editMode || activeTool !== "direct-text") return;
    const span = (e.target as HTMLElement).closest("span");
    if (!span || !containerRef.current || !textLayerRef.current) return;
    const originalText = span.textContent || "";
    if (!originalText.trim()) return;

    const pageRect = containerRef.current.getBoundingClientRect();
    const spanRect = span.getBoundingClientRect();
    if (pageRect.width <= 0 || pageRect.height <= 0) return;

    // Count exact prior occurrences of originalText across earlier spans on this page
    let occurrenceIndex = 0;
    const allSpans = Array.from(textLayerRef.current.querySelectorAll("span"));
    for (const candidate of allSpans) {
      if (candidate === span) break;
      occurrenceIndex += countOccurrences(
        candidate.textContent || "",
        originalText
      );
    }

    const xPct = Math.max(
      0.02,
      Math.min(0.88, (spanRect.left - pageRect.left) / pageRect.width)
    );
    const yPct = Math.max(
      0.02,
      Math.min(0.92, (spanRect.top - pageRect.top) / pageRect.height)
    );

    onOpenStreamEdit({
      pageNumber,
      xPct,
      yPct,
      originalText,
      occurrenceIndex,
      draftText: originalText,
      applying: false,
      editableHint: null,
    });

    // Optional fast capability check hint
    invoke<boolean>("check_pdf_text_editable", {
      bytes: Array.from(pdfBytes),
      pageIndex: pageNumber - 1,
      targetText: originalText,
    })
      .then((editable) => {
        onOpenStreamEdit({
          pageNumber,
          xPct,
          yPct,
          originalText,
          occurrenceIndex,
          draftText: originalText,
          applying: false,
          editableHint: editable,
        });
      })
      .catch(() => {});
  };

  const handleOverlayClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!editMode || activeTool !== "text") return;
    if ((e.target as HTMLElement).closest("[data-annotation-item]")) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const xPct = Math.max(0, Math.min(0.92, (e.clientX - rect.left) / rect.width));
    const yPct = Math.max(0, Math.min(0.95, (e.clientY - rect.top) / rect.height));

    onAddText({
      id: `txt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      pageIndex: pageNumber - 1,
      xPct,
      yPct,
      text: "",
      fontSize: textFontSize,
      color: textColor,
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!editMode || activeTool !== "highlight") {
      return;
    }
    if ((e.target as HTMLElement).closest("[data-annotation-item]")) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragBox({ startX: x, startY: y, currX: x, currY: y });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragBox) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setDragBox((prev) => (prev ? { ...prev, currX: x, currY: y } : null));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragBox) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const xPct = Math.min(dragBox.startX, dragBox.currX);
    const yPct = Math.min(dragBox.startY, dragBox.currY);
    const wPct = Math.abs(dragBox.currX - dragBox.startX);
    const hPct = Math.abs(dragBox.currY - dragBox.startY);
    setDragBox(null);

    if (wPct < 0.008 || hPct < 0.008) return;

    onAddBox({
      id: `box-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      pageIndex: pageNumber - 1,
      kind: "highlight",
      xPct,
      yPct,
      wPct,
      hPct,
      color: highlightColor,
    });
  };

  const cursorClass =
    editMode && activeTool === "text"
      ? "cursor-text"
      : editMode && activeTool === "highlight"
        ? "cursor-crosshair"
        : "";

  const textRatio = textScale > 0 ? displayScale / textScale : 1;
  const needsTextScale = Math.abs(textRatio - 1) > 0.0005;

  const isPopoverOnThisPage =
    editMode && activeStreamEdit?.pageNumber === pageNumber;

  return (
    <div
      ref={setRefs}
      style={{ width: displayW, height: displayH, backgroundColor: "#ffffff" }}
      className="relative mx-auto shrink-0 overflow-visible rounded-lg bg-white shadow-2xl ring-1 ring-white/10"
    >
      <div className="relative h-full w-full overflow-hidden rounded-lg bg-white">
        {/* Stacked-layer double-buffered base canvas host */}
        <div
          ref={baseLayerHostRef}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            pointerEvents: "none",
            zIndex: 1,
            overflow: "hidden",
          }}
        />

        {/* Percentage-aligned stacked high-DPI viewport tile overlay host (>1500px wide) */}
        <div
          ref={tileLayerHostRef}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            pointerEvents: "none",
            zIndex: 2,
            overflow: "hidden",
          }}
        />

        {/* Native TextLayer scaled to match displayScale */}
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: baseSize.width * textScale,
            height: baseSize.height * textScale,
            transform: needsTextScale ? `scale(${textRatio})` : undefined,
            transformOrigin: "0 0",
            zIndex: 10,
            pointerEvents:
              editMode && activeTool !== "select" && activeTool !== "direct-text"
                ? "none"
                : "auto",
          }}
        >
          <div
            ref={textLayerRef}
            onClick={handleTextLayerClick}
            className={`textLayer ${
              editMode && activeTool === "direct-text" ? "direct-edit-hover" : ""
            }`}
          />
        </div>

        {/* Interactive Highlight & Add-Text Overlay */}
        <div
          onClick={handleOverlayClick}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          className={`absolute inset-0 z-15 ${
            editMode && activeTool !== "select" && activeTool !== "direct-text"
              ? "pointer-events-auto"
              : "pointer-events-none"
          } ${cursorClass}`}
        >
          {/* Highlight boxes */}
          {boxAnnotations.map((box) => (
            <div
              key={box.id}
              data-annotation-item
              style={{
                left: `${box.xPct * 100}%`,
                top: `${box.yPct * 100}%`,
                width: `${box.wPct * 100}%`,
                height: `${box.hPct * 100}%`,
                backgroundColor: box.color,
                opacity: 0.35,
              }}
              className="group pointer-events-auto absolute rounded-[2px]"
            >
              {editMode && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteBox(box.id);
                  }}
                  title="Remove highlight"
                  className="absolute -top-2.5 -right-2.5 hidden h-5 w-5 items-center justify-center rounded-full bg-zinc-900 text-white shadow ring-1 ring-white/20 group-hover:flex"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}

          {/* Live drag-box preview */}
          {dragBox && (
            <div
              style={{
                left: `${Math.min(dragBox.startX, dragBox.currX) * 100}%`,
                top: `${Math.min(dragBox.startY, dragBox.currY) * 100}%`,
                width: `${Math.abs(dragBox.currX - dragBox.startX) * 100}%`,
                height: `${Math.abs(dragBox.currY - dragBox.startY) * 100}%`,
                backgroundColor: highlightColor,
                opacity: 0.35,
              }}
              className="pointer-events-none absolute rounded-[2px] ring-1 ring-sky-400"
            />
          )}

          {/* Placed New Text Annotations */}
          {textAnnotations.map((item) => (
            <div
              key={item.id}
              data-annotation-item
              style={{
                left: `${item.xPct * 100}%`,
                top: `${item.yPct * 100}%`,
              }}
              className="group pointer-events-auto absolute"
            >
              {editMode ? (
                <div className="relative">
                  <textarea
                    autoFocus={item.text === ""}
                    value={item.text}
                    onChange={(e) => onUpdateText(item.id, e.target.value)}
                    placeholder="Type text..."
                    rows={Math.max(1, item.text.split("\n").length)}
                    style={{
                      fontSize: `${item.fontSize * displayScale}px`,
                      lineHeight: 1.2,
                      color: item.color,
                    }}
                    className="min-w-[110px] resize-none rounded border border-sky-400/60 bg-white/10 px-1 py-0.5 font-sans outline-none backdrop-blur-[1px] placeholder:text-zinc-400"
                  />
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteText(item.id);
                    }}
                    title="Remove text"
                    className="absolute -top-2.5 -right-2.5 hidden h-5 w-5 items-center justify-center rounded-full bg-zinc-900 text-white shadow ring-1 ring-white/20 group-hover:flex"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ) : (
                <div
                  style={{
                    fontSize: `${item.fontSize * displayScale}px`,
                    lineHeight: 1.2,
                    color: item.color,
                  }}
                  className="whitespace-pre-wrap font-sans"
                >
                  {item.text}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Inline Stream Edit Target Indicator */}
      {isPopoverOnThisPage && activeStreamEdit && (
        <div
          style={{
            left: `${activeStreamEdit.xPct * 100}%`,
            top: `${activeStreamEdit.yPct * 100}%`,
          }}
          className="pointer-events-none absolute z-30 h-5 w-2 rounded-sm ring-2 ring-sky-400/80"
        />
      )}
    </div>
  );
}

interface PdfViewerProps {
  isActive?: boolean;
  pdfBytes: Uint8Array;
  zoomMode: ZoomMode;
  customScale: number;
  onEffectiveScaleChange: (scale: number) => void;
  onViewportInfo: (info: ViewportInfo) => void;
  editMode: boolean;
  activeTool: EditTool;
  textColor: string;
  textFontSize: number;
  highlightColor: string;
  textAnnotations: TextAnnotation[];
  boxAnnotations: BoxAnnotation[];
  onCommitPdfBytes?: (updatedBytes: Uint8Array) => void;
  onAddText: (item: TextAnnotation) => void;
  onUpdateText: (id: string, text: string) => void;
  onDeleteText: (id: string) => void;
  onAddBox: (box: BoxAnnotation) => void;
  onDeleteBox: (id: string) => void;
  pageDrawerOpen: boolean;
  onClosePageDrawer: () => void;
  onRotatePage: (pageIndex: number, delta: 90 | -90) => void;
  onMovePage: (pageIndex: number, direction: -1 | 1) => void;
  onInsertBlank: (afterIndex: number) => void;
  onDeletePage: (pageIndex: number) => void;
  ink?: InkLayerConfig;
}

export function PdfViewer({
  isActive = true,
  pdfBytes,
  zoomMode,
  customScale,
  onEffectiveScaleChange,
  onViewportInfo,
  editMode,
  activeTool,
  textColor,
  textFontSize,
  highlightColor,
  textAnnotations,
  boxAnnotations,
  onCommitPdfBytes,
  onAddText,
  onUpdateText,
  onDeleteText,
  onAddBox,
  onDeleteBox,
  pageDrawerOpen,
  onClosePageDrawer,
  onRotatePage,
  onMovePage,
  onInsertBlank,
  onDeletePage,
  ink,
}: PdfViewerProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pagesColumnRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pageBaseSizesRef = useRef<Map<number, { width: number; height: number }>>(
    new Map()
  );
  const visibilityMap = useRef<Map<number, number>>(new Map());
  const fadeTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pendingScrollRef = useRef<{ left: number; top: number } | null>(null);
  const onEffectiveScaleChangeRef = useRef(onEffectiveScaleChange);
  const onViewportInfoRef = useRef(onViewportInfo);

  useEffect(() => {
    onEffectiveScaleChangeRef.current = onEffectiveScaleChange;
  }, [onEffectiveScaleChange]);
  useEffect(() => {
    onViewportInfoRef.current = onViewportInfo;
  }, [onViewportInfo]);

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [basePageSize, setBasePageSize] = useState({ width: 612, height: 792 });
  const [surfaceDims, setSurfaceDims] = useState({ width: 612, height: 840 });
  const [containerSize, setContainerSize] = useState({ width: 900, height: 700 });
  const [showPageIndicator, setShowPageIndicator] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [streamEdit, setStreamEdit] = useState<InlineStreamEditState | null>(
    null
  );
  const [streamToast, setStreamToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setStreamToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setStreamToast(null);
      toastTimerRef.current = null;
    }, 4200);
  }, []);

  useEffect(() => {
    if (!editMode || activeTool !== "direct-text") {
      setStreamEdit(null);
    }
  }, [editMode, activeTool]);

  // Load PDFDocumentProxy whenever pdfBytes changes (preserving scroll position on stream edits)
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: PDFDocumentProxy | null = null;
    setLoadError(null);

    const loadingTask = pdfjsLib.getDocument({ data: pdfBytes.slice() });
    loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          await doc.cleanup();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setCurrentPage((prev) => Math.min(prev, doc.numPages) || 1);

        const firstPage = await doc.getPage(1);
        if (!cancelled) {
          const vp = firstPage.getViewport({ scale: 1 });
          setBasePageSize({ width: vp.width, height: vp.height });
          pageBaseSizesRef.current.clear();
          pageBaseSizesRef.current.set(1, { width: vp.width, height: vp.height });
          setSurfaceDims({
            width: vp.width,
            height:
              doc.numPages * vp.height +
              Math.max(0, doc.numPages - 1) * 20 +
              48,
          });
          if (pendingScrollRef.current && scrollContainerRef.current) {
            const saved = pendingScrollRef.current;
            pendingScrollRef.current = null;
            requestAnimationFrame(() => {
              if (scrollContainerRef.current) {
                scrollContainerRef.current.scrollLeft = saved.left;
                scrollContainerRef.current.scrollTop = saved.top;
              }
            });
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : "Failed to load PDF");
        }
      });

    return () => {
      cancelled = true;
      loadingTask.destroy();
      loadedDoc?.cleanup();
    };
  }, [pdfBytes]);

  // Measure viewport container for Fit Width / Fit Page
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateSize = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setContainerSize({ width: el.clientWidth, height: el.clientHeight });
      }
    };
    updateSize();

    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Compute fit scales & effective display scale
  const availW = Math.max(200, containerSize.width - 48);
  const availH = Math.max(200, containerSize.height - 48);
  const fitWidthScale = Math.max(0.25, availW / basePageSize.width);
  const fitHeightScale = Math.max(
    0.25,
    Math.min(availW / basePageSize.width, availH / basePageSize.height)
  );

  const effectiveScale = (() => {
    if (zoomMode === "fit-width") return fitWidthScale;
    if (zoomMode === "fit-page") return fitHeightScale;
    return customScale;
  })();

  const [rasterScale, setRasterScale] = useState<number>(effectiveScale);
  const rasterTimerRef = useRef<number | null>(null);
  const lastRasterDocRef = useRef<PDFDocumentProxy | null>(null);

  // Sync immediately on initial doc load; debounce 350ms after zooming settles
  useEffect(() => {
    if (rasterTimerRef.current !== null) {
      window.clearTimeout(rasterTimerRef.current);
      rasterTimerRef.current = null;
    }
    if (pdfDoc !== lastRasterDocRef.current) {
      lastRasterDocRef.current = pdfDoc;
      setRasterScale(effectiveScale);
      return;
    }
    if (Math.abs(effectiveScale - rasterScale) < 0.0005) {
      return;
    }
    rasterTimerRef.current = window.setTimeout(() => {
      rasterTimerRef.current = null;
      setRasterScale(effectiveScale);
    }, 350);

    return () => {
      if (rasterTimerRef.current !== null) {
        window.clearTimeout(rasterTimerRef.current);
        rasterTimerRef.current = null;
      }
    };
  }, [effectiveScale, pdfDoc, rasterScale]);

  const isZoomSettled = Math.abs(effectiveScale - rasterScale) < 0.001;

  useEffect(() => {
    onEffectiveScaleChangeRef.current(effectiveScale);
  }, [effectiveScale]);

  useEffect(() => {
    onViewportInfoRef.current({
      scrollEl: scrollContainerRef.current,
      contentEl: pagesColumnRef.current,
      fitWidthScale,
      fitHeightScale,
    });
  }, [fitWidthScale, fitHeightScale, numPages, pdfDoc]);

  const triggerIndicator = useCallback(() => {
    setShowPageIndicator(true);
    if (fadeTimerRef.current) {
      window.clearTimeout(fadeTimerRef.current);
    }
    fadeTimerRef.current = window.setTimeout(() => {
      setShowPageIndicator(false);
    }, 1500);
  }, []);

  useEffect(() => {
    return () => {
      if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const handlePageBaseSize = useCallback(
    (pageNumber: number, width: number, height: number) => {
      const prev = pageBaseSizesRef.current.get(pageNumber);
      if (prev && Math.abs(prev.width - width) < 0.1 && Math.abs(prev.height - height) < 0.1) {
        return;
      }
      pageBaseSizesRef.current.set(pageNumber, { width, height });
      let maxW = basePageSize.width;
      let totalH = 0;
      for (let i = 1; i <= numPages; i++) {
        const s = pageBaseSizesRef.current.get(i) || basePageSize;
        if (s.width > maxW) maxW = s.width;
        totalH += s.height;
      }
      const fullH = totalH + Math.max(0, numPages - 1) * 20 + 48;
      setSurfaceDims({ width: maxW, height: fullH });
    },
    [basePageSize, numPages]
  );

  const registerPageRef = useCallback(
    (pageNumber: number, el: HTMLDivElement | null) => {
      if (el) {
        pageRefs.current.set(pageNumber, el);
      } else {
        pageRefs.current.delete(pageNumber);
      }
    },
    []
  );

  const handleVisibilityChange = useCallback(
    (pageNumber: number, ratio: number) => {
      visibilityMap.current.set(pageNumber, ratio);
      let bestPage = currentPage;
      let bestRatio = -1;
      visibilityMap.current.forEach((r, p) => {
        if (r > bestRatio) {
          bestRatio = r;
          bestPage = p;
        }
      });
      if (bestRatio > 0) {
        setCurrentPage(bestPage);
      }
    },
    [currentPage]
  );

  const jumpToPage = useCallback(
    (targetPage: number) => {
      const clamped = Math.max(1, Math.min(numPages, targetPage));
      const el = pageRefs.current.get(clamped);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        setCurrentPage(clamped);
        triggerIndicator();
      }
    },
    [numPages, triggerIndicator]
  );

  // Keyboard navigation (PageUp, PageDown, ArrowLeft, ArrowRight)
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      if (e.key === "PageDown" || e.key === "ArrowRight") {
        e.preventDefault();
        jumpToPage(currentPage + 1);
      } else if (e.key === "PageUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        jumpToPage(currentPage - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isActive, currentPage, jumpToPage]);

  const handleOpenStreamEdit = useCallback((next: InlineStreamEditState) => {
    setStreamEdit((prev) => {
      // Preserve draftText if this is just the async editableHint update for the same click
      if (
        prev &&
        prev.pageNumber === next.pageNumber &&
        prev.occurrenceIndex === next.occurrenceIndex &&
        prev.originalText === next.originalText &&
        next.editableHint !== null
      ) {
        return { ...prev, editableHint: next.editableHint };
      }
      return next;
    });
  }, []);

  const handleApplyStreamEdit = useCallback(async () => {
    if (!streamEdit || streamEdit.applying) return;
    if (streamEdit.draftText === streamEdit.originalText) {
      setStreamEdit(null);
      return;
    }

    setStreamEdit((prev) => (prev ? { ...prev, applying: true } : null));

    try {
      const modified = await invoke<number[]>("replace_pdf_text_in_stream", {
        bytes: Array.from(pdfBytes),
        pageIndex: streamEdit.pageNumber - 1,
        targetText: streamEdit.originalText,
        occurrenceIndex: streamEdit.occurrenceIndex,
        replacementText: streamEdit.draftText,
      });

      if (scrollContainerRef.current) {
        pendingScrollRef.current = {
          left: scrollContainerRef.current.scrollLeft,
          top: scrollContainerRef.current.scrollTop,
        };
      }
      setStreamEdit(null);
      onCommitPdfBytes?.(new Uint8Array(modified));
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      setStreamEdit(null);
      if (raw.includes("UNSUPPORTED_FONT")) {
        showToast(
          "This PDF text uses an embedded subset font that cannot be edited directly in-place."
        );
      } else {
        showToast(raw);
      }
    }
  }, [streamEdit, pdfBytes, onCommitPdfBytes, showToast]);

  if (loadError) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="rounded-2xl border border-red-400/20 bg-red-500/10 px-6 py-4 text-sm text-red-200 backdrop-blur-xl">
          Failed to render PDF: {loadError}
        </div>
      </div>
    );
  }

  return (
    <div
      onMouseMove={triggerIndicator}
      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      {/* Collapsible Page Management Drawer */}
      {editMode && pageDrawerOpen && (
        <PageManagerDrawer
          pdfDoc={pdfDoc}
          numPages={numPages}
          currentPage={currentPage}
          onJumpToPage={jumpToPage}
          onRotatePage={onRotatePage}
          onMovePage={onMovePage}
          onInsertBlank={onInsertBlank}
          onDeletePage={onDeletePage}
          onClose={onClosePageDrawer}
        />
      )}

      {/* Edge-to-edge scrollable PDF canvas (allows expanding past viewport width cleanly) */}
      <div
        ref={scrollContainerRef}
        onScroll={triggerIndicator}
        className="doc-scroll min-h-0 min-w-0 flex-1 overflow-auto px-4"
      >
        <div
          style={{ width: "max-content", minWidth: "100%" }}
          className="flex min-h-full flex-col items-center"
        >
        <div
          ref={pagesColumnRef}
          data-doc-surface="true"
          style={{
            gap: `${20 * effectiveScale}px`,
            paddingTop: `${24 * effectiveScale}px`,
            paddingBottom: `${24 * effectiveScale}px`,
          }}
          className="relative flex w-max flex-col items-center"
        >
          {pdfDoc &&
            Array.from({ length: numPages }, (_, idx) => {
              const pageNumber = idx + 1;
              return (
                <PdfPageView
                  key={pageNumber}
                  pdfDoc={pdfDoc}
                  pdfBytes={pdfBytes}
                  pageNumber={pageNumber}
                  isTabActive={isActive}
                  currentPage={currentPage}
                  defaultPageSize={basePageSize}
                  displayScale={effectiveScale}
                  rasterScale={rasterScale}
                  isZoomSettled={isZoomSettled}
                  editMode={editMode}
                  activeTool={activeTool}
                  textColor={textColor}
                  textFontSize={textFontSize}
                  highlightColor={highlightColor}
                  textAnnotations={textAnnotations.filter(
                    (t) => t.pageIndex === idx
                  )}
                  boxAnnotations={boxAnnotations.filter(
                    (b) => b.pageIndex === idx
                  )}
                  activeStreamEdit={streamEdit}
                  onOpenStreamEdit={handleOpenStreamEdit}
                  onAddText={onAddText}
                  onUpdateText={onUpdateText}
                  onDeleteText={onDeleteText}
                  onAddBox={onAddBox}
                  onDeleteBox={onDeleteBox}
                  onVisibilityChange={handleVisibilityChange}
                  onPageBaseSize={handlePageBaseSize}
                  registerPageRef={registerPageRef}
                  scrollRoot={scrollContainerRef.current}
                />
              );
            })}

          <DocumentInkLayer
            baseWidth={surfaceDims.width}
            baseHeight={surfaceDims.height}
            ink={ink}
          />
        </div>
        </div>
      </div>

      {/* Clean Floating Glassmorphic Inline Stream Edit Popover */}
      {editMode && streamEdit && (
        <div className="pointer-events-none fixed bottom-20 left-1/2 z-50 -translate-x-1/2">
          <div className="pointer-events-auto flex w-[420px] max-w-[92vw] flex-col gap-2 rounded-2xl border border-white/15 bg-zinc-900/90 p-3 shadow-2xl backdrop-blur-xl">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-medium text-zinc-300">
                Page {streamEdit.pageNumber} · Original:{" "}
                <span className="font-mono text-sky-300">
                  "{streamEdit.originalText}"
                </span>
              </span>
              {streamEdit.editableHint === false && (
                <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                  Subset font
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <input
                autoFocus
                value={streamEdit.draftText}
                onChange={(e) =>
                  setStreamEdit((prev) =>
                    prev ? { ...prev, draftText: e.target.value } : null
                  )
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleApplyStreamEdit();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setStreamEdit(null);
                  }
                }}
                disabled={streamEdit.applying}
                placeholder="Replacement text..."
                className="flex-1 rounded-xl border border-white/15 bg-zinc-950/75 px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-sky-400/70"
              />
              <button
                type="button"
                onClick={handleApplyStreamEdit}
                disabled={streamEdit.applying}
                title="Apply Stream Edit (Enter)"
                className="inline-flex items-center gap-1 rounded-xl bg-sky-500/25 px-3 py-1.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/35 disabled:opacity-40"
              >
                {streamEdit.applying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                Apply
              </button>
              <button
                type="button"
                onClick={() => setStreamEdit(null)}
                disabled={streamEdit.applying}
                title="Cancel (Esc)"
                className="rounded-xl p-1.5 text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Honest Glassmorphic Capability / Error Toast */}
      {streamToast && (
        <div className="pointer-events-none fixed bottom-20 left-1/2 z-50 -translate-x-1/2">
          <div className="pointer-events-auto flex max-w-md items-center gap-2 rounded-2xl border border-amber-400/25 bg-zinc-900/90 px-4 py-2.5 text-xs text-amber-200 shadow-2xl backdrop-blur-xl">
            <span>{streamToast}</span>
            <button
              type="button"
              onClick={() => setStreamToast(null)}
              className="rounded-lg p-0.5 text-amber-300/70 hover:bg-white/10 hover:text-amber-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Auto-fading subtle page indicator */}
      {numPages > 0 && (
        <div
          className={`pointer-events-none fixed right-5 bottom-5 z-20 rounded-full border border-white/10 bg-zinc-900/75 px-3 py-1 text-xs font-medium tabular-nums text-zinc-200 shadow-lg backdrop-blur-xl transition-opacity duration-300 ${
            showPageIndicator ? "opacity-100" : "opacity-0"
          }`}
        >
          {currentPage} / {numPages}
        </div>
      )}
    </div>
  );
}
