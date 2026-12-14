import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import JSZip from "jszip";
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Save,
  SaveAll,
  X,
} from "lucide-react";
import type { ZoomMode } from "../types/pdf";
import type { ViewportInfo } from "../types/viewport";
import { DocumentInkLayer, type InkLayerConfig } from "./DocumentInkLayer";
import { OfficeEngineBanner } from "./OfficeEngineBanner";
import { PdfViewer } from "./PdfViewer";

interface SlideTextBox {
  id: string;
  shapeIndex: number;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  text: string;
  fontSizePt: number;
  color: string;
  align: "left" | "center" | "right";
  bold: boolean;
  italic: boolean;
  bgColor?: string;
}

interface SlideImage {
  id: string;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  url: string;
}

interface ParsedSlide {
  index: number;
  zipPath: string;
  bgColor: string;
  images: SlideImage[];
  textBoxes: SlideTextBox[];
}

interface PptxViewerProps {
  isActive?: boolean;
  isFullscreen?: boolean;
  tabId: string;
  contentRevision: number;
  filePath: string;
  fileBytes: Uint8Array;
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

function getElementsByLocalName(root: Document | Element, localName: string): Element[] {
  const result: Element[] = [];
  const all = root.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === localName) {
      result.push(all[i]);
    }
  }
  return result;
}

function getDirectChildrenByLocalName(parent: Element, localName: string): Element[] {
  const result: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    if (parent.children[i].localName === localName) {
      result.push(parent.children[i]);
    }
  }
  return result;
}

function getFirstDescendant(parent: Element, localName: string): Element | null {
  const all = parent.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === localName) {
      return all[i];
    }
  }
  return null;
}

function parseHexColor(el: Element | null): string | undefined {
  if (!el) return undefined;
  const srgb = getFirstDescendant(el, "srgbClr");
  const val = srgb?.getAttribute("val");
  if (val && /^[0-9A-Fa-f]{6}$/.test(val)) {
    return `#${val}`;
  }
  return undefined;
}

function parseXfrm(spPr: Element | null, slideW: number, slideH: number) {
  if (!spPr) return null;
  const xfrm = getDirectChildrenByLocalName(spPr, "xfrm")[0];
  if (!xfrm) return null;
  const off = getDirectChildrenByLocalName(xfrm, "off")[0];
  const ext = getDirectChildrenByLocalName(xfrm, "ext")[0];
  if (!off || !ext) return null;

  const x = Number(off.getAttribute("x") || 0);
  const y = Number(off.getAttribute("y") || 0);
  const cx = Number(ext.getAttribute("cx") || 0);
  const cy = Number(ext.getAttribute("cy") || 0);
  if (cx <= 0 || cy <= 0) return null;

  return {
    xPct: x / slideW,
    yPct: y / slideH,
    wPct: cx / slideW,
    hPct: cy / slideH,
  };
}

function resolveZipTarget(baseFolder: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = baseFolder.split("/").filter(Boolean);
  for (const seg of target.split("/")) {
    if (seg === "..") {
      parts.pop();
    } else if (seg !== ".") {
      parts.push(seg);
    }
  }
  return parts.join("/");
}

async function parsePptxDeck(bytes: Uint8Array): Promise<{
  zip: JSZip;
  slides: ParsedSlide[];
  slideW: number;
  slideH: number;
  objectUrls: string[];
}> {
  const zip = await JSZip.loadAsync(bytes);
  const parser = new DOMParser();
  const objectUrls: string[] = [];

  let slideW = 9144000;
  let slideH = 5143500;
  let orderedSlidePaths: string[] = [];

  const presFile = zip.file("ppt/presentation.xml");
  if (presFile) {
    const presXml = parser.parseFromString(
      await presFile.async("text"),
      "application/xml"
    );
    const sldSz = getElementsByLocalName(presXml, "sldSz")[0];
    if (sldSz) {
      slideW = Number(sldSz.getAttribute("cx") || slideW);
      slideH = Number(sldSz.getAttribute("cy") || slideH);
    }

    const presRelsFile = zip.file("ppt/_rels/presentation.xml.rels");
    if (presRelsFile) {
      const relsXml = parser.parseFromString(
        await presRelsFile.async("text"),
        "application/xml"
      );
      const relMap = new Map<string, string>();
      for (const rel of getElementsByLocalName(relsXml, "Relationship")) {
        const id = rel.getAttribute("Id");
        const target = rel.getAttribute("Target");
        if (id && target) {
          relMap.set(id, resolveZipTarget("ppt", target));
        }
      }

      for (const sldId of getElementsByLocalName(presXml, "sldId")) {
        const rId =
          sldId.getAttribute("r:id") ||
          sldId.getAttributeNS(
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
            "id"
          );
        if (rId && relMap.has(rId)) {
          orderedSlidePaths.push(relMap.get(rId)!);
        }
      }
    }
  }

  if (orderedSlidePaths.length === 0) {
    orderedSlidePaths = Object.keys(zip.files)
      .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0);
        const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0);
        return na - nb;
      });
  }

  const slides: ParsedSlide[] = [];

  for (let sIdx = 0; sIdx < orderedSlidePaths.length; sIdx++) {
    const slidePath = orderedSlidePaths[sIdx];
    const slideFile = zip.file(slidePath);
    if (!slideFile) continue;

    const slideXml = parser.parseFromString(
      await slideFile.async("text"),
      "application/xml"
    );

    // Load slide relationships for embedded images
    const fileName = slidePath.split("/").pop() || "";
    const relsPath = `ppt/slides/_rels/${fileName}.rels`;
    const mediaRelMap = new Map<string, string>();
    const relsFile = zip.file(relsPath);
    if (relsFile) {
      const relsXml = parser.parseFromString(
        await relsFile.async("text"),
        "application/xml"
      );
      for (const rel of getElementsByLocalName(relsXml, "Relationship")) {
        const id = rel.getAttribute("Id");
        const target = rel.getAttribute("Target");
        if (id && target) {
          mediaRelMap.set(id, resolveZipTarget("ppt/slides", target));
        }
      }
    }

    const bgEl = getElementsByLocalName(slideXml, "bg")[0] || null;
    const bgColor = parseHexColor(bgEl) || "#ffffff";

    const images: SlideImage[] = [];
    for (const pic of getElementsByLocalName(slideXml, "pic")) {
      const spPr = getDirectChildrenByLocalName(pic, "spPr")[0] || null;
      const box = parseXfrm(spPr, slideW, slideH);
      const blip = getFirstDescendant(pic, "blip");
      const rId =
        blip?.getAttribute("r:embed") ||
        blip?.getAttributeNS(
          "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
          "embed"
        );
      if (box && rId && mediaRelMap.has(rId)) {
        const mediaPath = mediaRelMap.get(rId)!;
        const mediaFile = zip.file(mediaPath);
        if (mediaFile) {
          const blob = await mediaFile.async("blob");
          const url = URL.createObjectURL(blob);
          objectUrls.push(url);
          images.push({
            id: `img-${sIdx}-${images.length}`,
            ...box,
            url,
          });
        }
      }
    }

    const textBoxes: SlideTextBox[] = [];
    const spElements = getElementsByLocalName(slideXml, "sp");
    spElements.forEach((sp, shapeIndex) => {
      const spPr = getDirectChildrenByLocalName(sp, "spPr")[0] || null;
      const box = parseXfrm(spPr, slideW, slideH);
      const txBody = getDirectChildrenByLocalName(sp, "txBody")[0] || null;
      if (!box || !txBody) return;

      const paragraphs = getDirectChildrenByLocalName(txBody, "p");
      const lines: string[] = [];
      let fontSizePt = 18;
      let color = "#18181b";
      let align: "left" | "center" | "right" = "left";
      let bold = false;
      let italic = false;
      let styledFound = false;

      for (const p of paragraphs) {
        const pPr = getDirectChildrenByLocalName(p, "pPr")[0];
        const algn = pPr?.getAttribute("algn");
        if (!styledFound && algn) {
          if (algn === "ctr") align = "center";
          else if (algn === "r") align = "right";
        }

        let lineText = "";
        for (let i = 0; i < p.children.length; i++) {
          const child = p.children[i];
          if (child.localName === "r" || child.localName === "fld") {
            const rPr = getDirectChildrenByLocalName(child, "rPr")[0] || null;
            if (!styledFound && rPr) {
              const sz = Number(rPr.getAttribute("sz") || 0);
              if (sz > 0) fontSizePt = sz / 100;
              if (rPr.getAttribute("b") === "1") bold = true;
              if (rPr.getAttribute("i") === "1") italic = true;
              const runColor = parseHexColor(rPr);
              if (runColor) color = runColor;
              styledFound = true;
            }
            const tEl = getDirectChildrenByLocalName(child, "t")[0];
            if (tEl?.textContent) {
              lineText += tEl.textContent;
            }
          } else if (child.localName === "br") {
            lineText += "\n";
          }
        }
        lines.push(lineText);
      }

      const combinedText = lines.join("\n");
      const solidFill = spPr
        ? getDirectChildrenByLocalName(spPr, "solidFill")[0] || null
        : null;
      const bgShape = parseHexColor(solidFill);

      textBoxes.push({
        id: `sp-${sIdx}-${shapeIndex}`,
        shapeIndex,
        ...box,
        text: combinedText,
        fontSizePt,
        color,
        align,
        bold,
        italic,
        bgColor: bgShape,
      });
    });

    slides.push({
      index: sIdx,
      zipPath: slidePath,
      bgColor,
      images,
      textBoxes,
    });
  }

  return { zip, slides, slideW, slideH, objectUrls };
}

const NOOP = () => {};

export function PptxViewer({
  isActive = true,
  isFullscreen = false,
  tabId,
  contentRevision,
  filePath,
  fileBytes,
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
}: PptxViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const slideRef = useRef<HTMLDivElement | null>(null);
  const zipRef = useRef<JSZip | null>(null);
  const fadeTimerRef = useRef<number | null>(null);
  const onEffectiveScaleChangeRef = useRef(onEffectiveScaleChange);
  const onViewportInfoRef = useRef(onViewportInfo);
  const filePathRef = useRef(filePath);

  useEffect(() => {
    filePathRef.current = filePath;
  }, [filePath]);
  useEffect(() => {
    onEffectiveScaleChangeRef.current = onEffectiveScaleChange;
  }, [onEffectiveScaleChange]);
  useEffect(() => {
    onViewportInfoRef.current = onViewportInfo;
  }, [onViewportInfo]);

  const [printPdfBytes, setPrintPdfBytes] = useState<Uint8Array | null>(null);
  const [convertingPrintLayout, setConvertingPrintLayout] = useState(false);
  const [engineMissing, setEngineMissing] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [engineReloadTick, setEngineReloadTick] = useState(0);

  const [slides, setSlides] = useState<ParsedSlide[]>([]);
  const [slideAspect, setSlideAspect] = useState(16 / 9);
  const [currentSlideIdx, setCurrentSlideIdx] = useState(0);
  const [activeBoxId, setActiveBoxId] = useState<string | null>(null);
  const [containerSize, setContainerSize] = useState({ width: 960, height: 640 });
  const [showIndicator, setShowIndicator] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  // View Mode: attempt Print-Layout PDF conversion via LibreOffice engine if available
  useEffect(() => {
    if (editMode) return;
    let cancelled = false;
    setConvertingPrintLayout(true);
    setPrintPdfBytes(null);
    setEngineMissing(false);

    invoke<number[]>("convert_office_to_pdf_bytes", { path: filePathRef.current })
      .then((bytes) => {
        if (!cancelled) {
          setPrintPdfBytes(new Uint8Array(bytes));
          setEngineMissing(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPrintPdfBytes(null);
          invoke<{ installed: boolean; source: string }>("get_office_engine_status")
            .then((st) => {
              if (!cancelled) setEngineMissing(!st.installed);
            })
            .catch(() => {});
        }
      })
      .finally(() => {
        if (!cancelled) setConvertingPrintLayout(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tabId, contentRevision, editMode, engineReloadTick]);

  const triggerIndicator = useCallback(() => {
    setShowIndicator(true);
    if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
    fadeTimerRef.current = window.setTimeout(() => {
      setShowIndicator(false);
    }, 1500);
  }, []);

  useEffect(() => {
    return () => {
      if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let urlsToRevoke: string[] = [];

    parsePptxDeck(fileBytes)
      .then((res) => {
        if (cancelled) {
          res.objectUrls.forEach((u) => URL.revokeObjectURL(u));
          return;
        }
        urlsToRevoke = res.objectUrls;
        zipRef.current = res.zip;
        setSlides(res.slides);
        setSlideAspect(res.slideW / res.slideH || 16 / 9);
        setCurrentSlideIdx((prev) =>
          Math.max(0, Math.min(prev, Math.max(0, res.slides.length - 1)))
        );
        setActiveBoxId(null);
        setParseError(null);
        onDirtyChange(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setParseError(
            err instanceof Error ? err.message : "Failed to open PPTX"
          );
        }
      });

    return () => {
      cancelled = true;
      urlsToRevoke.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [fileBytes, onDirtyChange]);

  useEffect(() => {
    const el = containerRef.current;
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

  const baseSlideW = 960;
  const baseSlideH = Math.round(baseSlideW / slideAspect);

  const availW = Math.max(240, containerSize.width - 72);
  const availH = Math.max(200, containerSize.height - 96);
  const fitWidthScale = Math.max(0.35, Math.min(2.5, availW / baseSlideW));
  const fitHeightScale = Math.max(
    0.35,
    Math.min(2.5, Math.min(availW / baseSlideW, availH / baseSlideH))
  );

  const effectiveScale = (() => {
    if (zoomMode === "fit-width") return fitWidthScale;
    if (zoomMode === "fit-page") return fitHeightScale;
    return customScale;
  })();

  useEffect(() => {
    onEffectiveScaleChangeRef.current(effectiveScale);
  }, [effectiveScale]);

  useEffect(() => {
    onViewportInfoRef.current({
      scrollEl: containerRef.current,
      contentEl: slideRef.current,
      fitWidthScale,
      fitHeightScale,
    });
  }, [fitWidthScale, fitHeightScale, currentSlideIdx, slides.length]);

  const goToSlide = useCallback(
    (idx: number) => {
      if (slides.length === 0) return;
      const clamped = Math.max(0, Math.min(slides.length - 1, idx));
      setCurrentSlideIdx(clamped);
      setActiveBoxId(null);
      triggerIndicator();
    },
    [slides.length, triggerIndicator]
  );

  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        goToSlide(currentSlideIdx + 1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        goToSlide(currentSlideIdx - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isActive, currentSlideIdx, goToSlide]);

  const updateBoxText = (slideIdx: number, boxId: string, nextText: string) => {
    setSlides((prev) =>
      prev.map((slide, i) =>
        i === slideIdx
          ? {
              ...slide,
              textBoxes: slide.textBoxes.map((b) =>
                b.id === boxId ? { ...b, text: nextText } : b
              ),
            }
          : slide
      )
    );
    onDirtyChange(true);
  };

  const buildPptxBytes = useCallback(async (): Promise<Uint8Array> => {
    const zip = zipRef.current;
    if (!zip) return fileBytes;

    const parser = new DOMParser();
    const serializer = new XMLSerializer();
    const DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";

    for (const slide of slides) {
      const slideFile = zip.file(slide.zipPath);
      if (!slideFile) continue;

      const xmlDoc = parser.parseFromString(
        await slideFile.async("text"),
        "application/xml"
      );
      const spElements = getElementsByLocalName(xmlDoc, "sp");

      for (const box of slide.textBoxes) {
        const sp = spElements[box.shapeIndex];
        if (!sp) continue;
        const txBody = getDirectChildrenByLocalName(sp, "txBody")[0];
        if (!txBody) continue;

        const existingPs = getDirectChildrenByLocalName(txBody, "p");
        const templateP = existingPs[0];
        const templatePPr = templateP
          ? getDirectChildrenByLocalName(templateP, "pPr")[0]?.cloneNode(true)
          : null;
        const templateRun = templateP
          ? getDirectChildrenByLocalName(templateP, "r")[0]
          : null;
        const templateRPr = templateRun
          ? getDirectChildrenByLocalName(templateRun, "rPr")[0]?.cloneNode(true)
          : null;
        const templateEndParaRPr = templateP
          ? getDirectChildrenByLocalName(templateP, "endParaRPr")[0]?.cloneNode(
              true
            )
          : null;

        for (const p of existingPs) {
          txBody.removeChild(p);
        }

        const lines = box.text.split("\n");
        for (const line of lines) {
          const pEl = xmlDoc.createElementNS(DRAWING_NS, "a:p");
          if (templatePPr) {
            pEl.appendChild(templatePPr.cloneNode(true));
          }
          const rEl = xmlDoc.createElementNS(DRAWING_NS, "a:r");
          if (templateRPr) {
            rEl.appendChild(templateRPr.cloneNode(true));
          }
          const tEl = xmlDoc.createElementNS(DRAWING_NS, "a:t");
          tEl.textContent = line;
          rEl.appendChild(tEl);
          pEl.appendChild(rEl);
          if (templateEndParaRPr) {
            pEl.appendChild(templateEndParaRPr.cloneNode(true));
          }
          txBody.appendChild(pEl);
        }
      }

      zip.file(slide.zipPath, serializer.serializeToString(xmlDoc));
    }

    return await zip.generateAsync({ type: "uint8array" });
  }, [fileBytes, slides]);

  const handleSave = useCallback(async () => {
    const out = await buildPptxBytes();
    await onSaveBytes(out);
  }, [buildPptxBytes, onSaveBytes]);

  const handleSaveAs = useCallback(async () => {
    const out = await buildPptxBytes();
    await onSaveAsBytes(out);
  }, [buildPptxBytes, onSaveAsBytes]);

  useEffect(() => {
    if (!editMode) {
      registerSaveHandlers(null);
      return;
    }
    registerSaveHandlers({ save: handleSave, saveAs: handleSaveAs });
    return () => registerSaveHandlers(null);
  }, [editMode, handleSave, handleSaveAs, registerSaveHandlers]);

  if (!editMode && convertingPrintLayout) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="inline-flex items-center gap-2.5 rounded-full border border-white/10 bg-zinc-900/75 px-5 py-2.5 text-xs font-medium text-zinc-200 shadow-xl backdrop-blur-xl">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
          Rendering Print Layout...
        </div>
      </div>
    );
  }

  if (!editMode && printPdfBytes) {
    return (
      <PdfViewer
        isActive={isActive}
        pdfBytes={printPdfBytes}
        zoomMode={zoomMode}
        customScale={customScale}
        onEffectiveScaleChange={onEffectiveScaleChange}
        onViewportInfo={onViewportInfo}
        editMode={false}
        activeTool="select"
        textColor="#111827"
        textFontSize={16}
        highlightColor="#facc15"
        textAnnotations={[]}
        boxAnnotations={[]}
        onAddText={NOOP}
        onUpdateText={NOOP}
        onDeleteText={NOOP}
        onAddBox={NOOP}
        onDeleteBox={NOOP}
        pageDrawerOpen={false}
        onClosePageDrawer={NOOP}
        onRotatePage={NOOP}
        onMovePage={NOOP}
        onInsertBlank={NOOP}
        onDeletePage={NOOP}
        ink={ink}
      />
    );
  }

  if (parseError) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="rounded-2xl border border-red-400/20 bg-red-500/10 px-6 py-4 text-sm text-red-200 backdrop-blur-xl">
          Failed to open presentation: {parseError}
        </div>
      </div>
    );
  }

  const currentSlide = slides[currentSlideIdx];
  const displayW = Math.round(baseSlideW * effectiveScale);
  const displayH = Math.round(baseSlideH * effectiveScale);

  return (
    <div
      ref={containerRef}
      onMouseMove={triggerIndicator}
      className="doc-scroll relative min-h-0 min-w-0 flex-1 overflow-auto p-6"
    >
      {!editMode && engineMissing && !bannerDismissed && (
        <OfficeEngineBanner
          isFullscreen={isFullscreen}
          onEngineInstalled={() => {
            setEngineMissing(false);
            setEngineReloadTick((n) => n + 1);
          }}
          onDismiss={() => setBannerDismissed(true)}
        />
      )}
      {/* Floating Edit Bar for PPTX */}
      {editMode && slides.length > 0 && (
        <div
          className={`pointer-events-none fixed left-1/2 z-40 -translate-x-1/2 ${
            isFullscreen ? "top-14" : "top-20"
          }`}
        >
          <div className="pointer-events-auto flex items-center gap-2 rounded-2xl border border-white/10 bg-zinc-900/85 px-3 py-1.5 shadow-2xl backdrop-blur-xl">
            <span className="text-xs font-medium text-zinc-300">
              Click any text box to edit · Slide {currentSlideIdx + 1} /{" "}
              {slides.length}
            </span>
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

      {/* Slide Viewport */}
      {currentSlide && (
        <div
          style={{
            width: "max-content",
            minWidth: "100%",
            minHeight: "100%",
          }}
          className="flex items-center justify-center"
        >
        <div
          ref={slideRef}
          data-doc-surface="true"
          style={{
            width: displayW,
            height: displayH,
            backgroundColor: currentSlide.bgColor,
          }}
          className="relative shrink-0 overflow-hidden rounded-xl shadow-2xl ring-1 ring-white/15"
        >
          {currentSlide.images.map((img) => (
            <img
              key={img.id}
              src={img.url}
              alt=""
              draggable={false}
              style={{
                left: `${img.xPct * 100}%`,
                top: `${img.yPct * 100}%`,
                width: `${img.wPct * 100}%`,
                height: `${img.hPct * 100}%`,
              }}
              className="pointer-events-none absolute object-contain"
            />
          ))}

          {currentSlide.textBoxes.map((box) => {
            const isEditingBox = editMode && activeBoxId === box.id;
            const fontSizePx = Math.max(
              10,
              box.fontSizePt * 1.333 * effectiveScale
            );

            return (
              <div
                key={box.id}
                onClick={() => {
                  if (editMode) setActiveBoxId(box.id);
                }}
                style={{
                  left: `${box.xPct * 100}%`,
                  top: `${box.yPct * 100}%`,
                  width: `${box.wPct * 100}%`,
                  height: `${box.hPct * 100}%`,
                  backgroundColor: box.bgColor,
                }}
                className={`absolute overflow-hidden p-1.5 ${
                  editMode
                    ? "cursor-text rounded ring-1 ring-sky-400/40 hover:ring-sky-400"
                    : "select-text"
                }`}
              >
                {isEditingBox ? (
                  <textarea
                    autoFocus
                    value={box.text}
                    onChange={(e) =>
                      updateBoxText(currentSlide.index, box.id, e.target.value)
                    }
                    onBlur={() => setActiveBoxId(null)}
                    style={{
                      fontSize: `${fontSizePx}px`,
                      color: box.color,
                      textAlign: box.align,
                      fontWeight: box.bold ? 700 : 400,
                      fontStyle: box.italic ? "italic" : "normal",
                      lineHeight: 1.25,
                    }}
                    className="h-full w-full resize-none bg-transparent outline-none"
                  />
                ) : (
                  <div
                    style={{
                      fontSize: `${fontSizePx}px`,
                      color: box.color,
                      textAlign: box.align,
                      fontWeight: box.bold ? 700 : 400,
                      fontStyle: box.italic ? "italic" : "normal",
                      lineHeight: 1.25,
                    }}
                    className="h-full w-full whitespace-pre-wrap break-words"
                  >
                    {box.text}
                  </div>
                )}
              </div>
            );
          })}
          <DocumentInkLayer
            baseWidth={baseSlideW}
            baseHeight={baseSlideH}
            ink={ink}
          />
        </div>
        </div>
      )}

      {/* Subtle Hover Navigation Arrows */}
      {slides.length > 1 && (
        <>
          <button
            type="button"
            onClick={() => goToSlide(currentSlideIdx - 1)}
            disabled={currentSlideIdx === 0}
            title="Previous Slide (Left Arrow)"
            className={`fixed left-4 top-1/2 z-20 -translate-y-1/2 rounded-full border border-white/10 bg-zinc-900/75 p-2 text-zinc-200 shadow-lg backdrop-blur-xl transition-all hover:bg-zinc-800/90 disabled:opacity-20 ${
              showIndicator ? "opacity-100" : "opacity-0"
            }`}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => goToSlide(currentSlideIdx + 1)}
            disabled={currentSlideIdx === slides.length - 1}
            title="Next Slide (Right Arrow)"
            className={`fixed right-4 top-1/2 z-20 -translate-y-1/2 rounded-full border border-white/10 bg-zinc-900/75 p-2 text-zinc-200 shadow-lg backdrop-blur-xl transition-all hover:bg-zinc-800/90 disabled:opacity-20 ${
              showIndicator ? "opacity-100" : "opacity-0"
            }`}
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </>
      )}

      {/* Auto-fading slide counter */}
      {slides.length > 0 && (
        <div
          className={`pointer-events-none fixed right-5 bottom-5 z-20 rounded-full border border-white/10 bg-zinc-900/75 px-3 py-1 text-xs font-medium tabular-nums text-zinc-200 shadow-lg backdrop-blur-xl transition-opacity duration-300 ${
            showIndicator ? "opacity-100" : "opacity-0"
          }`}
        >
          {currentSlideIdx + 1} / {slides.length}
        </div>
      )}
    </div>
  );
}
