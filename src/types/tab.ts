import type {
  BoxAnnotation,
  TextAnnotation,
  ZoomMode,
} from "./pdf";

export type DrawTool = "pen" | "highlighter" | "laser" | "eraser";

export interface DrawPoint {
  x: number;
  y: number;
  t?: number;
}

export interface DrawStroke {
  id: number;
  tool: DrawTool;
  color: string;
  size: number;
  points: DrawPoint[];
  createdAt: number;
  endedAt: number | null;
  durationMs?: number;
}

export interface OpenDocTab {
  id: string;
  name: string;
  path: string;
  extension: string;
  contentRevision: number;
  bytes: Uint8Array;
  zoomMode: ZoomMode;
  customScale: number;
  effectiveScale: number;
  scrollLeft: number;
  scrollTop: number;
  strokes: DrawStroke[];
  textAnnotations: TextAnnotation[];
  boxAnnotations: BoxAnnotation[];
  structuralDirty: boolean;
  nonPdfDirty: boolean;
}
