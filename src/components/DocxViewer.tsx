import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { renderAsync } from "docx-preview";
import JSZip from "jszip";
import {
  Bold,
  Italic,
  Loader2,
  Save,
  SaveAll,
  Underline as UnderlineIcon,
  Undo2,
  X,
} from "lucide-react";
import type { ZoomMode } from "../types/pdf";
import type { ViewportInfo } from "../types/viewport";
import { DocumentInkLayer, type InkLayerConfig } from "./DocumentInkLayer";
import { OfficeEngineBanner } from "./OfficeEngineBanner";
import { PdfViewer } from "./PdfViewer";

interface DocxViewerProps {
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

interface PageBorderStyle {
  sectionIndex: number;
  borderStyle: "solid" | "double" | "dashed" | "dotted";
  borderWidthPx: number;
  borderColor: string;
  offsetPx: number;
  shadow: boolean;
}

interface FloatingImageItem {
  sectionIndex: number;
  anchorTextHint: string;
  url: string;
  leftPx?: number;
  topPx?: number;
  widthPx?: number;
  heightPx?: number;
  slot: "page" | "header" | "footer" | "body";
  paragraphIndex: number;
  behindDoc?: boolean;
}

interface VectorLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
  strokeWidth: number;
}

interface FloatingVectorGroup {
  sectionIndex: number;
  anchorTextHint: string;
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
  lines: VectorLine[];
  behindDoc?: boolean;
}

interface ParsedOoxmlOverlay {
  borders: PageBorderStyle[];
  images: FloatingImageItem[];
  vectors: FloatingVectorGroup[];
  blobUrls: string[];
}

const EMU_PER_PX = 9525;

function guessImageMime(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".bmp")) return "image/bmp";
  return "image/png";
}

function resolveWordRelPath(target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  if (target.startsWith("word/")) return target;
  if (target.startsWith("../")) return target.replace(/^\.\.\//, "");
  return `word/${target.replace(/^\.\//, "")}`;
}

function getDirectChild(el: Element, localName: string): Element | null {
  for (let i = 0; i < el.children.length; i++) {
    if (el.children[i].localName === localName) return el.children[i];
  }
  return null;
}

function getDirectChildren(el: Element, localName: string): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < el.children.length; i++) {
    if (el.children[i].localName === localName) out.push(el.children[i]);
  }
  return out;
}

function getFirstByLocal(root: Element, localName: string): Element | null {
  const all = root.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === localName) return all[i];
  }
  return null;
}

function getAllByLocal(root: Element | Document, localName: string): Element[] {
  const out: Element[] = [];
  const all = root.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === localName) out.push(all[i]);
  }
  return out;
}

function parseSrgbColor(el: Element | null, fallback = "#18181b"): string {
  if (!el) return fallback;
  const srgb = getFirstByLocal(el, "srgbClr");
  const val = srgb?.getAttribute("val");
  if (val && /^[0-9A-Fa-f]{6}$/.test(val)) return `#${val}`;
  return fallback;
}

async function parseRelsBlobMap(
  zip: JSZip,
  relsPath: string,
  mediaCache: Map<string, string>,
  blobUrls: string[]
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const relsFile = zip.file(relsPath);
  if (!relsFile) return map;

  const xmlText = await relsFile.async("text");
  const xmlDoc = new DOMParser().parseFromString(xmlText, "application/xml");

  for (const el of getAllByLocal(xmlDoc, "Relationship")) {
    const id = el.getAttribute("Id");
    const target = el.getAttribute("Target");
    if (!id || !target || !target.includes("media/")) continue;

    const mediaPath = resolveWordRelPath(target);
    let url = mediaCache.get(mediaPath);
    if (!url) {
      const mediaFile = zip.file(mediaPath);
      if (mediaFile) {
        const bytes = await mediaFile.async("uint8array");
        const blob = new Blob([bytes.buffer as ArrayBuffer], {
          type: guessImageMime(mediaPath),
        });
        url = URL.createObjectURL(blob);
        mediaCache.set(mediaPath, url);
        blobUrls.push(url);
      }
    }
    if (url) map.set(id, url);
  }
  return map;
}

function parseXfrmBox(xfrm: Element | null) {
  if (!xfrm) return null;
  const off = getDirectChild(xfrm, "off");
  const ext = getDirectChild(xfrm, "ext");
  const chOff = getDirectChild(xfrm, "chOff");
  const chExt = getDirectChild(xfrm, "chExt");
  return {
    x: Number(off?.getAttribute("x") || 0),
    y: Number(off?.getAttribute("y") || 0),
    cx: Number(ext?.getAttribute("cx") || 0),
    cy: Number(ext?.getAttribute("cy") || 0),
    chX: Number(chOff?.getAttribute("x") || 0),
    chY: Number(chOff?.getAttribute("y") || 0),
    chCx: Number(chExt?.getAttribute("cx") || 0),
    chCy: Number(chExt?.getAttribute("cy") || 0),
  };
}

function parsePgBorderEl(
  pgBordersEl: Element,
  sectionIndex: number
): PageBorderStyle | null {
  const sides = ["top", "left", "right", "bottom"];
  for (let i = 0; i < pgBordersEl.children.length; i++) {
    const side = pgBordersEl.children[i];
    if (!sides.includes(side.localName)) continue;
    const val = side.getAttribute("w:val") || side.getAttribute("val") || "none";
    if (val === "none" || val === "nil") continue;

    const sz = Number(side.getAttribute("w:sz") || side.getAttribute("sz") || 6);
    const rawColor =
      side.getAttribute("w:color") || side.getAttribute("color") || "18181b";
    const spacePt = Number(
      side.getAttribute("w:space") || side.getAttribute("space") || 24
    );
    const shadow =
      (side.getAttribute("w:shadow") || side.getAttribute("shadow")) === "1";

    let borderStyle: PageBorderStyle["borderStyle"] = "solid";
    if (val.includes("double") || val.includes("triple")) {
      borderStyle = "double";
    } else if (val.includes("dash")) {
      borderStyle = "dashed";
    } else if (val.includes("dot")) {
      borderStyle = "dotted";
    }

    const borderWidthPx = Math.max(
      borderStyle === "double" ? 4 : 2,
      Math.round((sz / 8) * 1.33)
    );
    const borderColor =
      rawColor !== "auto" && /^[0-9A-Fa-f]{6}$/.test(rawColor)
        ? `#${rawColor}`
        : "#18181b";
    const offsetPx = Math.max(12, Math.min(40, Math.round(spacePt * 1.1)));

    return {
      sectionIndex,
      borderStyle,
      borderWidthPx,
      borderColor,
      offsetPx,
      shadow,
    };
  }
  return null;
}

async function parseOoxmlWithBlobUrls(
  bytes: Uint8Array
): Promise<ParsedOoxmlOverlay> {
  const blobUrls: string[] = [];
  const borders: PageBorderStyle[] = [];
  const images: FloatingImageItem[] = [];
  const vectors: FloatingVectorGroup[] = [];

  try {
    const zip = await JSZip.loadAsync(bytes);
    const parser = new DOMParser();
    const mediaCache = new Map<string, string>();

    const docXmlFile = zip.file("word/document.xml");
    if (docXmlFile) {
      const docXml = parser.parseFromString(
        await docXmlFile.async("text"),
        "application/xml"
      );
      const docRelMap = await parseRelsBlobMap(
        zip,
        "word/_rels/document.xml.rels",
        mediaCache,
        blobUrls
      );

      const bodyEl = getAllByLocal(docXml, "body")[0];
      if (bodyEl) {
        // 1. Parse section-level <w:pgBorders>
        const sectPrs = getAllByLocal(bodyEl, "sectPr");
        sectPrs.forEach((sp, sIdx) => {
          const pgBorders = getDirectChild(sp, "pgBorders");
          if (pgBorders) {
            const parsed = parsePgBorderEl(pgBorders, sIdx);
            if (parsed) borders.push(parsed);
          }
        });

        // 2. Walk body paragraphs to capture <mc:AlternateContent>, <wp:anchor>, and <w:pict>
        const bodyParas = getAllByLocal(bodyEl, "p");
        let currentSectionIdx = 0;

        bodyParas.forEach((pEl, pIdx) => {
          const paraText = (pEl.textContent || "").trim().slice(0, 60);

          // Parse <mc:AlternateContent> (prefer <mc:Choice>, e.g. wpg/wps)
          const altContents = getAllByLocal(pEl, "AlternateContent");
          for (const ac of altContents) {
            const choice = getDirectChild(ac, "Choice");
            const fallback = getDirectChild(ac, "Fallback");
            const rootNode = choice || fallback;
            if (!rootNode) continue;

            const anchor = getFirstByLocal(rootNode, "anchor");
            const inline = getFirstByLocal(rootNode, "inline");
            const containerNode = anchor || inline;

            if (containerNode) {
              const posH = getDirectChild(containerNode, "positionH");
              const posV = getDirectChild(containerNode, "positionV");
              const extent = getDirectChild(containerNode, "extent");
              const isPageAnchored =
                posH?.getAttribute("relativeFrom") === "page" &&
                posV?.getAttribute("relativeFrom") === "page";
              const behindDoc =
                containerNode.localName === "anchor" &&
                containerNode.getAttribute("behindDoc") === "1";

              const anchorX = Number(
                getDirectChild(posH || containerNode, "posOffset")?.textContent || 0
              );
              const anchorY = Number(
                getDirectChild(posV || containerNode, "posOffset")?.textContent || 0
              );
              const anchorW = Number(extent?.getAttribute("cx") || 0);
              const anchorH = Number(extent?.getAttribute("cy") || 0);

              // Extract grouped <wpg:wgp> children (pics + vector shapes)
              const wgp = getFirstByLocal(containerNode, "wgp");
              if (wgp && isPageAnchored && anchorW > 0 && anchorH > 0) {
                const grpSpPr = getDirectChild(wgp, "grpSpPr");
                const grpXfrm = parseXfrmBox(
                  grpSpPr ? getDirectChild(grpSpPr, "xfrm") : null
                );
                const scaleX =
                  grpXfrm && grpXfrm.chCx > 0 ? anchorW / grpXfrm.chCx : 1;
                const scaleY =
                  grpXfrm && grpXfrm.chCy > 0 ? anchorH / grpXfrm.chCy : 1;
                const chOffX = grpXfrm?.chX || 0;
                const chOffY = grpXfrm?.chY || 0;

                // Extract <pic:pic> images inside wpg
                for (const pic of getAllByLocal(wgp, "pic")) {
                  const blip = getFirstByLocal(pic, "blip");
                  const rId =
                    blip?.getAttribute("r:embed") ||
                    blip?.getAttributeNS(
                      "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
                      "embed"
                    );
                  const spPr = getDirectChild(pic, "spPr");
                  const xfrm = parseXfrmBox(
                    spPr ? getDirectChild(spPr, "xfrm") : null
                  );
                  if (rId && docRelMap.has(rId) && xfrm) {
                    const leftEmu = anchorX + (xfrm.x - chOffX) * scaleX;
                    const topEmu = anchorY + (xfrm.y - chOffY) * scaleY;
                    const wEmu = xfrm.cx * scaleX;
                    const hEmu = xfrm.cy * scaleY;
                    images.push({
                      sectionIndex: currentSectionIdx,
                      anchorTextHint: paraText,
                      url: docRelMap.get(rId)!,
                      leftPx: leftEmu / EMU_PER_PX,
                      topPx: topEmu / EMU_PER_PX,
                      widthPx: wEmu / EMU_PER_PX,
                      heightPx: hEmu / EMU_PER_PX,
                      slot: "page",
                      paragraphIndex: pIdx,
                      behindDoc,
                    });
                  }
                }

                // Extract <wps:wsp> border/vector lines inside wpg
                const lines: VectorLine[] = [];
                for (const wsp of getAllByLocal(wgp, "wsp")) {
                  const spPr = getDirectChild(wsp, "spPr");
                  const xfrm = parseXfrmBox(
                    spPr ? getDirectChild(spPr, "xfrm") : null
                  );
                  const ln = spPr ? getDirectChild(spPr, "ln") : null;
                  const lnW = Number(ln?.getAttribute("w") || 9525);
                  const strokeWidth = Math.max(1, lnW / EMU_PER_PX);
                  const stroke = parseSrgbColor(ln, "#18181b");

                  if (!xfrm) continue;
                  const shapeX = ((xfrm.x - chOffX) * scaleX) / EMU_PER_PX;
                  const shapeY = ((xfrm.y - chOffY) * scaleY) / EMU_PER_PX;
                  const shapeW = (xfrm.cx * scaleX) / EMU_PER_PX;
                  const shapeH = (xfrm.cy * scaleY) / EMU_PER_PX;

                  const custGeom = spPr ? getDirectChild(spPr, "custGeom") : null;
                  const pathLst = custGeom
                    ? getDirectChild(custGeom, "pathLst")
                    : null;
                  if (pathLst) {
                    for (const pathEl of getDirectChildren(pathLst, "path")) {
                      const pathW = Number(pathEl.getAttribute("w") || xfrm.cx || 1);
                      const pathH = Number(pathEl.getAttribute("h") || xfrm.cy || 1);
                      const sx = shapeW / (pathW / EMU_PER_PX);
                      const sy = shapeH / (pathH / EMU_PER_PX);

                      let curX = 0;
                      let curY = 0;
                      let startX = 0;
                      let startY = 0;
                      for (let k = 0; k < pathEl.children.length; k++) {
                        const cmd = pathEl.children[k];
                        if (cmd.localName === "moveTo") {
                          const pt = getDirectChild(cmd, "pt");
                          curX = (Number(pt?.getAttribute("x") || 0) / EMU_PER_PX) * sx;
                          curY = (Number(pt?.getAttribute("y") || 0) / EMU_PER_PX) * sy;
                          startX = curX;
                          startY = curY;
                        } else if (cmd.localName === "lnTo") {
                          const pt = getDirectChild(cmd, "pt");
                          const nx =
                            (Number(pt?.getAttribute("x") || 0) / EMU_PER_PX) * sx;
                          const ny =
                            (Number(pt?.getAttribute("y") || 0) / EMU_PER_PX) * sy;
                          lines.push({
                            x1: shapeX + curX,
                            y1: shapeY + curY,
                            x2: shapeX + nx,
                            y2: shapeY + ny,
                            stroke,
                            strokeWidth,
                          });
                          curX = nx;
                          curY = ny;
                        } else if (cmd.localName === "close") {
                          lines.push({
                            x1: shapeX + curX,
                            y1: shapeY + curY,
                            x2: shapeX + startX,
                            y2: shapeY + startY,
                            stroke,
                            strokeWidth,
                          });
                        }
                      }
                    }
                  } else if (ln && shapeW > 2 && shapeH > 2) {
                    // Rectangle shape border
                    lines.push(
                      { x1: shapeX, y1: shapeY, x2: shapeX + shapeW, y2: shapeY, stroke, strokeWidth },
                      { x1: shapeX + shapeW, y1: shapeY, x2: shapeX + shapeW, y2: shapeY + shapeH, stroke, strokeWidth },
                      { x1: shapeX + shapeW, y1: shapeY + shapeH, x2: shapeX, y2: shapeY + shapeH, stroke, strokeWidth },
                      { x1: shapeX, y1: shapeY + shapeH, x2: shapeX, y2: shapeY, stroke, strokeWidth }
                    );
                  }
                }

                if (lines.length > 0) {
                  vectors.push({
                    sectionIndex: currentSectionIdx,
                    anchorTextHint: paraText,
                    leftPx: anchorX / EMU_PER_PX,
                    topPx: anchorY / EMU_PER_PX,
                    widthPx: anchorW / EMU_PER_PX,
                    heightPx: anchorH / EMU_PER_PX,
                    lines,
                    behindDoc,
                  });
                }
              } else {
                // Non-grouped <pic:pic> inside AlternateContent
                for (const pic of getAllByLocal(containerNode, "pic")) {
                  const blip = getFirstByLocal(pic, "blip");
                  const rId =
                    blip?.getAttribute("r:embed") ||
                    blip?.getAttributeNS(
                      "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
                      "embed"
                    );
                  if (rId && docRelMap.has(rId)) {
                    images.push({
                      sectionIndex: currentSectionIdx,
                      anchorTextHint: paraText,
                      url: docRelMap.get(rId)!,
                      leftPx: isPageAnchored ? anchorX / EMU_PER_PX : undefined,
                      topPx: isPageAnchored ? anchorY / EMU_PER_PX : undefined,
                      widthPx: anchorW > 0 ? anchorW / EMU_PER_PX : undefined,
                      heightPx: anchorH > 0 ? anchorH / EMU_PER_PX : undefined,
                      slot: isPageAnchored ? "page" : "body",
                      paragraphIndex: pIdx,
                      behindDoc,
                    });
                  }
                }
              }
            } else {
              // VML Fallback (<w:pict><v:imagedata>)
              for (const imgData of getAllByLocal(rootNode, "imagedata")) {
                const rId =
                  imgData.getAttribute("r:id") ||
                  imgData.getAttributeNS(
                    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
                    "id"
                  );
                if (rId && docRelMap.has(rId)) {
                  images.push({
                    sectionIndex: currentSectionIdx,
                    anchorTextHint: paraText,
                    url: docRelMap.get(rId)!,
                    slot: "body",
                    paragraphIndex: pIdx,
                  });
                }
              }
            }
          }

          // Advance section index if this paragraph closes a <w:sectPr>
          const pPr = getDirectChild(pEl, "pPr");
          if (pPr && getDirectChild(pPr, "sectPr")) {
            currentSectionIdx += 1;
          }
        });
      }
    }

    // 3. Header & Footer graphics
    for (const p of Object.keys(zip.files)) {
      const hMatch = p.match(/^word\/(header\d+\.xml)$/i);
      if (hMatch) {
        const relMap = await parseRelsBlobMap(
          zip,
          `word/_rels/${hMatch[1]}.rels`,
          mediaCache,
          blobUrls
        );
        const xmlDoc = parser.parseFromString(
          await zip.file(p)!.async("text"),
          "application/xml"
        );
        for (const el of getAllByLocal(xmlDoc, "blip")) {
          const rId =
            el.getAttribute("r:embed") ||
            el.getAttributeNS(
              "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
              "embed"
            );
          if (rId && relMap.has(rId)) {
            images.push({
              sectionIndex: 0,
              anchorTextHint: "",
              url: relMap.get(rId)!,
              slot: "header",
              paragraphIndex: 0,
            });
          }
        }
        for (const el of getAllByLocal(xmlDoc, "imagedata")) {
          const rId =
            el.getAttribute("r:id") ||
            el.getAttributeNS(
              "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
              "id"
            );
          if (rId && relMap.has(rId)) {
            images.push({
              sectionIndex: 0,
              anchorTextHint: "",
              url: relMap.get(rId)!,
              slot: "header",
              paragraphIndex: 0,
            });
          }
        }
      }

      const fMatch = p.match(/^word\/(footer\d+\.xml)$/i);
      if (fMatch) {
        const relMap = await parseRelsBlobMap(
          zip,
          `word/_rels/${fMatch[1]}.rels`,
          mediaCache,
          blobUrls
        );
        const xmlDoc = parser.parseFromString(
          await zip.file(p)!.async("text"),
          "application/xml"
        );
        for (const el of getAllByLocal(xmlDoc, "blip")) {
          const rId =
            el.getAttribute("r:embed") ||
            el.getAttributeNS(
              "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
              "embed"
            );
          if (rId && relMap.has(rId)) {
            images.push({
              sectionIndex: 0,
              anchorTextHint: "",
              url: relMap.get(rId)!,
              slot: "footer",
              paragraphIndex: 0,
            });
          }
        }
        for (const el of getAllByLocal(xmlDoc, "imagedata")) {
          const rId =
            el.getAttribute("r:id") ||
            el.getAttributeNS(
              "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
              "id"
            );
          if (rId && relMap.has(rId)) {
            images.push({
              sectionIndex: 0,
              anchorTextHint: "",
              url: relMap.get(rId)!,
              slot: "footer",
              paragraphIndex: 0,
            });
          }
        }
      }
    }
  } catch {
    // graceful fallback on malformed XML
  }

  return { borders, images, vectors, blobUrls };
}

function findTargetSection(
  sections: HTMLElement[],
  sectionIndex: number,
  textHint: string
): HTMLElement | undefined {
  if (textHint.length >= 6) {
    const snippet = textHint.slice(0, 24);
    const matched = sections.find((s) =>
      (s.textContent || "").includes(snippet)
    );
    if (matched) return matched;
  }
  return sections[Math.min(sectionIndex, Math.max(0, sections.length - 1))];
}

function applyPostRenderEnhancements(
  container: HTMLElement,
  overlay: ParsedOoxmlOverlay
) {
  const sections = Array.from(
    container.querySelectorAll<HTMLElement>("section.docx")
  );
  if (sections.length === 0) return;

  // 1. Section-level <w:pgBorders>
  for (const b of overlay.borders) {
    const targetSections =
      overlay.borders.length === 1
        ? sections
        : [sections[Math.min(b.sectionIndex, sections.length - 1)]].filter(Boolean);

    for (const sec of targetSections) {
      sec.style.position = "relative";
      if (!sec.querySelector(".docrust-pg-border")) {
        const frame = document.createElement("div");
        frame.className = "docrust-pg-border";
        frame.style.pointerEvents = "none";
        frame.style.position = "absolute";
        frame.style.inset = `${b.offsetPx}px`;
        frame.style.border = `${b.borderWidthPx}px ${b.borderStyle} ${b.borderColor}`;
        if (b.shadow) {
          frame.style.boxShadow = "3px 3px 0 rgba(0,0,0,0.35)";
        }
        frame.style.zIndex = "1";
        sec.appendChild(frame);
      }
    }
  }

  // 2. Grouped vector shapes / borders from <mc:AlternateContent><wpg:wgp>
  for (const vec of overlay.vectors) {
    const sec = findTargetSection(
      sections,
      vec.sectionIndex,
      vec.anchorTextHint
    );
    if (!sec) continue;
    sec.style.position = "relative";

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "docrust-ooxml-vector");
    svg.setAttribute("viewBox", `0 0 ${vec.widthPx} ${vec.heightPx}`);
    svg.style.position = "absolute";
    svg.style.left = `${vec.leftPx}px`;
    svg.style.top = `${vec.topPx}px`;
    svg.style.width = `${vec.widthPx}px`;
    svg.style.height = `${vec.heightPx}px`;
    svg.style.pointerEvents = "none";
    svg.style.zIndex = vec.behindDoc ? "0" : "1";
    svg.style.overflow = "visible";

    for (const ln of vec.lines) {
      const lineEl = document.createElementNS(svgNS, "line");
      lineEl.setAttribute("x1", String(ln.x1));
      lineEl.setAttribute("y1", String(ln.y1));
      lineEl.setAttribute("x2", String(ln.x2));
      lineEl.setAttribute("y2", String(ln.y2));
      lineEl.setAttribute("stroke", ln.stroke);
      lineEl.setAttribute("stroke-width", String(ln.strokeWidth));
      svg.appendChild(lineEl);
    }

    sec.appendChild(svg);
  }

  // 3. Restore broken <img> nodes and inject missing anchored/VML/header/footer images
  const existingImgs = Array.from(
    container.querySelectorAll<HTMLImageElement>("img")
  );
  const nativeRenderedUrls = new Set<string>();
  existingImgs.forEach((img) => {
    img.style.maxWidth = "100%";
    img.style.height = "auto";
    img.style.position = "relative";
    img.style.zIndex = "2";
    if (img.src) nativeRenderedUrls.add(img.src);
  });

  const bodyParas = Array.from(
    container.querySelectorAll<HTMLElement>(
      "section.docx article p, section.docx > p"
    )
  );

  for (const item of overlay.images) {
    // Only skip non-page items already rendered natively by docx-preview;
    // never skip page-anchored graphics so repeated logos render on every page.
    if (item.slot !== "page" && nativeRenderedUrls.has(item.url)) continue;

    if (
      item.slot === "page" &&
      item.leftPx !== undefined &&
      item.topPx !== undefined &&
      item.widthPx &&
      item.heightPx
    ) {
      const sec = findTargetSection(
        sections,
        item.sectionIndex,
        item.anchorTextHint
      );
      if (!sec) continue;
      sec.style.position = "relative";
      const img = document.createElement("img");
      img.src = item.url;
      img.alt = "";
      img.style.position = "absolute";
      img.style.left = `${item.leftPx}px`;
      img.style.top = `${item.topPx}px`;
      img.style.width = `${item.widthPx}px`;
      img.style.height = `${item.heightPx}px`;
      img.style.objectFit = "contain";
      img.style.pointerEvents = "none";
      img.style.zIndex = item.behindDoc ? "0" : "2";
      sec.appendChild(img);
    } else if (item.slot === "header") {
      const targetSec = sections[0];
      const slot =
        targetSec.querySelector("header") ||
        targetSec.firstElementChild ||
        targetSec;
      const img = document.createElement("img");
      img.src = item.url;
      img.alt = "";
      img.style.display = "block";
      img.style.margin = "8px auto";
      img.style.maxWidth = "100%";
      img.style.height = "auto";
      img.style.position = "relative";
      img.style.zIndex = "2";
      slot.prepend(img);
      nativeRenderedUrls.add(item.url);
    } else if (item.slot === "footer") {
      const targetSec = sections[0];
      const slot = targetSec.querySelector("footer") || targetSec;
      const img = document.createElement("img");
      img.src = item.url;
      img.alt = "";
      img.style.display = "block";
      img.style.margin = "8px auto";
      img.style.maxWidth = "100%";
      img.style.height = "auto";
      img.style.position = "relative";
      img.style.zIndex = "2";
      slot.appendChild(img);
      nativeRenderedUrls.add(item.url);
    } else {
      const targetPara =
        bodyParas[item.paragraphIndex] ||
        sections[0].querySelector("article") ||
        sections[0];
      const img = document.createElement("img");
      img.src = item.url;
      img.alt = "";
      img.style.display = "block";
      img.style.margin = "12px auto";
      img.style.maxWidth = "100%";
      img.style.height = "auto";
      img.style.position = "relative";
      img.style.zIndex = "2";
      targetPara.appendChild(img);
      nativeRenderedUrls.add(item.url);
    }
  }
}

interface ExtractedRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color?: string;
  fontSizeHalfPt?: number;
}

function rgbToHex(colorStr: string): string | undefined {
  const m = colorStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (!m) return undefined;
  const toHex = (n: number) => n.toString(16).padStart(2, "0");
  return `${toHex(Number(m[1]))}${toHex(Number(m[2]))}${toHex(Number(m[3]))}`.toUpperCase();
}

function collectEditableRuns(
  node: Node,
  inherited: Omit<ExtractedRun, "text">
): ExtractedRun[] {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent || "";
    if (!text) return [];
    return [{ text, ...inherited }];
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return [];
  const el = node as HTMLElement;
  if (el.tagName === "BR") {
    return [{ text: "\n", ...inherited }];
  }

  const next = { ...inherited };
  const tag = el.tagName;
  if (tag === "B" || tag === "STRONG") next.bold = true;
  if (tag === "I" || tag === "EM") next.italic = true;
  if (tag === "U") next.underline = true;

  const fontWeight = el.style.fontWeight;
  if (fontWeight === "bold" || Number(fontWeight) >= 600) next.bold = true;
  if (el.style.fontStyle === "italic") next.italic = true;
  if (el.style.textDecoration.includes("underline")) next.underline = true;
  if (el.style.color) {
    const hex = rgbToHex(el.style.color);
    if (hex) next.color = hex;
  }
  if (el.style.fontSize) {
    const px = parseFloat(el.style.fontSize);
    if (!Number.isNaN(px) && px > 0) {
      next.fontSizeHalfPt = Math.round(px * 0.75 * 2);
    }
  }

  const runs: ExtractedRun[] = [];
  for (let i = 0; i < el.childNodes.length; i++) {
    runs.push(...collectEditableRuns(el.childNodes[i], next));
  }
  return runs;
}

const NOOP = () => {};
const EDIT_COLORS = ["#111827", "#dc2626", "#2563eb", "#16a34a", "#71717a"];
const EDIT_FONT_SIZES = [12, 14, 16, 20, 24];

export function DocxViewer({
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
}: DocxViewerProps) {
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scaledContentRef = useRef<HTMLDivElement | null>(null);
  const editedIndicesRef = useRef<Set<number>>(new Set());
  const blobUrlsRef = useRef<string[]>([]);

  // Store callback props in refs so render effects never re-run on parent re-renders
  const onEffectiveScaleChangeRef = useRef(onEffectiveScaleChange);
  const onViewportInfoRef = useRef(onViewportInfo);
  const onDirtyChangeRef = useRef(onDirtyChange);
  const fileBytesRef = useRef(fileBytes);
  const filePathRef = useRef(filePath);

  useEffect(() => {
    onEffectiveScaleChangeRef.current = onEffectiveScaleChange;
  }, [onEffectiveScaleChange]);
  useEffect(() => {
    onViewportInfoRef.current = onViewportInfo;
  }, [onViewportInfo]);
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  }, [onDirtyChange]);
  useEffect(() => {
    fileBytesRef.current = fileBytes;
    filePathRef.current = filePath;
  }, [fileBytes, filePath]);

  const [printPdfBytes, setPrintPdfBytes] = useState<Uint8Array | null>(null);
  const [convertingPrintLayout, setConvertingPrintLayout] = useState(false);
  const [useFallbackPreview, setUseFallbackPreview] = useState(false);
  const [layoutReady, setLayoutReady] = useState(false);
  const [engineMissing, setEngineMissing] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [engineReloadTick, setEngineReloadTick] = useState(0);

  const [containerSize, setContainerSize] = useState({ width: 900, height: 700 });
  const [baseContentSize, setBaseContentSize] = useState({
    width: 794,
    height: 1056,
    pageHeight: 1056,
  });
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Revoke any remaining Blob URLs only when the tab unmounts
  useEffect(() => {
    return () => {
      blobUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      blobUrlsRef.current = [];
    };
  }, []);

  // View Mode: attempt Print-Layout PDF conversion once per (tabId, contentRevision, engineReloadTick)
  useEffect(() => {
    if (editMode) return;
    let cancelled = false;

    setConvertingPrintLayout(true);
    setUseFallbackPreview(false);
    setPrintPdfBytes(null);
    setEngineMissing(false);

    invoke<number[]>("convert_office_to_pdf_bytes", { path: filePathRef.current })
      .then((bytes) => {
        if (!cancelled) {
          setPrintPdfBytes(new Uint8Array(bytes));
          setUseFallbackPreview(false);
          setEngineMissing(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPrintPdfBytes(null);
          setUseFallbackPreview(true);
          invoke<{ installed: boolean; source: string }>("get_office_engine_status")
            .then((st) => {
              if (!cancelled) setEngineMissing(!st.installed);
            })
            .catch(() => {});
        }
      })
      .finally(() => {
        if (!cancelled) {
          setConvertingPrintLayout(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [tabId, contentRevision, editMode, engineReloadTick]);

  // Measure fallback/edit scroll container for Fit Width / Fit Page zoom
  useEffect(() => {
    if (!editMode && !useFallbackPreview) return;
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
  }, [editMode, useFallbackPreview]);

  const availW = Math.max(240, containerSize.width - 64);
  const availH = Math.max(240, containerSize.height - 64);
  const fitWidthScale = Math.max(
    0.4,
    Math.min(2.5, availW / baseContentSize.width)
  );
  const fitHeightScale = Math.max(
    0.4,
    Math.min(
      2.5,
      Math.min(availW / baseContentSize.width, availH / baseContentSize.pageHeight)
    )
  );

  const effectiveScale = (() => {
    if (zoomMode === "fit-width") return fitWidthScale;
    if (zoomMode === "fit-page") return fitHeightScale;
    return customScale;
  })();

  useEffect(() => {
    if (editMode || useFallbackPreview) {
      onEffectiveScaleChangeRef.current(effectiveScale);
    }
  }, [editMode, useFallbackPreview, effectiveScale]);

  useEffect(() => {
    if (editMode || useFallbackPreview) {
      onViewportInfoRef.current({
        scrollEl: scrollContainerRef.current,
        contentEl: scaledContentRef.current,
        fitWidthScale,
        fitHeightScale,
      });
    }
  }, [editMode, useFallbackPreview, fitWidthScale, fitHeightScale, baseContentSize]);

  // Render docx-preview at unscaled scale(1) until its 500ms refreshTabStops() completes
  useEffect(() => {
    if (!editMode && !useFallbackPreview) return;
    const container = previewContainerRef.current;
    if (!container) return;

    let cancelled = false;
    let tabTimer: number | null = null;
    setLayoutReady(false);
    setPreviewError(null);
    container.innerHTML = "";
    editedIndicesRef.current.clear();

    // Revoke previous Blob URLs before generating fresh ones
    blobUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    blobUrlsRef.current = [];

    const bytes = fileBytesRef.current;

    Promise.all([
      renderAsync(bytes.slice().buffer, container, undefined, {
        inWrapper: true,
        useBase64URL: false,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        experimental: true,
        ignoreWidth: false,
        ignoreHeight: false,
        breakPages: true,
      }),
      parseOoxmlWithBlobUrls(bytes),
    ])
      .then(([, overlay]) => {
        if (cancelled) {
          overlay.blobUrls.forEach((u) => URL.revokeObjectURL(u));
          return;
        }
        blobUrlsRef.current.push(...overlay.blobUrls);

        applyPostRenderEnhancements(container, overlay);

        if (editMode) {
          const bodyParagraphs = Array.from(
            container.querySelectorAll<HTMLElement>(
              "section.docx article p, section.docx > p, section.docx td p"
            )
          ).filter((el) => !el.closest("header") && !el.closest("footer"));

          bodyParagraphs.forEach((pEl, idx) => {
            pEl.contentEditable = "true";
            pEl.dataset.xmlPIndex = String(idx);
            pEl.classList.add("docx-editable-p");
            pEl.addEventListener("input", () => {
              editedIndicesRef.current.add(idx);
              onDirtyChangeRef.current(true);
            });
          });
          onDirtyChangeRef.current(false);
        }

        // Wait ~560ms at scale(1) so docx-preview's 500ms refreshTabStops() computes
        // accurate unscaled tab wordSpacing before we measure baseContentSize and apply zoom.
        tabTimer = window.setTimeout(() => {
          if (cancelled) return;
          const sections = container.querySelectorAll<HTMLElement>("section.docx");
          const firstSection = sections[0];
          const pageW = firstSection ? firstSection.offsetWidth || 794 : 794;
          const pageH = firstSection ? firstSection.offsetHeight || 1056 : 1056;
          const totalH = container.scrollHeight || pageH;
          const totalW = Math.max(pageW, container.scrollWidth || pageW);
          setBaseContentSize({ width: totalW, height: totalH, pageHeight: pageH });
          setLayoutReady(true);
        }, 560);
      })
      .catch((err) => {
        if (!cancelled) {
          setPreviewError(
            err instanceof Error ? err.message : "Failed to render DOCX"
          );
          setLayoutReady(true);
        }
      });

    return () => {
      cancelled = true;
      if (tabTimer !== null) window.clearTimeout(tabTimer);
    };
  }, [tabId, contentRevision, editMode, useFallbackPreview]);

  // Format-preserving DOCX patch: only mutate edited <w:p> runs inside original zip
  const buildPatchedDocxBytes = useCallback(async (): Promise<Uint8Array> => {
    const container = previewContainerRef.current;
    const origBytes = fileBytesRef.current;
    if (!container || editedIndicesRef.current.size === 0) {
      return origBytes;
    }

    const zip = await JSZip.loadAsync(origBytes);
    const docXmlFile = zip.file("word/document.xml");
    if (!docXmlFile) return origBytes;

    const parser = new DOMParser();
    const serializer = new XMLSerializer();
    const xmlDoc = parser.parseFromString(
      await docXmlFile.async("text"),
      "application/xml"
    );
    const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const XML_NS = "http://www.w3.org/XML/1998/namespace";

    const bodyEl = Array.from(xmlDoc.getElementsByTagName("*")).find(
      (el) => el.localName === "body"
    );
    if (!bodyEl) return origBytes;

    const xmlParas = Array.from(bodyEl.getElementsByTagName("*")).filter(
      (el) => el.localName === "p"
    );

    for (const pIndex of editedIndicesRef.current) {
      const domEl = container.querySelector<HTMLElement>(
        `[data-xml-p-index="${pIndex}"]`
      );
      const xmlP = xmlParas[pIndex];
      if (!domEl || !xmlP) continue;

      const templateR = Array.from(xmlP.children).find(
        (c) => c.localName === "r"
      );
      const templateRPr = templateR
        ? Array.from(templateR.children)
            .find((c) => c.localName === "rPr")
            ?.cloneNode(true) || null
        : null;

      Array.from(xmlP.children)
        .filter((c) => c.localName === "r")
        .forEach((r) => xmlP.removeChild(r));

      const runs = collectEditableRuns(domEl, {
        bold: false,
        italic: false,
        underline: false,
      });

      const finalRuns =
        runs.length > 0
          ? runs
          : [{ text: "", bold: false, italic: false, underline: false }];

      for (const run of finalRuns) {
        const rEl = xmlDoc.createElementNS(W_NS, "w:r");
        const rPr = templateRPr
          ? (templateRPr.cloneNode(true) as Element)
          : xmlDoc.createElementNS(W_NS, "w:rPr");

        const setBoolProp = (local: string, active: boolean) => {
          const existing = Array.from(rPr.children).find(
            (c) => c.localName === local
          );
          if (active && !existing) {
            rPr.appendChild(xmlDoc.createElementNS(W_NS, `w:${local}`));
          } else if (!active && existing) {
            rPr.removeChild(existing);
          }
        };

        if (run.bold) setBoolProp("b", true);
        if (run.italic) setBoolProp("i", true);
        if (run.underline) {
          const existingU = Array.from(rPr.children).find(
            (c) => c.localName === "u"
          );
          if (!existingU) {
            const uEl = xmlDoc.createElementNS(W_NS, "w:u");
            uEl.setAttributeNS(W_NS, "w:val", "single");
            rPr.appendChild(uEl);
          }
        }
        if (run.color) {
          Array.from(rPr.children)
            .filter((c) => c.localName === "color")
            .forEach((c) => rPr.removeChild(c));
          const cEl = xmlDoc.createElementNS(W_NS, "w:color");
          cEl.setAttributeNS(W_NS, "w:val", run.color);
          rPr.appendChild(cEl);
        }
        if (run.fontSizeHalfPt) {
          Array.from(rPr.children)
            .filter((c) => c.localName === "sz" || c.localName === "szCs")
            .forEach((c) => rPr.removeChild(c));
          const szEl = xmlDoc.createElementNS(W_NS, "w:sz");
          szEl.setAttributeNS(W_NS, "w:val", String(run.fontSizeHalfPt));
          rPr.appendChild(szEl);
        }

        if (rPr.children.length > 0) {
          rEl.appendChild(rPr);
        }

        const tEl = xmlDoc.createElementNS(W_NS, "w:t");
        tEl.setAttributeNS(XML_NS, "xml:space", "preserve");
        tEl.textContent = run.text;
        rEl.appendChild(tEl);
        xmlP.appendChild(rEl);
      }
    }

    zip.file("word/document.xml", serializer.serializeToString(xmlDoc));
    return await zip.generateAsync({ type: "uint8array" });
  }, []);

  const handleSave = useCallback(async () => {
    const out = await buildPatchedDocxBytes();
    await onSaveBytes(out);
  }, [buildPatchedDocxBytes, onSaveBytes]);

  const handleSaveAs = useCallback(async () => {
    const out = await buildPatchedDocxBytes();
    await onSaveAsBytes(out);
  }, [buildPatchedDocxBytes, onSaveAsBytes]);

  useEffect(() => {
    if (!editMode) {
      registerSaveHandlers(null);
      return;
    }
    registerSaveHandlers({ save: handleSave, saveAs: handleSaveAs });
    return () => registerSaveHandlers(null);
  }, [editMode, handleSave, handleSaveAs, registerSaveHandlers]);

  const applyFormatCommand = (cmd: string, value?: string) => {
    document.execCommand(cmd, false, value);
    onDirtyChangeRef.current(true);
    const sel = window.getSelection();
    const anchorEl =
      sel?.anchorNode instanceof HTMLElement
        ? sel.anchorNode
        : sel?.anchorNode?.parentElement;
    const pEl = anchorEl?.closest<HTMLElement>("[data-xml-p-index]");
    if (pEl?.dataset.xmlPIndex) {
      editedIndicesRef.current.add(Number(pEl.dataset.xmlPIndex));
    }
  };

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

  const appliedScale = layoutReady ? effectiveScale : 1;
  const scaledW = Math.round(baseContentSize.width * appliedScale);
  const scaledH = Math.round(baseContentSize.height * appliedScale);

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden">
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
      {editMode && (
        <div
          className={`pointer-events-none fixed left-1/2 z-40 -translate-x-1/2 ${
            isFullscreen ? "top-14" : "top-20"
          }`}
        >
          <div className="pointer-events-auto flex flex-wrap items-center gap-1 rounded-2xl border border-white/10 bg-zinc-900/85 px-2.5 py-1.5 shadow-2xl backdrop-blur-xl">
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applyFormatCommand("bold");
              }}
              title="Bold"
              className="rounded-xl p-1.5 text-zinc-200 transition-colors hover:bg-white/10"
            >
              <Bold className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applyFormatCommand("italic");
              }}
              title="Italic"
              className="rounded-xl p-1.5 text-zinc-200 transition-colors hover:bg-white/10"
            >
              <Italic className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applyFormatCommand("underline");
              }}
              title="Underline"
              className="rounded-xl p-1.5 text-zinc-200 transition-colors hover:bg-white/10"
            >
              <UnderlineIcon className="h-3.5 w-3.5" />
            </button>

            <div className="mx-0.5 h-4 w-px bg-white/10" />

            <select
              defaultValue="16"
              onChange={(e) => {
                const px = e.target.value;
                applyFormatCommand("fontSize", "4");
                const sel = window.getSelection();
                const anchor =
                  sel?.anchorNode instanceof HTMLElement
                    ? sel.anchorNode
                    : sel?.anchorNode?.parentElement;
                const fontEl = anchor?.closest<HTMLElement>("font");
                if (fontEl) {
                  fontEl.removeAttribute("size");
                  fontEl.style.fontSize = `${px}px`;
                }
              }}
              title="Font Size"
              className="rounded-lg border border-white/10 bg-zinc-950/70 px-1.5 py-1 text-[11px] text-zinc-200 outline-none"
            >
              {EDIT_FONT_SIZES.map((sz) => (
                <option key={sz} value={sz}>
                  {sz}px
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 pl-1">
              {EDIT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyFormatCommand("foreColor", c);
                  }}
                  style={{ backgroundColor: c }}
                  className="h-4 w-4 rounded-full border border-white/25 transition-transform hover:scale-110"
                />
              ))}
            </div>

            <div className="mx-0.5 h-4 w-px bg-white/10" />

            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applyFormatCommand("undo");
              }}
              title="Undo"
              className="rounded-xl p-1.5 text-zinc-200 transition-colors hover:bg-white/10"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>

            <div className="mx-0.5 h-4 w-px bg-white/10" />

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
                <div className="mx-0.5 h-4 w-px bg-white/10" />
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

      <div
        ref={scrollContainerRef}
        className="doc-scroll min-h-0 min-w-0 flex-1 overflow-auto px-6 py-8"
      >
        {previewError ? (
          <div className="mx-auto max-w-lg rounded-2xl border border-red-400/20 bg-red-500/10 px-6 py-4 text-sm text-red-200 backdrop-blur-xl">
            Failed to render DOCX: {previewError}
          </div>
        ) : (
          <div
            style={{ width: "max-content", minWidth: "100%" }}
            className={`flex justify-center pb-20 ${editMode ? "pt-12" : ""}`}
          >
            <div
              data-doc-surface="true"
              style={{
                width: scaledW,
                minHeight: scaledH,
              }}
              className="flex shrink-0 justify-center"
            >
              <div
                ref={scaledContentRef}
                style={{
                  position: "relative",
                  width: baseContentSize.width,
                  transform: `scale(${appliedScale})`,
                  transformOrigin: "top center",
                }}
                className="docx-host"
              >
                <div ref={previewContainerRef} className="select-text" />
                <DocumentInkLayer
                  baseWidth={baseContentSize.width}
                  baseHeight={baseContentSize.height}
                  ink={ink}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
