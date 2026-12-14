import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Edit3,
  FileText,
  FolderOpen,
  Maximize2,
  Minimize2,
  Minus,
  MoreHorizontal,
  MoveHorizontal,
  MoveVertical,
  Pencil,
  Plus,
  Square,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { InkLayerConfig } from "./components/DocumentInkLayer";
import { DocxViewer } from "./components/DocxViewer";
import { DrawingOverlay } from "./components/DrawingOverlay";
import { PdfEditBar } from "./components/PdfEditBar";
import { PdfViewer } from "./components/PdfViewer";
import { PptxViewer } from "./components/PptxViewer";
import { TabSwitcherModal } from "./components/TabSwitcherModal";
import { XlsxViewer } from "./components/XlsxViewer";
import type { EditTool } from "./types/pdf";
import type { DrawStroke, DrawTool, OpenDocTab } from "./types/tab";
import type { ViewportInfo } from "./types/viewport";
import {
  commitAnnotationsToPdf,
  deletePageInPdf,
  insertBlankPageInPdf,
  movePageInPdf,
  rotatePageInPdf,
} from "./utils/pdfEdits";
import {
  applyMagneticZoomSnap,
  getZoomScaleBounds,
} from "./utils/zoomSnap";
import "./App.css";

type SaveHandlers = {
  save: () => Promise<void>;
  saveAs: () => Promise<void>;
};

const SUPPORTED_EXTENSIONS = ["pdf", "docx", "xlsx", "xls", "csv", "pptx"];

function parseFileMeta(filePath: string) {
  const normalized = filePath.replace(/\\/g, "/");
  const name = normalized.split("/").pop() || filePath;
  const dotIndex = name.lastIndexOf(".");
  const extension = dotIndex > 0 ? name.slice(dotIndex + 1).toUpperCase() : "FILE";
  return { name, path: filePath, extension };
}

function isTabDirty(tab: OpenDocTab): boolean {
  if (tab.extension === "PDF") {
    return (
      tab.structuralDirty ||
      tab.textAnnotations.length > 0 ||
      tab.boxAnnotations.length > 0
    );
  }
  return tab.nonPdfDirty;
}

const DEFAULT_VIEWPORT: ViewportInfo = {
  scrollEl: null,
  contentEl: null,
  fitWidthScale: 1,
  fitHeightScale: 1,
};

function App() {
  const [tabs, setTabs] = useState<OpenDocTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [pillExpanded, setPillExpanded] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [drawTool, setDrawTool] = useState<DrawTool>("pen");
  const [drawColor, setDrawColor] = useState("#ef4444");
  const [drawStrokeSize, setDrawStrokeSize] = useState(5);
  const [laserDurationSec, setLaserDurationSec] = useState(2.5);
  const [drawSizeIndicator, setDrawSizeIndicator] = useState<string | null>(null);
  const [emptyStrokes, setEmptyStrokes] = useState<DrawStroke[]>([]);
  const [rightMenuOpen, setRightMenuOpen] = useState(false);
  const [topTabBarOpen, setTopTabBarOpen] = useState(false);

  // Alt+Tab switcher modal state
  const [altTabState, setAltTabState] = useState<{
    open: boolean;
    selectedIndex: number;
  }>({ open: false, selectedIndex: 0 });

  // Active tab viewport info + snap indicator
  const [snapIndicator, setSnapIndicator] = useState<string | null>(null);
  const [activeViewport, setActiveViewport] =
    useState<ViewportInfo>(DEFAULT_VIEWPORT);

  // PDF Edit bar controls ("direct-text" selected by default in Edit Mode)
  const [activeTool, setActiveTool] = useState<EditTool>("direct-text");
  const [textFontSize, setTextFontSize] = useState(16);
  const [textColor, setTextColor] = useState("#111827");
  const [highlightColor, setHighlightColor] = useState("#facc15");
  const [pageDrawerOpen, setPageDrawerOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const viewportMapRef = useRef<Map<string, ViewportInfo>>(new Map());
  const saveHandlersMapRef = useRef<Map<string, SaveHandlers>>(new Map());
  const closeRightMenuTimerRef = useRef<number | null>(null);
  const closeTopBarTimerRef = useRef<number | null>(null);
  const collapsePillTimerRef = useRef<number | null>(null);
  const snapTimerRef = useRef<number | null>(null);
  const sizeTimerRef = useRef<number | null>(null);
  const pinchCommitTimerRef = useRef<number | null>(null);
  const pinchRafRef = useRef<number | null>(null);
  const lastPinchTimeRef = useRef<number>(0);
  const isPinchingRef = useRef<boolean>(false);
  const altHeldRef = useRef<boolean>(false);
  const isFullscreenRef = useRef<boolean>(false);
  const topTabBarOpenRef = useRef<boolean>(false);
  const lastSentAltTabInterceptRef = useRef<boolean | null>(null);
  const ctrlTabOpenRef = useRef<boolean>(false);
  const lastContextMenuRef = useRef<number>(0);
  const virtualZoomRef = useRef<number>(1.0);
  const lastSnappedLabelRef = useRef<string | null>(null);
  const liveZoomBadgeRef = useRef<HTMLDivElement | null>(null);
  const pillZoomReadoutRef = useRef<HTMLSpanElement | null>(null);
  const drawerZoomReadoutRef = useRef<HTMLSpanElement | null>(null);
  const pinchSessionRef = useRef<{
    tabId: string;
    baseScale: number;
    liveScale: number;
    rawScale: number;
    vpCenterX: number;
    vpCenterY: number;
    localAnchorX: number;
    localAnchorY: number;
    surfaceEl: HTMLElement;
    scrollEl: HTMLElement;
    lastSnappedLabel: string | null;
  } | null>(null);
  const pendingZoomCommitRef = useRef<{
    tabId: string;
    baseScale: number;
    localAnchorX: number;
    localAnchorY: number;
    vpCenterX: number;
    vpCenterY: number;
    surfaceEl: HTMLElement;
    scrollEl: HTMLElement;
  } | null>(null);

  const tabsRef = useRef(tabs);
  const activeTabIdRef = useRef(activeTabId);
  const altTabStateRef = useRef(altTabState);
  const drawModeRef = useRef(drawMode);
  const drawToolRef = useRef(drawTool);

  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);
  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);
  useEffect(() => {
    altTabStateRef.current = altTabState;
  }, [altTabState]);
  useEffect(() => {
    isFullscreenRef.current = isFullscreen;
  }, [isFullscreen]);
  useEffect(() => {
    topTabBarOpenRef.current = topTabBarOpen;
  }, [topTabBarOpen]);
  useEffect(() => {
    drawModeRef.current = drawMode;
  }, [drawMode]);
  useEffect(() => {
    drawToolRef.current = drawTool;
  }, [drawTool]);

  const appWindow = useMemo(() => getCurrentWindow(), []);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || null,
    [tabs, activeTabId]
  );

  const activeTabRef = useRef(activeTab);
  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  const updateTabById = useCallback(
    (tabId: string, updater: (tab: OpenDocTab) => OpenDocTab) => {
      setTabs((prev) => prev.map((t) => (t.id === tabId ? updater(t) : t)));
    },
    []
  );

  const updateActiveTab = useCallback(
    (updater: (tab: OpenDocTab) => OpenDocTab) => {
      const id = activeTabIdRef.current;
      if (!id) return;
      updateTabById(id, updater);
    },
    [updateTabById]
  );

  const ext = activeTab?.extension || "";
  const isPdf = ext === "PDF" && activeTab !== null;
  const isDocx = ext === "DOCX" && activeTab !== null;
  const isSpreadsheet =
    (ext === "XLSX" || ext === "XLS" || ext === "CSV") && activeTab !== null;
  const isPptx = ext === "PPTX" && activeTab !== null;
  const isZoomable = isPdf || isDocx || isPptx || isSpreadsheet;
  const hasUnsavedChanges = activeTab ? isTabDirty(activeTab) : false;

  const registerTabSaveHandlers = useCallback(
    (tabId: string, handlers: SaveHandlers | null) => {
      if (handlers) {
        saveHandlersMapRef.current.set(tabId, handlers);
      } else {
        saveHandlersMapRef.current.delete(tabId);
      }
    },
    []
  );

  const handleTabViewportInfo = useCallback(
    (tabId: string, info: ViewportInfo) => {
      viewportMapRef.current.set(tabId, info);
      if (tabId === activeTabIdRef.current) {
        setActiveViewport(info);
      }
    },
    []
  );

  const handleTabEffectiveScaleChange = useCallback(
    (tabId: string, scale: number) => {
      if (tabId === activeTabIdRef.current && !isPinchingRef.current) {
        virtualZoomRef.current = scale;
      }
      updateTabById(tabId, (tab) =>
        Math.abs(tab.effectiveScale - scale) < 0.0005
          ? tab
          : { ...tab, effectiveScale: scale }
      );
    },
    [updateTabById]
  );

  const syncFullscreenTabBarIntercept = useCallback(
    (
      fullscreen: boolean,
      tabCount: number,
      barOpen: boolean,
      switcherOpen: boolean
    ) => {
      const active = fullscreen && tabCount > 1 && (barOpen || switcherOpen);
      if (lastSentAltTabInterceptRef.current === active) return;
      lastSentAltTabInterceptRef.current = active;
      invoke("set_fullscreen_tab_bar_active", { active }).catch(() => {});
    },
    []
  );

  const showSnapBadge = useCallback((label: string) => {
    setSnapIndicator(label);
    if (snapTimerRef.current !== null) {
      window.clearTimeout(snapTimerRef.current);
    }
    snapTimerRef.current = window.setTimeout(() => {
      setSnapIndicator(null);
      snapTimerRef.current = null;
    }, 1100);
  }, []);

  const showSizeBadge = useCallback((toolName: DrawTool, size: number) => {
    const labelMap: Record<DrawTool, string> = {
      pen: "Pen",
      highlighter: "Highlight",
      laser: "Laser",
      eraser: "Eraser",
    };
    setDrawSizeIndicator(
      `${labelMap[toolName]} · ${size.toFixed(1).replace(/\.0$/, "")}px`
    );
    if (sizeTimerRef.current !== null) {
      window.clearTimeout(sizeTimerRef.current);
    }
    sizeTimerRef.current = window.setTimeout(() => {
      setDrawSizeIndicator(null);
      sizeTimerRef.current = null;
    }, 900);
  }, []);

  useEffect(() => {
    return () => {
      if (snapTimerRef.current !== null) window.clearTimeout(snapTimerRef.current);
      if (sizeTimerRef.current !== null) window.clearTimeout(sizeTimerRef.current);
      if (collapsePillTimerRef.current !== null)
        window.clearTimeout(collapsePillTimerRef.current);
      if (pinchCommitTimerRef.current !== null)
        window.clearTimeout(pinchCommitTimerRef.current);
      if (pinchRafRef.current !== null)
        window.cancelAnimationFrame(pinchRafRef.current);
    };
  }, []);

  // Reset virtualZoomRef ONLY when switching tabs (never on zoomMode/effectiveScale updates during pinch)
  useEffect(() => {
    if (!activeTab) {
      setActiveViewport(DEFAULT_VIEWPORT);
      virtualZoomRef.current = 1.0;
      return;
    }
    const vp = viewportMapRef.current.get(activeTab.id) || DEFAULT_VIEWPORT;
    setActiveViewport(vp);
    virtualZoomRef.current =
      activeTab.zoomMode === "custom"
        ? activeTab.customScale
        : activeTab.effectiveScale;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.id]);

  // Keep activeViewport up to date when viewportInfo resolves after tab load
  useEffect(() => {
    if (activeTab) {
      const vp = viewportMapRef.current.get(activeTab.id);
      if (vp) setActiveViewport(vp);
    }
  }, [activeTab?.id, activeTab?.effectiveScale]);

  const switchToTab = useCallback((targetId: string) => {
    const currentId = activeTabIdRef.current;
    if (currentId === targetId) return;

    const targetTab = tabsRef.current.find((t) => t.id === targetId);
    if (targetTab) {
      virtualZoomRef.current =
        targetTab.zoomMode === "custom"
          ? targetTab.customScale
          : targetTab.effectiveScale;
    }

    setActiveTabId(targetId);
    setActiveViewport(viewportMapRef.current.get(targetId) || DEFAULT_VIEWPORT);
    setEditMode(false);
    setPageDrawerOpen(false);
    setFileError(null);
  }, []);

  const closeTab = useCallback((tabId: string) => {
    const currentTabs = tabsRef.current;
    const idx = currentTabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    viewportMapRef.current.delete(tabId);
    saveHandlersMapRef.current.delete(tabId);

    const nextTabs = currentTabs.filter((t) => t.id !== tabId);
    setTabs(nextTabs);

    if (activeTabIdRef.current === tabId) {
      if (nextTabs.length === 0) {
        setActiveTabId(null);
        setActiveViewport(DEFAULT_VIEWPORT);
        setEditMode(false);
        setPageDrawerOpen(false);
      } else {
        const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)];
        setActiveTabId(fallback.id);
        setActiveViewport(
          viewportMapRef.current.get(fallback.id) || DEFAULT_VIEWPORT
        );
        setEditMode(false);
        setPageDrawerOpen(false);
      }
    }
  }, []);

  const loadFile = useCallback(
    async (path: string | null | undefined) => {
      if (!path || !path.trim()) return;
      const trimmed = path.trim();
      const normIncoming = trimmed.replace(/\\/g, "/").toLowerCase();

      const existing = tabsRef.current.find(
        (t) => t.path.replace(/\\/g, "/").toLowerCase() === normIncoming
      );
      if (existing) {
        switchToTab(existing.id);
        setPillExpanded(false);
        return;
      }

      const info = parseFileMeta(trimmed);
      setPillExpanded(false);
      setFileError(null);

      if (!SUPPORTED_EXTENSIONS.includes(info.extension.toLowerCase())) {
        setFileError(`Unsupported file extension: .${info.extension}`);
        return;
      }

      setLoadingFile(true);
      try {
        const bytes = await invoke<number[]>("read_file_bytes", { path: trimmed });
        const newTab: OpenDocTab = {
          id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: info.name,
          path: info.path,
          extension: info.extension,
          contentRevision: 1,
          bytes: new Uint8Array(bytes),
          zoomMode: "fit-width",
          customScale: 1.0,
          effectiveScale: 1.0,
          scrollLeft: 0,
          scrollTop: 0,
          strokes: [],
          textAnnotations: [],
          boxAnnotations: [],
          structuralDirty: false,
          nonPdfDirty: false,
        };

        setTabs((prev) => [...prev, newTab]);
        setActiveTabId(newTab.id);
        setEditMode(false);
        setPageDrawerOpen(false);
        setActiveTool("direct-text");
      } catch (err) {
        setFileError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingFile(false);
      }
    },
    [switchToTab]
  );

  const handleOpenFile = useCallback(async () => {
    try {
      const selected = await openDialog({
        multiple: false,
        filters: [
          {
            name: "Documents",
            extensions: SUPPORTED_EXTENSIONS,
          },
        ],
      });
      if (typeof selected === "string") {
        await loadFile(selected);
      }
    } catch (err) {
      console.error("Failed to open file dialog:", err);
    }
  }, [loadFile]);

  const writeBytesToPath = useCallback(
    async (tabId: string, targetPath: string, bytes: Uint8Array) => {
      setIsSaving(true);
      try {
        await invoke("write_file_bytes", {
          path: targetPath,
          bytes: Array.from(bytes),
        });
        const meta = parseFileMeta(targetPath);
        updateTabById(tabId, (tab) => ({
          ...tab,
          name: meta.name,
          path: meta.path,
          extension: meta.extension,
          contentRevision: tab.contentRevision + 1,
          bytes,
          textAnnotations: [],
          boxAnnotations: [],
          structuralDirty: false,
          nonPdfDirty: false,
        }));
      } catch (err) {
        console.error("Failed to save document:", err);
      } finally {
        setIsSaving(false);
      }
    },
    [updateTabById]
  );

  const saveBytesToCurrentTab = useCallback(
    async (tabId: string, bytes: Uint8Array) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return;
      await writeBytesToPath(tabId, tab.path, bytes);
    },
    [writeBytesToPath]
  );

  const saveBytesAsNewTabFile = useCallback(
    async (tabId: string, bytes: Uint8Array) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return;
      const lowerExt = tab.extension.toLowerCase();
      try {
        const target = await saveDialog({
          defaultPath: tab.path,
          filters: [
            { name: `${tab.extension} Document`, extensions: [lowerExt] },
          ],
        });
        if (typeof target === "string" && target.trim()) {
          await writeBytesToPath(tabId, target, bytes);
        }
      } catch (err) {
        console.error("Failed to open Save As dialog:", err);
      }
    },
    [writeBytesToPath]
  );

  const commitPendingPdfIfNeeded = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab || tab.extension !== "PDF") return null;
    if (tab.textAnnotations.length === 0 && tab.boxAnnotations.length === 0) {
      return tab.bytes;
    }
    const updated = await commitAnnotationsToPdf(
      tab.bytes,
      tab.textAnnotations,
      tab.boxAnnotations
    );
    updateTabById(tab.id, (t) => ({
      ...t,
      bytes: updated,
      textAnnotations: [],
      boxAnnotations: [],
      structuralDirty: true,
    }));
    return updated;
  }, [updateTabById]);

  const handleSavePdf = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab || tab.extension !== "PDF" || !isTabDirty(tab)) return;
    setIsSaving(true);
    try {
      const finalBytes = await commitAnnotationsToPdf(
        tab.bytes,
        tab.textAnnotations,
        tab.boxAnnotations
      );
      await writeBytesToPath(tab.id, tab.path, finalBytes);
    } finally {
      setIsSaving(false);
    }
  }, [writeBytesToPath]);

  const handleSaveAsPdf = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab || tab.extension !== "PDF") return;
    const finalBytes = await commitAnnotationsToPdf(
      tab.bytes,
      tab.textAnnotations,
      tab.boxAnnotations
    );
    await saveBytesAsNewTabFile(tab.id, finalBytes);
  }, [saveBytesAsNewTabFile]);

  const handleRotatePage = useCallback(
    async (pageIndex: number, delta: 90 | -90) => {
      const base = await commitPendingPdfIfNeeded();
      if (!base) return;
      const updated = await rotatePageInPdf(base, pageIndex, delta);
      updateActiveTab((t) => ({ ...t, bytes: updated, structuralDirty: true }));
    },
    [commitPendingPdfIfNeeded, updateActiveTab]
  );

  const handleDeletePage = useCallback(
    async (pageIndex: number) => {
      const base = await commitPendingPdfIfNeeded();
      if (!base) return;
      const updated = await deletePageInPdf(base, pageIndex);
      updateActiveTab((t) => ({ ...t, bytes: updated, structuralDirty: true }));
    },
    [commitPendingPdfIfNeeded, updateActiveTab]
  );

  const handleMovePage = useCallback(
    async (pageIndex: number, direction: -1 | 1) => {
      const base = await commitPendingPdfIfNeeded();
      if (!base) return;
      const updated = await movePageInPdf(base, pageIndex, direction);
      updateActiveTab((t) => ({ ...t, bytes: updated, structuralDirty: true }));
    },
    [commitPendingPdfIfNeeded, updateActiveTab]
  );

  const handleInsertBlank = useCallback(
    async (afterIndex: number) => {
      const base = await commitPendingPdfIfNeeded();
      if (!base) return;
      const updated = await insertBlankPageInPdf(base, afterIndex);
      updateActiveTab((t) => ({ ...t, bytes: updated, structuralDirty: true }));
    },
    [commitPendingPdfIfNeeded, updateActiveTab]
  );

  const enterFullscreen = useCallback(async () => {
    try {
      await invoke("set_fullscreen_mode", { fullscreen: true });
      isFullscreenRef.current = true;
      topTabBarOpenRef.current = false;
      setIsFullscreen(true);
      setPillExpanded(false);
      setRightMenuOpen(false);
      setTopTabBarOpen(false);
      syncFullscreenTabBarIntercept(true, tabsRef.current.length, false, false);
    } catch (err) {
      console.error("Failed to enter fullscreen:", err);
    }
  }, [syncFullscreenTabBarIntercept]);

  const exitFullscreen = useCallback(async () => {
    try {
      await invoke("set_fullscreen_mode", { fullscreen: false });
      isFullscreenRef.current = false;
      topTabBarOpenRef.current = false;
      setIsFullscreen(false);
      setRightMenuOpen(false);
      setTopTabBarOpen(false);
      syncFullscreenTabBarIntercept(false, tabsRef.current.length, false, false);
    } catch (err) {
      console.error("Failed to exit fullscreen:", err);
    }
  }, [syncFullscreenTabBarIntercept]);

  const captureCenterZoomSnapshot = useCallback(
    (tabId: string, baseScale: number) => {
      const scrollEl =
        document.querySelector<HTMLElement>('[data-active-tab="true"] .doc-scroll') ||
        viewportMapRef.current.get(tabId)?.scrollEl ||
        null;
      const surfaceEl = document.querySelector<HTMLElement>(
        '[data-active-tab="true"] [data-doc-surface="true"]'
      );
      if (!scrollEl || !surfaceEl || baseScale <= 0) return null;

      const startScrollTop = scrollEl.scrollTop;
      const startScrollLeft = scrollEl.scrollLeft;
      const vpCenterX = scrollEl.clientWidth / 2;
      const vpCenterY = scrollEl.clientHeight / 2;
      const surfaceRect = surfaceEl.getBoundingClientRect();
      const scrollRect = scrollEl.getBoundingClientRect();

      const originX = surfaceRect.left - scrollRect.left + startScrollLeft;
      const originY = surfaceRect.top - scrollRect.top + startScrollTop;
      const localAnchorX = startScrollLeft + vpCenterX - originX;
      const localAnchorY = startScrollTop + vpCenterY - originY;

      return {
        tabId,
        baseScale,
        vpCenterX,
        vpCenterY,
        localAnchorX,
        localAnchorY,
        surfaceEl,
        scrollEl,
      };
    },
    []
  );

  // Phase B synchronous paint-frame commit: clear GPU transform and restore viewport-center scroll ONCE
  useLayoutEffect(() => {
    const pending = pendingZoomCommitRef.current;
    if (!pending || !activeTab || pending.tabId !== activeTab.id) return;
    const finalScale = activeTab.effectiveScale;
    if (Math.abs(finalScale - pending.baseScale) < 0.0001) return;

    pendingZoomCommitRef.current = null;
    const { surfaceEl, scrollEl } = pending;

    surfaceEl.style.transform = "";
    surfaceEl.style.willChange = "";
    surfaceEl.style.transformOrigin = "";
    surfaceEl.style.transition = "";

    const newSurfaceRect = surfaceEl.getBoundingClientRect();
    const newScrollRect = scrollEl.getBoundingClientRect();
    const newOriginX =
      newSurfaceRect.left - newScrollRect.left + scrollEl.scrollLeft;
    const newOriginY =
      newSurfaceRect.top - newScrollRect.top + scrollEl.scrollTop;
    const finalRatio = finalScale / pending.baseScale;

    scrollEl.scrollTop = Math.max(
      0,
      newOriginY + pending.localAnchorY * finalRatio - pending.vpCenterY
    );
    if (newSurfaceRect.width > scrollEl.clientWidth) {
      scrollEl.scrollLeft = Math.max(
        0,
        newOriginX + pending.localAnchorX * finalRatio - pending.vpCenterX
      );
    } else {
      scrollEl.scrollLeft = 0;
    }
  }, [activeTab?.id, activeTab?.effectiveScale]);

  const updateDomZoomReadouts = useCallback(
    (scale: number, fitWidthScale: number, snappedLabel: string | null) => {
      const refFitW = fitWidthScale > 0 ? fitWidthScale : 1;
      const pct = `${Math.round((scale / refFitW) * 100)}%`;
      if (pillZoomReadoutRef.current) {
        pillZoomReadoutRef.current.textContent = pct;
      }
      if (drawerZoomReadoutRef.current) {
        drawerZoomReadoutRef.current.textContent = pct;
      }
      if (liveZoomBadgeRef.current) {
        liveZoomBadgeRef.current.textContent = snappedLabel
          ? `${snappedLabel} · ${pct}`
          : pct;
        liveZoomBadgeRef.current.style.opacity = "1";
      }
    },
    []
  );

  const commitActivePinch = useCallback(() => {
    if (pinchRafRef.current !== null) {
      window.cancelAnimationFrame(pinchRafRef.current);
      pinchRafRef.current = null;
    }
    isPinchingRef.current = false;
    if (liveZoomBadgeRef.current) {
      liveZoomBadgeRef.current.style.opacity = "0";
    }

    const session = pinchSessionRef.current;
    pinchSessionRef.current = null;
    if (!session) return;

    const finalScale = session.liveScale;
    virtualZoomRef.current = finalScale;

    // If scale returned to baseScale, clear transform immediately without waiting for React layout
    if (Math.abs(finalScale - session.baseScale) < 0.0001) {
      session.surfaceEl.style.transform = "";
      session.surfaceEl.style.willChange = "";
      session.surfaceEl.style.transformOrigin = "";
      session.surfaceEl.style.transition = "";
      return;
    }

    const vp = viewportMapRef.current.get(session.tabId) || DEFAULT_VIEWPORT;
    const isFitWidth =
      vp.fitWidthScale > 0 && Math.abs(finalScale - vp.fitWidthScale) < 0.0002;
    const isFitPage =
      vp.fitHeightScale > 0 &&
      Math.abs(finalScale - vp.fitHeightScale) < 0.0002;
    const finalMode = isFitWidth
      ? "fit-width"
      : isFitPage
        ? "fit-page"
        : "custom";

    pendingZoomCommitRef.current = {
      tabId: session.tabId,
      baseScale: session.baseScale,
      localAnchorX: session.localAnchorX,
      localAnchorY: session.localAnchorY,
      vpCenterX: session.vpCenterX,
      vpCenterY: session.vpCenterY,
      surfaceEl: session.surfaceEl,
      scrollEl: session.scrollEl,
    };

    updateTabById(session.tabId, (t) => ({
      ...t,
      zoomMode: finalMode,
      customScale: finalScale,
      effectiveScale: finalScale,
    }));

    if (
      session.lastSnappedLabel &&
      session.lastSnappedLabel !== lastSnappedLabelRef.current
    ) {
      showSnapBadge(session.lastSnappedLabel);
    }
    lastSnappedLabelRef.current = session.lastSnappedLabel;
  }, [updateTabById, showSnapBadge]);

  const applyScaleFactor = useCallback(
    (factor: number) => {
      const currentTab = activeTabRef.current;
      if (!currentTab) return;
      const vp = viewportMapRef.current.get(currentTab.id) || DEFAULT_VIEWPORT;

      lastPinchTimeRef.current = performance.now();
      isPinchingRef.current = true;

      // Phase A: capture immutable gesture snapshot once on gesture start
      if (!pinchSessionRef.current || pinchSessionRef.current.tabId !== currentTab.id) {
        const baseScale = currentTab.effectiveScale || 1;
        const snap = captureCenterZoomSnapshot(currentTab.id, baseScale);
        if (!snap) return;
        pinchSessionRef.current = {
          ...snap,
          liveScale: baseScale,
          rawScale: baseScale,
          lastSnappedLabel: null,
        };
      }

      const session = pinchSessionRef.current;
      const prevRaw = session.rawScale;
      const { minScale, maxScale } = getZoomScaleBounds(vp.fitWidthScale);
      const nextRaw = Math.max(minScale, Math.min(maxScale, prevRaw * factor));
      session.rawScale = nextRaw;

      const snapResult = applyMagneticZoomSnap(
        nextRaw,
        vp.fitWidthScale,
        vp.fitHeightScale,
        prevRaw
      );
      session.liveScale = snapResult.mode === "custom" ? nextRaw : snapResult.scale;
      session.lastSnappedLabel = snapResult.snappedLabel;
      virtualZoomRef.current = session.liveScale;

      updateDomZoomReadouts(
        session.liveScale,
        vp.fitWidthScale,
        snapResult.snappedLabel
      );

      // Apply pure GPU compositor transform inside a single rAF (zero React setState, zero scroll writes)
      if (pinchRafRef.current === null) {
        pinchRafRef.current = window.requestAnimationFrame(() => {
          pinchRafRef.current = null;
          const s = pinchSessionRef.current;
          if (!s) return;
          const ratio = s.liveScale / s.baseScale;
          const tx = s.localAnchorX * (1 - ratio);
          const ty = s.localAnchorY * (1 - ratio);
          s.surfaceEl.style.transition = "none";
          s.surfaceEl.style.willChange = "transform";
          s.surfaceEl.style.transformOrigin = "0 0";
          s.surfaceEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${ratio})`;
        });
      }

      // Phase B: commit final scale 140ms after the last pinch wheel tick
      if (pinchCommitTimerRef.current !== null) {
        window.clearTimeout(pinchCommitTimerRef.current);
      }
      pinchCommitTimerRef.current = window.setTimeout(() => {
        pinchCommitTimerRef.current = null;
        commitActivePinch();
      }, 140);
    },
    [captureCenterZoomSnapshot, commitActivePinch, updateDomZoomReadouts]
  );

  // Capture-phase global wheel listener backed by refs (blocks WebView2 native zoom cleanly)
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      const currentTab = activeTabRef.current;
      const vp = currentTab
        ? viewportMapRef.current.get(currentTab.id) || DEFAULT_VIEWPORT
        : DEFAULT_VIEWPORT;

      // 1. Pinch-to-zoom / Ctrl+Scroll in both Normal Mode and Draw Mode
      if (e.ctrlKey) {
        e.preventDefault();
        e.stopPropagation();
        if (!currentTab) return;
        applyScaleFactor(Math.exp(-e.deltaY * 0.01));
        return;
      }

      // Suppress trailing touchpad vertical scroll momentum for 120ms after a pinch ends
      if (
        performance.now() - lastPinchTimeRef.current < 120 &&
        Math.abs(e.deltaY) >= Math.abs(e.deltaX)
      ) {
        e.preventDefault();
        return;
      }

      // 2. Two-finger swipe left/right -> smooth horizontal pan in both modes
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 0.5) {
        if (vp.scrollEl && drawModeRef.current) {
          e.preventDefault();
          vp.scrollEl.scrollLeft += e.deltaX;
        }
        return;
      }

      // 3. Two-finger swipe up/down in Draw Mode -> resize active Pen/Highlighter/Laser/Eraser
      if (
        drawModeRef.current &&
        Math.abs(e.deltaY) >= Math.abs(e.deltaX) &&
        Math.abs(e.deltaY) > 0.5
      ) {
        e.preventDefault();
        setDrawStrokeSize((prev) => {
          const next = Math.max(
            1.5,
            Math.min(28, Number((prev + e.deltaY * 0.035).toFixed(1)))
          );
          showSizeBadge(drawToolRef.current, next);
          return next;
        });
      }
    };

    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () =>
      window.removeEventListener("wheel", onWheel, { capture: true });
  }, [applyScaleFactor, showSizeBadge]);

  // Two-finger touch pointer pinch fallback (when driver sends multi-touch pointers instead of ctrl+wheel)
  useEffect(() => {
    const touches = new Map<number, { x: number; y: number }>();
    let lastDist: number | null = null;

    const getTwoFingerDist = () => {
      const pts = Array.from(touches.values());
      if (pts.length !== 2) return null;
      return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      lastDist = getTwoFingerDist();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        const dist = getTwoFingerDist();
        if (dist !== null && lastDist !== null && lastDist > 10) {
          const ratio = dist / lastDist;
          if (Math.abs(ratio - 1) > 0.005) {
            applyScaleFactor(ratio);
            lastDist = dist;
          }
        } else {
          lastDist = dist;
        }
      }
    };

    const onPointerEnd = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      touches.delete(e.pointerId);
      lastDist = getTwoFingerDist();
    };

    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", onPointerEnd, { passive: true });
    window.addEventListener("pointercancel", onPointerEnd, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
    };
  }, [applyScaleFactor]);

  // Two-finger double-tap (contextmenu within 350ms) -> Toggle Draw Mode
  const handleViewportContextMenu = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      const now = performance.now();
      if (now - lastContextMenuRef.current <= 350) {
        lastContextMenuRef.current = 0;
        setDrawMode((v) => {
          const next = !v;
          if (next) setEditMode(false);
          return next;
        });
      } else {
        lastContextMenuRef.current = now;
      }
    },
    []
  );

  // Fullscreen Right-Edge Menu & Top-Edge Tab Bar triggers (with 1200ms top-bar grace + Alt lock)
  useEffect(() => {
    if (!isFullscreen) {
      if (closeRightMenuTimerRef.current !== null) {
        window.clearTimeout(closeRightMenuTimerRef.current);
        closeRightMenuTimerRef.current = null;
      }
      if (closeTopBarTimerRef.current !== null) {
        window.clearTimeout(closeTopBarTimerRef.current);
        closeTopBarTimerRef.current = null;
      }
      topTabBarOpenRef.current = false;
      setRightMenuOpen(false);
      setTopTabBarOpen(false);
      syncFullscreenTabBarIntercept(false, tabsRef.current.length, false, false);
      return;
    }

    const cancelRightClose = () => {
      if (closeRightMenuTimerRef.current !== null) {
        window.clearTimeout(closeRightMenuTimerRef.current);
        closeRightMenuTimerRef.current = null;
      }
    };

    const scheduleRightClose = () => {
      if (closeRightMenuTimerRef.current !== null) return;
      closeRightMenuTimerRef.current = window.setTimeout(() => {
        closeRightMenuTimerRef.current = null;
        setRightMenuOpen(false);
      }, 300);
    };

    const cancelTopClose = () => {
      if (closeTopBarTimerRef.current !== null) {
        window.clearTimeout(closeTopBarTimerRef.current);
        closeTopBarTimerRef.current = null;
      }
    };

    const openTopBar = () => {
      cancelTopClose();
      if (!topTabBarOpenRef.current) {
        topTabBarOpenRef.current = true;
        setTopTabBarOpen(true);
      }
      syncFullscreenTabBarIntercept(
        true,
        tabsRef.current.length,
        true,
        altTabStateRef.current.open
      );
    };

    const scheduleTopClose = () => {
      if (closeTopBarTimerRef.current !== null) return;
      closeTopBarTimerRef.current = window.setTimeout(() => {
        closeTopBarTimerRef.current = null;
        if (!altTabStateRef.current.open && !altHeldRef.current) {
          topTabBarOpenRef.current = false;
          setTopTabBarOpen(false);
          syncFullscreenTabBarIntercept(
            isFullscreenRef.current,
            tabsRef.current.length,
            false,
            false
          );
        }
      }, 1200);
    };

    const onMouseMove = (e: MouseEvent) => {
      const winW = window.innerWidth;

      if (e.clientX >= winW - 28) {
        cancelRightClose();
        setRightMenuOpen(true);
      } else if (e.clientX >= winW - 280) {
        cancelRightClose();
      } else {
        setRightMenuOpen((open) => {
          if (open) scheduleRightClose();
          return open;
        });
      }

      if (tabsRef.current.length > 1) {
        if (e.clientY <= 24) {
          openTopBar();
        } else if (
          e.clientY <= 110 ||
          altTabStateRef.current.open ||
          altHeldRef.current
        ) {
          cancelTopClose();
        } else if (topTabBarOpenRef.current) {
          scheduleTopClose();
        }
      } else {
        cancelTopClose();
        if (topTabBarOpenRef.current) {
          topTabBarOpenRef.current = false;
          setTopTabBarOpen(false);
          syncFullscreenTabBarIntercept(true, tabsRef.current.length, false, false);
        }
      }
    };

    const onMouseLeave = (e: MouseEvent) => {
      if (e.clientX >= window.innerWidth - 10) {
        cancelRightClose();
        setRightMenuOpen(true);
      }
      if (e.clientY <= 10 && tabsRef.current.length > 1) {
        openTopBar();
      }
    };

    const onAltKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Alt") {
        altHeldRef.current = true;
        if (topTabBarOpenRef.current) {
          e.preventDefault();
          cancelTopClose();
        }
      }
    };

    const onAltKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt") {
        altHeldRef.current = false;
        if (topTabBarOpenRef.current && !altTabStateRef.current.open) {
          scheduleTopClose();
        }
      }
    };

    const onWindowBlur = () => {
      altHeldRef.current = false;
      if (topTabBarOpenRef.current && !altTabStateRef.current.open) {
        scheduleTopClose();
      }
    };

    window.addEventListener("mousemove", onMouseMove, { passive: true });
    document.addEventListener("mouseleave", onMouseLeave);
    window.addEventListener("keydown", onAltKeyDown);
    window.addEventListener("keyup", onAltKeyUp);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      cancelRightClose();
      cancelTopClose();
      window.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseleave", onMouseLeave);
      window.removeEventListener("keydown", onAltKeyDown);
      window.removeEventListener("keyup", onAltKeyUp);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [isFullscreen, syncFullscreenTabBarIntercept]);

  // Safety sync of INTERCEPT_ALT_TAB when fullscreen or tab count changes
  useEffect(() => {
    syncFullscreenTabBarIntercept(
      isFullscreen,
      tabs.length,
      topTabBarOpen,
      altTabState.open
    );
  }, [
    isFullscreen,
    tabs.length,
    topTabBarOpen,
    altTabState.open,
    syncFullscreenTabBarIntercept,
  ]);

  // Listen for conditional Alt+Tab cycle & commit events from Rust
  useEffect(() => {
    let unlistenCycle: (() => void) | undefined;
    let unlistenCommit: (() => void) | undefined;

    listen<{ reverse: boolean }>("doc-alt-tab-cycle", (event) => {
      const currentTabs = tabsRef.current;
      if (currentTabs.length <= 1) return;
      const step = event.payload.reverse ? -1 : 1;

      syncFullscreenTabBarIntercept(
        isFullscreenRef.current,
        currentTabs.length,
        topTabBarOpenRef.current,
        true
      );

      setAltTabState((prev) => {
        if (!prev.open) {
          const activeIdx = Math.max(
            0,
            currentTabs.findIndex((t) => t.id === activeTabIdRef.current)
          );
          const nextIdx =
            (activeIdx + step + currentTabs.length) % currentTabs.length;
          return { open: true, selectedIndex: nextIdx };
        }
        const nextIdx =
          (prev.selectedIndex + step + currentTabs.length) % currentTabs.length;
        return { open: true, selectedIndex: nextIdx };
      });
    }).then((fn) => {
      unlistenCycle = fn;
    });

    listen("doc-alt-tab-commit", () => {
      const state = altTabStateRef.current;
      const currentTabs = tabsRef.current;
      if (state.open && currentTabs[state.selectedIndex]) {
        switchToTab(currentTabs[state.selectedIndex].id);
      }
      altHeldRef.current = false;
      setAltTabState({ open: false, selectedIndex: 0 });
      syncFullscreenTabBarIntercept(
        isFullscreenRef.current,
        currentTabs.length,
        topTabBarOpenRef.current,
        false
      );
    }).then((fn) => {
      unlistenCommit = fn;
    });

    return () => {
      unlistenCycle?.();
      unlistenCommit?.();
    };
  }, [switchToTab, syncFullscreenTabBarIntercept]);

  // Load initial file from CLI args and listen for single-instance & drag-drop events
  useEffect(() => {
    let unlistenOpenFile: (() => void) | undefined;
    let unlistenDragDrop: (() => void) | undefined;
    let unlistenResize: (() => void) | undefined;

    invoke<string | null>("get_initial_file")
      .then((initialPath) => {
        if (initialPath) {
          loadFile(initialPath);
        }
      })
      .catch((err) => console.error("get_initial_file error:", err));

    listen<string>("open-file", (event) => {
      loadFile(event.payload);
    }).then((fn) => {
      unlistenOpenFile = fn;
    });

    appWindow
      .onDragDropEvent((event) => {
        if (event.payload.type === "over" || event.payload.type === "enter") {
          setIsDraggingOver(true);
        } else if (event.payload.type === "leave") {
          setIsDraggingOver(false);
        } else if (event.payload.type === "drop") {
          setIsDraggingOver(false);
          const dropped = event.payload.paths?.[0];
          if (dropped) {
            loadFile(dropped);
          }
        }
      })
      .then((fn) => {
        unlistenDragDrop = fn;
      });

    appWindow
      .onResized(async () => {
        try {
          setIsMaximized(await appWindow.isMaximized());
          setIsFullscreen(await appWindow.isFullscreen());
        } catch {
          // ignore window state query errors during teardown
        }
      })
      .then((fn) => {
        unlistenResize = fn;
      });

    return () => {
      unlistenOpenFile?.();
      unlistenDragDrop?.();
      unlistenResize?.();
    };
  }, [appWindow, loadFile]);

  // Global keyboard shortcuts: Escape (exit fullscreen), D (toggle Draw), Ctrl+S / Ctrl+Shift+S
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isTyping =
        tag === "INPUT" || tag === "TEXTAREA" || Boolean(target?.isContentEditable);

      if (e.key === "Escape") {
        if (editMode && !isTyping) {
          setEditMode(false);
          setPageDrawerOpen(false);
          return;
        }
        if (isFullscreen) {
          exitFullscreen();
          return;
        }
      }
      if (
        !isTyping &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toLowerCase() === "d"
      ) {
        e.preventDefault();
        setDrawMode((v) => {
          const next = !v;
          if (next) setEditMode(false);
          return next;
        });
        return;
      }
      if (
        e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        e.key === "Tab"
      ) {
        const currentTabs = tabsRef.current;
        if (currentTabs.length > 1) {
          e.preventDefault();
          const step = e.shiftKey ? -1 : 1;
          ctrlTabOpenRef.current = true;
          setAltTabState((prev) => {
            const baseIdx = prev.open
              ? prev.selectedIndex
              : Math.max(
                  0,
                  currentTabs.findIndex((t) => t.id === activeTabIdRef.current)
                );
            return {
              open: true,
              selectedIndex:
                (baseIdx + step + currentTabs.length) % currentTabs.length,
            };
          });
        }
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_" || e.key === "0")
      ) {
        e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        const currentTab = activeTabRef.current;
        if (!currentTab) return;
        e.preventDefault();
        if (currentTab.extension === "PDF") {
          if (e.shiftKey) {
            handleSaveAsPdf();
          } else {
            handleSavePdf();
          }
        } else {
          const handlers = saveHandlersMapRef.current.get(currentTab.id);
          if (handlers) {
            if (e.shiftKey) {
              handlers.saveAs();
            } else {
              handlers.save();
            }
          }
        }
      }
    };
    const commitCtrlTabIfOpen = () => {
      if (!ctrlTabOpenRef.current) return;
      ctrlTabOpenRef.current = false;
      const state = altTabStateRef.current;
      const currentTabs = tabsRef.current;
      if (state.open && currentTabs[state.selectedIndex]) {
        switchToTab(currentTabs[state.selectedIndex].id);
      }
      setAltTabState({ open: false, selectedIndex: 0 });
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control") {
        commitCtrlTabIfOpen();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", commitCtrlTabIfOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", commitCtrlTabIfOpen);
    };
  }, [isFullscreen, editMode, exitFullscreen, handleSavePdf, handleSaveAsPdf, switchToTab]);

  const handleZoomIn = () => {
    if (!activeTab) return;
    const base = activeTab.effectiveScale || 1;
    pendingZoomCommitRef.current = captureCenterZoomSnapshot(activeTab.id, base);
    const { maxScale } = getZoomScaleBounds(activeViewport.fitWidthScale);
    const next = Math.min(maxScale, Number((base * 1.15).toFixed(4)));
    virtualZoomRef.current = next;
    const snap = applyMagneticZoomSnap(
      next,
      activeViewport.fitWidthScale,
      activeViewport.fitHeightScale
    );
    updateActiveTab((t) => ({
      ...t,
      zoomMode: snap.mode,
      customScale: snap.scale,
      effectiveScale: snap.scale,
    }));
    if (snap.snappedLabel) showSnapBadge(snap.snappedLabel);
  };

  const handleZoomOut = () => {
    if (!activeTab) return;
    const base = activeTab.effectiveScale || 1;
    pendingZoomCommitRef.current = captureCenterZoomSnapshot(activeTab.id, base);
    const { minScale } = getZoomScaleBounds(activeViewport.fitWidthScale);
    const next = Math.max(minScale, Number((base / 1.15).toFixed(4)));
    virtualZoomRef.current = next;
    const snap = applyMagneticZoomSnap(
      next,
      activeViewport.fitWidthScale,
      activeViewport.fitHeightScale
    );
    updateActiveTab((t) => ({
      ...t,
      zoomMode: snap.mode,
      customScale: snap.scale,
      effectiveScale: snap.scale,
    }));
    if (snap.snappedLabel) showSnapBadge(snap.snappedLabel);
  };

  const handleFitWidth = () => {
    if (!activeTab) return;
    const base = activeTab.effectiveScale || 1;
    pendingZoomCommitRef.current = captureCenterZoomSnapshot(activeTab.id, base);
    const targetScale =
      activeViewport.fitWidthScale > 0
        ? activeViewport.fitWidthScale
        : base;
    updateActiveTab((t) => ({
      ...t,
      zoomMode: "fit-width",
      effectiveScale: targetScale,
    }));
    virtualZoomRef.current = activeViewport.fitWidthScale;
    showSnapBadge("Fit Width");
  };

  const handleFitPage = () => {
    if (!activeTab) return;
    const base = activeTab.effectiveScale || 1;
    pendingZoomCommitRef.current = captureCenterZoomSnapshot(activeTab.id, base);
    const targetScale =
      activeViewport.fitHeightScale > 0
        ? activeViewport.fitHeightScale
        : base;
    updateActiveTab((t) => ({
      ...t,
      zoomMode: "fit-page",
      effectiveScale: targetScale,
    }));
    virtualZoomRef.current = activeViewport.fitHeightScale;
    showSnapBadge("Fit Page");
  };

  const handlePillMouseEnter = () => {
    if (collapsePillTimerRef.current !== null) {
      window.clearTimeout(collapsePillTimerRef.current);
      collapsePillTimerRef.current = null;
    }
    setPillExpanded(true);
  };

  const handlePillMouseLeave = () => {
    if (collapsePillTimerRef.current !== null) return;
    collapsePillTimerRef.current = window.setTimeout(() => {
      collapsePillTimerRef.current = null;
      setPillExpanded(false);
    }, 250);
  };

  const activeZoom = activeTab && isZoomable ? activeTab.effectiveScale : 1;
  const activeStrokes = activeTab ? activeTab.strokes : emptyStrokes;

  const handleStrokesChange = useCallback(
    (nextStrokes: DrawStroke[]) => {
      if (activeTabIdRef.current) {
        updateActiveTab((t) => ({ ...t, strokes: nextStrokes }));
      } else {
        setEmptyStrokes(nextStrokes);
      }
    },
    [updateActiveTab]
  );

  const renderTabStripContent = () => (
    <div className="doc-scroll flex items-center gap-1 overflow-x-auto">
      {tabs.map((tab) => {
        const isCurrent = tab.id === activeTabId;
        const dirty = isTabDirty(tab);
        return (
          <div
            key={tab.id}
            onClick={() => switchToTab(tab.id)}
            className={`group flex max-w-[190px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              isCurrent
                ? "border-sky-400/35 bg-sky-500/15 text-zinc-100"
                : "border-white/5 bg-white/[0.03] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
            }`}
          >
            <span className="truncate">{tab.name}</span>
            {dirty && (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                title="Unsaved changes"
              />
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                closeTab(tab.id);
              }}
              title="Close tab"
              className="ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-zinc-400 opacity-70 transition-colors hover:bg-white/15 hover:text-white group-hover:opacity-100"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        onClick={handleOpenFile}
        title="Open document in new tab"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-zinc-300 transition-colors hover:bg-white/15 hover:text-white"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  return (
    <div
      className={`relative flex h-screen w-screen flex-col overflow-hidden bg-zinc-950/55 text-zinc-100 backdrop-blur-xl transition-colors duration-300 ${
        isFullscreen ? "rounded-none border-0" : "rounded-xl border border-white/10"
      }`}
    >
      {/* Ultra-thin custom frameless titlebar (hidden in fullscreen) */}
      {!isFullscreen && (
        <header className="relative z-20 flex h-9 shrink-0 items-center justify-between border-b border-white/10 bg-zinc-950/35 px-3 backdrop-blur-md">
          <div
            data-tauri-drag-region
            className="flex h-full flex-1 items-center gap-2.5 overflow-hidden"
          >
            <div
              data-tauri-drag-region
              className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-zinc-300/90"
            >
              <FileText className="h-3.5 w-3.5 text-sky-400" />
              <span data-tauri-drag-region>DocRust</span>
            </div>

            {activeTab && (
              <div
                data-tauri-drag-region
                className="flex max-w-[280px] items-center gap-1.5 truncate rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] text-zinc-200"
              >
                <span className="truncate">{activeTab.name}</span>
                {hasUnsavedChanges && (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                    title="Unsaved changes"
                  />
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => appWindow.minimize()}
              title="Minimize"
              className="flex h-6 w-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => appWindow.toggleMaximize()}
              title={isMaximized ? "Restore" : "Maximize"}
              className="flex h-6 w-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100"
            >
              <Square className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => appWindow.close()}
              title="Close"
              className="flex h-6 w-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-red-500/80 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>
      )}

      {/* Windowed Mode Multi-Document Tab Bar (only shown when > 1 tab open) */}
      {!isFullscreen && tabs.length > 1 && (
        <div className="relative z-20 shrink-0 border-b border-white/10 bg-zinc-950/45 px-3 py-1.5 backdrop-blur-md">
          {renderTabStripContent()}
        </div>
      )}

      {/* Fullscreen Top-Edge Slide-Down Tab Bar (only when > 1 tab open) */}
      {isFullscreen && tabs.length > 1 && (
        <div
          className={`fixed top-2 left-1/2 z-50 max-w-[85vw] -translate-x-1/2 rounded-2xl border border-white/10 bg-zinc-900/85 px-3 py-1.5 shadow-2xl backdrop-blur-xl transition-all duration-300 ease-out ${
            topTabBarOpen
              ? "translate-y-0 opacity-100"
              : "pointer-events-none -translate-y-[calc(100%+1rem)] opacity-0"
          }`}
        >
          {renderTabStripContent()}
        </div>
      )}

      {/* Floating Glassmorphic PDF Edit Bar */}
      {editMode && isPdf && activeTab && (
        <PdfEditBar
          isFullscreen={isFullscreen}
          activeTool={activeTool}
          onSelectTool={setActiveTool}
          textFontSize={textFontSize}
          onTextFontSizeChange={setTextFontSize}
          textColor={textColor}
          onTextColorChange={setTextColor}
          highlightColor={highlightColor}
          onHighlightColorChange={setHighlightColor}
          pageDrawerOpen={pageDrawerOpen}
          onTogglePageDrawer={() => setPageDrawerOpen((v) => !v)}
          hasUnsavedChanges={hasUnsavedChanges}
          isSaving={isSaving}
          onSave={handleSavePdf}
          onSaveAs={handleSaveAsPdf}
          onCloseEditMode={() => {
            setEditMode(false);
            setPageDrawerOpen(false);
          }}
        />
      )}

      {/* Direct-DOM live pinch zoom readout pill (zero React re-renders during pinch) */}
      <div
        ref={liveZoomBadgeRef}
        style={{ opacity: 0 }}
        className="pointer-events-none fixed bottom-16 left-1/2 z-50 -translate-x-1/2 rounded-full border border-white/15 bg-zinc-900/85 px-3.5 py-1 text-xs font-medium tabular-nums text-zinc-100 shadow-xl backdrop-blur-xl transition-opacity duration-150"
      />

      {/* Brief Magnetic Snap Pill Indicator */}
      {snapIndicator && (
        <div className="pointer-events-none fixed bottom-16 left-1/2 z-50 -translate-x-1/2 rounded-full border border-sky-400/30 bg-zinc-900/85 px-3.5 py-1 text-xs font-medium text-sky-300 shadow-xl backdrop-blur-xl transition-all duration-200">
          {snapIndicator}
        </div>
      )}

      {/* Edge-to-edge document viewport */}
      <main
        onContextMenu={handleViewportContextMenu}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingOver(true);
        }}
        onDragLeave={() => setIsDraggingOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingOver(false);
        }}
        className={`relative flex flex-1 overflow-hidden transition-all duration-200 ${
          isDraggingOver ? "bg-sky-500/10 ring-2 ring-inset ring-sky-400/40" : ""
        }`}
      >
        {tabs.length === 0 && !loadingFile && !fileError && (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="flex max-w-md flex-col items-center rounded-2xl border border-white/10 bg-white/[0.04] px-8 py-10 text-center shadow-2xl backdrop-blur-xl transition-all duration-300">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-sky-400">
                <Upload className="h-5 w-5" />
              </div>
              <h1 className="text-base font-medium tracking-tight text-zinc-100">
                Drop a document or click Open
              </h1>
              <p className="mt-1.5 text-xs text-zinc-400">
                Supports PDF, DOCX, XLSX, XLS, CSV, and PPTX files
              </p>
              <button
                type="button"
                onClick={handleOpenFile}
                className="mt-6 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-4 py-2 text-xs font-medium text-zinc-100 transition-all hover:bg-white/15 active:scale-[0.98]"
              >
                <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
                Open File
              </button>
            </div>
          </div>
        )}

        {loadingFile && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-zinc-950/35 p-6 backdrop-blur-sm">
            <div className="rounded-full border border-white/10 bg-white/5 px-5 py-2 text-xs text-zinc-300 backdrop-blur-xl">
              Loading document...
            </div>
          </div>
        )}

        {fileError && !activeTab && (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="max-w-lg rounded-2xl border border-red-400/20 bg-red-500/10 px-6 py-4 text-sm text-red-200 backdrop-blur-xl">
              {fileError}
            </div>
          </div>
        )}

        {/* Keep all open tabs mounted in RAM for instant 0ms switching and preserved scroll/page */}
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const tabExt = tab.extension;
          const tabDirty = isTabDirty(tab);
          const tabInk: InkLayerConfig = {
            drawMode: isActive && drawMode,
            activeTool: drawTool,
            color: drawColor,
            strokeSize: drawStrokeSize,
            laserDurationSec,
            strokes: tab.strokes,
            onStrokesChange: (nextStrokes) =>
              updateTabById(tab.id, (t) => ({ ...t, strokes: nextStrokes })),
          };

          return (
            <div
              key={tab.id}
              data-active-tab={isActive ? "true" : "false"}
              className={
                isActive ? "flex h-full min-h-0 min-w-0 w-full flex-1" : "hidden"
              }
            >
              {tabExt === "PDF" ? (
                <PdfViewer
                  isActive={isActive}
                  pdfBytes={tab.bytes}
                  zoomMode={tab.zoomMode}
                  customScale={tab.customScale}
                  onEffectiveScaleChange={(s) =>
                    handleTabEffectiveScaleChange(tab.id, s)
                  }
                  onViewportInfo={(info) => handleTabViewportInfo(tab.id, info)}
                  editMode={isActive && editMode}
                  activeTool={activeTool}
                  textColor={textColor}
                  textFontSize={textFontSize}
                  highlightColor={highlightColor}
                  textAnnotations={tab.textAnnotations}
                  boxAnnotations={tab.boxAnnotations}
                  onCommitPdfBytes={(updatedBytes) =>
                    updateTabById(tab.id, (t) => ({
                      ...t,
                      bytes: updatedBytes,
                      structuralDirty: true,
                    }))
                  }
                  onAddText={(item) =>
                    updateTabById(tab.id, (t) => ({
                      ...t,
                      textAnnotations: [...t.textAnnotations, item],
                    }))
                  }
                  onUpdateText={(id, text) =>
                    updateTabById(tab.id, (t) => ({
                      ...t,
                      textAnnotations: t.textAnnotations.map((item) =>
                        item.id === id ? { ...item, text } : item
                      ),
                    }))
                  }
                  onDeleteText={(id) =>
                    updateTabById(tab.id, (t) => ({
                      ...t,
                      textAnnotations: t.textAnnotations.filter(
                        (item) => item.id !== id
                      ),
                    }))
                  }
                  onAddBox={(box) =>
                    updateTabById(tab.id, (t) => ({
                      ...t,
                      boxAnnotations: [...t.boxAnnotations, box],
                    }))
                  }
                  onDeleteBox={(id) =>
                    updateTabById(tab.id, (t) => ({
                      ...t,
                      boxAnnotations: t.boxAnnotations.filter(
                        (b) => b.id !== id
                      ),
                    }))
                  }
                  pageDrawerOpen={isActive && pageDrawerOpen}
                  onClosePageDrawer={() => setPageDrawerOpen(false)}
                  onRotatePage={handleRotatePage}
                  onMovePage={handleMovePage}
                  onInsertBlank={handleInsertBlank}
                  onDeletePage={handleDeletePage}
                  ink={tabInk}
                />
              ) : tabExt === "DOCX" ? (
                <DocxViewer
                  isActive={isActive}
                  isFullscreen={isFullscreen}
                  tabId={tab.id}
                  contentRevision={tab.contentRevision}
                  filePath={tab.path}
                  fileBytes={tab.bytes}
                  editMode={isActive && editMode}
                  onCloseEditMode={() => setEditMode(false)}
                  zoomMode={tab.zoomMode}
                  customScale={tab.customScale}
                  onEffectiveScaleChange={(s) =>
                    handleTabEffectiveScaleChange(tab.id, s)
                  }
                  onViewportInfo={(info) => handleTabViewportInfo(tab.id, info)}
                  hasUnsavedChanges={tabDirty}
                  onDirtyChange={(dirty) =>
                    updateTabById(tab.id, (t) => ({ ...t, nonPdfDirty: dirty }))
                  }
                  isSaving={isSaving}
                  onSaveBytes={(b) => saveBytesToCurrentTab(tab.id, b)}
                  onSaveAsBytes={(b) => saveBytesAsNewTabFile(tab.id, b)}
                  registerSaveHandlers={(h) =>
                    registerTabSaveHandlers(tab.id, h)
                  }
                  ink={tabInk}
                />
              ) : tabExt === "XLSX" || tabExt === "XLS" || tabExt === "CSV" ? (
                <XlsxViewer
                  isFullscreen={isFullscreen}
                  fileBytes={tab.bytes}
                  fileExtension={tab.extension}
                  editMode={isActive && editMode}
                  onCloseEditMode={() => setEditMode(false)}
                  zoomMode={tab.zoomMode}
                  customScale={tab.customScale}
                  onEffectiveScaleChange={(s) =>
                    handleTabEffectiveScaleChange(tab.id, s)
                  }
                  onViewportInfo={(info) => handleTabViewportInfo(tab.id, info)}
                  hasUnsavedChanges={tabDirty}
                  onDirtyChange={(dirty) =>
                    updateTabById(tab.id, (t) => ({ ...t, nonPdfDirty: dirty }))
                  }
                  isSaving={isSaving}
                  onSaveBytes={(b) => saveBytesToCurrentTab(tab.id, b)}
                  onSaveAsBytes={(b) => saveBytesAsNewTabFile(tab.id, b)}
                  registerSaveHandlers={(h) =>
                    registerTabSaveHandlers(tab.id, h)
                  }
                  ink={tabInk}
                />
              ) : tabExt === "PPTX" ? (
                <PptxViewer
                  isActive={isActive}
                  isFullscreen={isFullscreen}
                  tabId={tab.id}
                  contentRevision={tab.contentRevision}
                  filePath={tab.path}
                  fileBytes={tab.bytes}
                  editMode={isActive && editMode}
                  onCloseEditMode={() => setEditMode(false)}
                  zoomMode={tab.zoomMode}
                  customScale={tab.customScale}
                  onEffectiveScaleChange={(s) =>
                    handleTabEffectiveScaleChange(tab.id, s)
                  }
                  onViewportInfo={(info) => handleTabViewportInfo(tab.id, info)}
                  hasUnsavedChanges={tabDirty}
                  onDirtyChange={(dirty) =>
                    updateTabById(tab.id, (t) => ({ ...t, nonPdfDirty: dirty }))
                  }
                  isSaving={isSaving}
                  onSaveBytes={(b) => saveBytesToCurrentTab(tab.id, b)}
                  onSaveAsBytes={(b) => saveBytesAsNewTabFile(tab.id, b)}
                  registerSaveHandlers={(h) =>
                    registerTabSaveHandlers(tab.id, h)
                  }
                  ink={tabInk}
                />
              ) : null}
            </div>
          );
        })}

        {/* Viewport HUD Overlay for Draw Mode (toolbar + solid cursor dot) */}
        <DrawingOverlay
          drawMode={drawMode}
          isFullscreen={isFullscreen}
          zoom={activeZoom}
          strokes={activeStrokes}
          onStrokesChange={handleStrokesChange}
          strokeSize={drawStrokeSize}
          onStrokeSizeChange={setDrawStrokeSize}
          activeTool={drawTool}
          onActiveToolChange={setDrawTool}
          color={drawColor}
          onColorChange={setDrawColor}
          laserDurationSec={laserDurationSec}
          onLaserDurationSecChange={setLaserDurationSec}
          sizeIndicator={drawSizeIndicator}
        />
      </main>

      {/* Hover-to-expand bottom-center floating pill toolbar (hidden in fullscreen) */}
      {!isFullscreen && (
        <div className="pointer-events-none fixed bottom-5 left-1/2 z-50 -translate-x-1/2">
          <div
            onMouseEnter={handlePillMouseEnter}
            onMouseLeave={handlePillMouseLeave}
            className="pointer-events-auto flex items-center gap-1 rounded-full border border-white/10 bg-zinc-900/75 p-1.5 shadow-2xl backdrop-blur-xl transition-all duration-300"
          >
            {pillExpanded && (
              <div className="flex items-center gap-1 pr-1">
                <button
                  type="button"
                  onClick={handleOpenFile}
                  className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
                  Open
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditMode((v) => {
                      const next = !v;
                      if (next) {
                        setDrawMode(false);
                        setActiveTool("direct-text");
                      }
                      return next;
                    });
                    setPageDrawerOpen(false);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                    editMode
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "text-zinc-200 hover:bg-white/10"
                  }`}
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDrawMode((v) => {
                      const next = !v;
                      if (next) setEditMode(false);
                      return next;
                    })
                  }
                  title="Pencil Mode (D or Two-Finger Double-Tap)"
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                    drawMode
                      ? "bg-amber-500/20 text-amber-300"
                      : "text-zinc-200 hover:bg-white/10"
                  }`}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Draw
                </button>

                {activeTab && isZoomable && (
                  <div className="flex items-center gap-0.5 border-l border-white/10 pl-1.5">
                    <button
                      type="button"
                      onClick={handleZoomOut}
                      title="Zoom Out"
                      className="rounded-full p-1.5 text-zinc-200 transition-colors hover:bg-white/10"
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <span
                      ref={pillZoomReadoutRef}
                      className="min-w-[38px] text-center text-[11px] font-medium tabular-nums text-zinc-300"
                    >
                      {Math.round(
                        (activeTab.effectiveScale /
                          (activeViewport.fitWidthScale > 0
                            ? activeViewport.fitWidthScale
                            : 1)) *
                          100
                      )}
                      %
                    </span>
                    <button
                      type="button"
                      onClick={handleZoomIn}
                      title="Zoom In"
                      className="rounded-full p-1.5 text-zinc-200 transition-colors hover:bg-white/10"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleFitWidth}
                      title="Fit Width"
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium transition-colors ${
                        activeTab.zoomMode === "fit-width"
                          ? "bg-white/15 text-white"
                          : "text-zinc-300 hover:bg-white/10"
                      }`}
                    >
                      <MoveHorizontal className="h-3 w-3" />
                      Width
                    </button>
                    <button
                      type="button"
                      onClick={handleFitPage}
                      title="Fit Page"
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium transition-colors ${
                        activeTab.zoomMode === "fit-page"
                          ? "bg-white/15 text-white"
                          : "text-zinc-300 hover:bg-white/10"
                      }`}
                    >
                      <MoveVertical className="h-3 w-3" />
                      Page
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={enterFullscreen}
                  className="inline-flex items-center gap-1.5 rounded-full border-l border-white/10 pl-2.5 pr-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  Fullscreen
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setPillExpanded((v) => !v)}
              title={pillExpanded ? "Collapse controls" : "Show controls"}
              className="flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-zinc-200 transition-colors hover:bg-white/20"
            >
              {pillExpanded ? (
                <X className="h-3.5 w-3.5" />
              ) : (
                <MoreHorizontal className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      )}

      {/* Bulletproof Fullscreen Read Mode right-edge slide-out glassmorphic drawer (full parity) */}
      {isFullscreen && (
        <aside
          className={`fixed right-3 top-1/2 z-50 flex w-48 -translate-y-1/2 flex-col gap-1 rounded-2xl border border-white/10 bg-zinc-900/90 p-2 shadow-2xl backdrop-blur-xl transition-all duration-300 ease-out ${
            rightMenuOpen
              ? "translate-x-0 opacity-100"
              : "pointer-events-none translate-x-[calc(100%+1.5rem)] opacity-0"
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setEditMode((v) => {
                const next = !v;
                if (next) {
                  setDrawMode(false);
                  setActiveTool("direct-text");
                }
                return next;
              });
              setPageDrawerOpen(false);
            }}
            className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
              editMode
                ? "bg-emerald-500/20 text-emerald-300"
                : "text-zinc-100 hover:bg-white/10"
            }`}
          >
            <Edit3 className="h-3.5 w-3.5" />
            Edit
          </button>

          <button
            type="button"
            onClick={() =>
              setDrawMode((v) => {
                const next = !v;
                if (next) setEditMode(false);
                return next;
              })
            }
            className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
              drawMode
                ? "bg-amber-500/20 text-amber-300"
                : "text-zinc-100 hover:bg-white/10"
            }`}
          >
            <Pencil className="h-3.5 w-3.5" />
            Draw (Pencil)
          </button>

          {activeTab && isZoomable && (
            <div className="my-1 space-y-1 border-y border-white/10 py-1.5">
              <div className="flex items-center justify-between px-1">
                <button
                  type="button"
                  onClick={handleZoomOut}
                  title="Zoom Out"
                  className="rounded-lg p-1.5 text-zinc-200 transition-colors hover:bg-white/10"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span
                  ref={drawerZoomReadoutRef}
                  className="text-[11px] font-medium tabular-nums text-zinc-300"
                >
                  {Math.round(
                    (activeTab.effectiveScale /
                      (activeViewport.fitWidthScale > 0
                        ? activeViewport.fitWidthScale
                        : 1)) *
                      100
                  )}
                  %
                </span>
                <button
                  type="button"
                  onClick={handleZoomIn}
                  title="Zoom In"
                  className="rounded-lg p-1.5 text-zinc-200 transition-colors hover:bg-white/10"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleFitWidth}
                  className={`flex flex-1 items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-medium transition-colors ${
                    activeTab.zoomMode === "fit-width"
                      ? "bg-white/15 text-white"
                      : "text-zinc-300 hover:bg-white/10"
                  }`}
                >
                  <MoveHorizontal className="h-3 w-3" />
                  Fit Width
                </button>
                <button
                  type="button"
                  onClick={handleFitPage}
                  className={`flex flex-1 items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-medium transition-colors ${
                    activeTab.zoomMode === "fit-page"
                      ? "bg-white/15 text-white"
                      : "text-zinc-300 hover:bg-white/10"
                  }`}
                >
                  <MoveVertical className="h-3 w-3" />
                  Fit Page
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleOpenFile}
            className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium text-zinc-100 transition-colors hover:bg-white/10"
          >
            <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
            Open File
          </button>

          <button
            type="button"
            onClick={exitFullscreen}
            className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium text-zinc-100 transition-colors hover:bg-white/10"
          >
            <Minimize2 className="h-3.5 w-3.5 text-sky-400" />
            Exit Fullscreen
          </button>
        </aside>
      )}

      {/* Conditional Windows 11-Style Alt+Tab Document Switcher */}
      <TabSwitcherModal
        isOpen={altTabState.open}
        tabs={tabs}
        selectedIndex={altTabState.selectedIndex}
        onSelectAndCommit={(tabId) => {
          switchToTab(tabId);
          setAltTabState({ open: false, selectedIndex: 0 });
        }}
      />
    </div>
  );
}

export default App;
