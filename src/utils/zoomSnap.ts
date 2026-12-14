import type { ZoomMode } from "../types/pdf";

export interface ZoomSnapResult {
  mode: ZoomMode;
  scale: number;
  snappedLabel: "Fit Width" | "Fit Page" | null;
}

const SNAP_BAND = 0.025;

function isWithinBand(value: number, target: number): boolean {
  return target > 0 && Math.abs(value - target) / target <= SNAP_BAND;
}

export function getZoomScaleBounds(fitWidthScale: number): {
  minScale: number;
  maxScale: number;
} {
  const refFitW = fitWidthScale > 0 ? fitWidthScale : 1;
  return {
    minScale: Math.max(0.1, Number((0.25 * refFitW).toFixed(4))),
    maxScale: Number((4.0 * refFitW).toFixed(4)),
  };
}

export function applyMagneticZoomSnap(
  candidateScale: number,
  fitWidthScale: number,
  fitHeightScale: number,
  prevZoom?: number
): ZoomSnapResult {
  const { minScale, maxScale } = getZoomScaleBounds(fitWidthScale);
  const clamped = Math.max(
    minScale,
    Math.min(maxScale, Number(candidateScale.toFixed(4)))
  );

  const widthDiff =
    fitWidthScale > 0
      ? Math.abs(clamped - fitWidthScale) / fitWidthScale
      : Infinity;
  const heightDiff =
    fitHeightScale > 0
      ? Math.abs(clamped - fitHeightScale) / fitHeightScale
      : Infinity;

  // Entry hysteresis: when pinching, only snap upon entering the 2.5% band from outside
  const canSnapWidth =
    isWithinBand(clamped, fitWidthScale) &&
    (prevZoom === undefined || !isWithinBand(prevZoom, fitWidthScale));
  const canSnapHeight =
    isWithinBand(clamped, fitHeightScale) &&
    (prevZoom === undefined || !isWithinBand(prevZoom, fitHeightScale));

  if (canSnapWidth && widthDiff <= heightDiff) {
    return {
      mode: "fit-width",
      scale: fitWidthScale,
      snappedLabel: "Fit Width",
    };
  }
  if (canSnapHeight) {
    return {
      mode: "fit-page",
      scale: fitHeightScale,
      snappedLabel: "Fit Page",
    };
  }
  return {
    mode: "custom",
    scale: clamped,
    snappedLabel: null,
  };
}
