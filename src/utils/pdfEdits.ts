import {
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
  type PDFFont,
} from "pdf-lib";
import type { BoxAnnotation, TextAnnotation } from "../types/pdf";

function hexToRgb(hex: string) {
  const clean = hex.replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) {
    return rgb(0, 0, 0);
  }
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  return rgb(r, g, b);
}

/**
 * Convert top-left normalized viewport coordinates into unrotated PDF page coordinates.
 */
function viewportRectToPdf(
  xPct: number,
  yPct: number,
  wPct: number,
  hPct: number,
  pageWidth: number,
  pageHeight: number,
  rotationAngle: number
) {
  const rot = ((rotationAngle % 360) + 360) % 360;
  if (rot === 90) {
    return {
      x: yPct * pageWidth,
      y: xPct * pageHeight,
      w: hPct * pageWidth,
      h: wPct * pageHeight,
    };
  }
  if (rot === 180) {
    return {
      x: (1 - xPct - wPct) * pageWidth,
      y: yPct * pageHeight,
      w: wPct * pageWidth,
      h: hPct * pageHeight,
    };
  }
  if (rot === 270) {
    return {
      x: (1 - yPct - hPct) * pageWidth,
      y: (1 - xPct - wPct) * pageHeight,
      w: hPct * pageWidth,
      h: wPct * pageHeight,
    };
  }
  return {
    x: xPct * pageWidth,
    y: (1 - yPct - hPct) * pageHeight,
    w: wPct * pageWidth,
    h: hPct * pageHeight,
  };
}

export async function commitAnnotationsToPdf(
  pdfBytes: Uint8Array,
  texts: TextAnnotation[],
  boxes: BoxAnnotation[]
): Promise<Uint8Array> {
  if (texts.length === 0 && boxes.length === 0) {
    return pdfBytes;
  }

  const pdfDoc = await PDFDocument.load(pdfBytes);
  const helvetica: PDFFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const pages = pdfDoc.getPages();

  for (const box of boxes) {
    const page = pages[box.pageIndex];
    if (!page) continue;
    const { width, height } = page.getSize();
    const rot = page.getRotation().angle;
    const rect = viewportRectToPdf(
      box.xPct,
      box.yPct,
      box.wPct,
      box.hPct,
      width,
      height,
      rot
    );
    page.drawRectangle({
      x: rect.x,
      y: rect.y,
      width: rect.w,
      height: rect.h,
      color: hexToRgb(box.color),
      opacity: 0.35,
    });
  }

  for (const item of texts) {
    const trimmed = item.text.trim();
    if (!trimmed) continue;
    const page = pages[item.pageIndex];
    if (!page) continue;
    const { width, height } = page.getSize();
    const rot = page.getRotation().angle;

    const lines = item.text.split("\n");
    const lineHeight = item.fontSize * 1.2;

    lines.forEach((line, idx) => {
      const yOffsetPct =
        (idx * lineHeight + item.fontSize * 0.85) /
        (rot === 90 || rot === 270 ? width : height);
      const pos = viewportRectToPdf(
        item.xPct,
        item.yPct + yOffsetPct,
        0,
        0,
        width,
        height,
        rot
      );
      page.drawText(line, {
        x: pos.x,
        y: pos.y,
        size: item.fontSize,
        font: helvetica,
        color: hexToRgb(item.color),
        rotate: degrees(rot),
      });
    });
  }

  return await pdfDoc.save();
}

export async function rotatePageInPdf(
  pdfBytes: Uint8Array,
  pageIndex: number,
  deltaDeg: 90 | -90
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const page = pdfDoc.getPage(pageIndex);
  const current = page.getRotation().angle;
  const next = (((current + deltaDeg) % 360) + 360) % 360;
  page.setRotation(degrees(next));
  return await pdfDoc.save();
}

export async function deletePageInPdf(
  pdfBytes: Uint8Array,
  pageIndex: number
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  if (pdfDoc.getPageCount() <= 1) {
    return pdfBytes;
  }
  pdfDoc.removePage(pageIndex);
  return await pdfDoc.save();
}

export async function movePageInPdf(
  pdfBytes: Uint8Array,
  pageIndex: number,
  direction: -1 | 1
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const count = pdfDoc.getPageCount();
  const targetIndex = pageIndex + direction;
  if (targetIndex < 0 || targetIndex >= count) {
    return pdfBytes;
  }

  const newDoc = await PDFDocument.create();
  const order = Array.from({ length: count }, (_, i) => i);
  const [moved] = order.splice(pageIndex, 1);
  order.splice(targetIndex, 0, moved);

  const copied = await newDoc.copyPages(pdfDoc, order);
  for (const page of copied) {
    newDoc.addPage(page);
  }
  return await newDoc.save();
}

export async function insertBlankPageInPdf(
  pdfBytes: Uint8Array,
  afterPageIndex: number
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const refPage = pdfDoc.getPage(
    Math.max(0, Math.min(afterPageIndex, pdfDoc.getPageCount() - 1))
  );
  const { width, height } = refPage.getSize();
  pdfDoc.insertPage(afterPageIndex + 1, [width, height]);
  return await pdfDoc.save();
}
