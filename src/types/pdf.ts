export type ZoomMode = "fit-width" | "fit-page" | "custom";

export type EditTool = "direct-text" | "select" | "text" | "highlight";

export interface TextAnnotation {
  id: string;
  pageIndex: number;
  xPct: number;
  yPct: number;
  text: string;
  fontSize: number;
  color: string;
}

export interface BoxAnnotation {
  id: string;
  pageIndex: number;
  kind: "highlight";
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  color: string;
}
