import { useCallback, useEffect, useRef } from "react";
import type { DrawPoint, DrawStroke, DrawTool } from "../types/tab";

export interface InkLayerConfig {
  drawMode: boolean;
  activeTool: DrawTool;
  color: string;
  strokeSize: number;
  laserDurationSec: number;
  strokes: DrawStroke[];
  onStrokesChange: (strokes: DrawStroke[]) => void;
}

interface DocumentInkLayerProps {
  baseWidth: number;
  baseHeight: number;
  ink?: InkLayerConfig;
}

const DEFAULT_LASER_FADE_MS = 2500;

function buildSmoothSvgPath(points: DrawPoint[]): string {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) {
    const p = points[0];
    return `M ${p.x.toFixed(2)} ${p.y.toFixed(2)} L ${(p.x + 0.01).toFixed(2)} ${(p.y + 0.01).toFixed(2)}`;
  }

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 1; i < n - 1; i++) {
    const curr = points[i];
    const next = points[i + 1];
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2;
    d += ` Q ${curr.x.toFixed(2)} ${curr.y.toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`;
  }
  const last = points[n - 1];
  d += ` L ${last.x.toFixed(2)} ${last.y.toFixed(2)}`;
  return d;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0.0001) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const rx = px - projX;
  const ry = py - projY;
  return rx * rx + ry * ry;
}

function hitTestStroke(
  stroke: DrawStroke,
  px: number,
  py: number,
  eraserRadius: number
): boolean {
  const strokeHalf =
    stroke.size * (stroke.tool === "highlighter" ? 1.6 : 0.5);
  const threshold = strokeHalf + eraserRadius;
  const thresholdSq = threshold * threshold;
  const pts = stroke.points;
  if (pts.length === 0) return false;
  if (pts.length === 1) {
    const dx = px - pts[0].x;
    const dy = py - pts[0].y;
    return dx * dx + dy * dy <= thresholdSq;
  }
  for (let i = 1; i < pts.length; i++) {
    if (
      pointToSegmentDistSq(
        px,
        py,
        pts[i - 1].x,
        pts[i - 1].y,
        pts[i].x,
        pts[i].y
      ) <= thresholdSq
    ) {
      return true;
    }
  }
  return false;
}

export function DocumentInkLayer({
  baseWidth,
  baseHeight,
  ink,
}: DocumentInkLayerProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const liveGlowPathRef = useRef<SVGPathElement | null>(null);
  const liveMainPathRef = useRef<SVGPathElement | null>(null);
  const laserGroupRefs = useRef<Map<number, SVGGElement>>(new Map());
  const activeStrokeRef = useRef<DrawStroke | null>(null);
  const isErasingRef = useRef<boolean>(false);
  const nextIdRef = useRef<number>(1);
  const laserRafRef = useRef<number | null>(null);

  const strokes = ink?.strokes ?? [];
  const drawMode = ink?.drawMode ?? false;
  const activeTool = ink?.activeTool ?? "pen";
  const color = ink?.color ?? "#ef4444";
  const strokeSize = ink?.strokeSize ?? 5;
  const laserDurationSec = ink?.laserDurationSec ?? 2.5;

  const strokesRef = useRef<DrawStroke[]>(strokes);
  const onStrokesChangeRef = useRef(ink?.onStrokesChange);

  useEffect(() => {
    strokesRef.current = strokes;
    const maxId = strokes.reduce((m, s) => Math.max(m, s.id), 0);
    if (maxId >= nextIdRef.current) {
      nextIdRef.current = maxId + 1;
    }
  }, [strokes]);

  useEffect(() => {
    onStrokesChangeRef.current = ink?.onStrokesChange;
  }, [ink?.onStrokesChange]);

  const safeW = Math.max(1, baseWidth);
  const safeH = Math.max(1, baseHeight);

  const toDocPoint = (clientX: number, clientY: number): DrawPoint => {
    const svg = svgRef.current;
    const now = performance.now();
    if (!svg) return { x: 0, y: 0, t: now };
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0, t: now };
    return {
      x: ((clientX - rect.left) / rect.width) * safeW,
      y: ((clientY - rect.top) / rect.height) * safeH,
      t: now,
    };
  };

  const clearLivePaths = () => {
    if (liveGlowPathRef.current) {
      liveGlowPathRef.current.removeAttribute("d");
      liveGlowPathRef.current.style.display = "none";
    }
    if (liveMainPathRef.current) {
      liveMainPathRef.current.removeAttribute("d");
      liveMainPathRef.current.style.display = "none";
    }
  };

  const syncLivePaths = (stroke: DrawStroke) => {
    const mainEl = liveMainPathRef.current;
    const glowEl = liveGlowPathRef.current;
    if (!mainEl || !glowEl) return;

    const d = buildSmoothSvgPath(stroke.points);
    if (!d) {
      clearLivePaths();
      return;
    }

    if (stroke.tool === "laser") {
      glowEl.style.display = "";
      glowEl.setAttribute("d", d);
      glowEl.setAttribute("stroke", stroke.color);
      glowEl.setAttribute("stroke-width", String(stroke.size * 2.2));
      glowEl.setAttribute("opacity", "0.45");
      glowEl.style.filter = `drop-shadow(0 0 6px ${stroke.color})`;

      mainEl.style.display = "";
      mainEl.setAttribute("d", d);
      mainEl.setAttribute("stroke", stroke.color);
      mainEl.setAttribute(
        "stroke-width",
        String(Math.max(1.5, stroke.size * 0.85))
      );
      mainEl.setAttribute("opacity", "1");
      mainEl.style.filter = `drop-shadow(0 0 2px ${stroke.color})`;
    } else if (stroke.tool === "highlighter") {
      glowEl.style.display = "none";
      mainEl.style.display = "";
      mainEl.setAttribute("d", d);
      mainEl.setAttribute("stroke", stroke.color);
      mainEl.setAttribute("stroke-width", String(stroke.size * 3.2));
      mainEl.setAttribute("opacity", "0.35");
      mainEl.style.filter = "";
    } else {
      glowEl.style.display = "none";
      mainEl.style.display = "";
      mainEl.setAttribute("d", d);
      mainEl.setAttribute("stroke", stroke.color);
      mainEl.setAttribute("stroke-width", String(stroke.size));
      mainEl.setAttribute("opacity", "1");
      mainEl.style.filter = "";
    }
  };

  const eraseAtPoint = (pt: DrawPoint) => {
    const eraserRadius = strokeSize * 1.75;
    const before = strokesRef.current;
    const remaining = before.filter(
      (st) => st.tool === "laser" || !hitTestStroke(st, pt.x, pt.y, eraserRadius)
    );
    if (remaining.length !== before.length) {
      strokesRef.current = remaining;
      onStrokesChangeRef.current?.(remaining);
    }
  };

  // Continuous 60fps direct-DOM fade animation for committed Laser strokes
  const tickLasers = useCallback(() => {
    laserRafRef.current = null;
    const now = performance.now();
    let anyAlive = false;
    let expiredAny = false;

    const current = strokesRef.current;
    const kept: DrawStroke[] = [];

    for (const st of current) {
      if (st.tool !== "laser") {
        kept.push(st);
        continue;
      }
      const durationMs = st.durationMs ?? DEFAULT_LASER_FADE_MS;
      const latestPt = st.points[st.points.length - 1];
      const refTime = st.endedAt ?? latestPt?.t ?? st.createdAt;
      const age = Math.max(0, now - refTime);
      const frac = age / Math.max(200, durationMs);

      if (frac >= 1) {
        expiredAny = true;
        continue;
      }

      anyAlive = true;
      kept.push(st);
      const fadeAlpha = frac <= 0.4 ? 1 : Math.max(0, 1 - (frac - 0.4) / 0.6);
      const groupEl = laserGroupRefs.current.get(st.id);
      if (groupEl) {
        groupEl.style.opacity = String(fadeAlpha);
      }
    }

    if (expiredAny) {
      strokesRef.current = kept;
      onStrokesChangeRef.current?.(kept);
    }

    if (anyAlive) {
      laserRafRef.current = window.requestAnimationFrame(tickLasers);
    }
  }, []);

  const hasLaser = strokes.some((s) => s.tool === "laser");
  useEffect(() => {
    if (hasLaser && laserRafRef.current === null) {
      laserRafRef.current = window.requestAnimationFrame(tickLasers);
    }
  }, [hasLaser, tickLasers]);

  useEffect(() => {
    return () => {
      if (laserRafRef.current !== null) {
        window.cancelAnimationFrame(laserRafRef.current);
      }
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!ink || !drawMode || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toDocPoint(e.clientX, e.clientY);

    if (activeTool === "eraser") {
      isErasingRef.current = true;
      eraseAtPoint(pt);
      return;
    }

    const stroke: DrawStroke = {
      id: nextIdRef.current++,
      tool: activeTool,
      color,
      size: strokeSize,
      points: [pt],
      createdAt: pt.t ?? performance.now(),
      endedAt: null,
      durationMs:
        activeTool === "laser"
          ? Math.round(laserDurationSec * 1000)
          : undefined,
    };
    activeStrokeRef.current = stroke;
    syncLivePaths(stroke);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!ink || !drawMode) return;
    const pt = toDocPoint(e.clientX, e.clientY);

    if (isErasingRef.current) {
      eraseAtPoint(pt);
      return;
    }

    const stroke = activeStrokeRef.current;
    if (!stroke) return;
    stroke.points.push(pt);
    syncLivePaths(stroke);
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (isErasingRef.current) {
      isErasingRef.current = false;
      return;
    }
    const stroke = activeStrokeRef.current;
    if (!stroke) return;
    activeStrokeRef.current = null;
    clearLivePaths();
    stroke.endedAt = performance.now();

    const next = [...strokesRef.current, stroke];
    strokesRef.current = next;
    onStrokesChangeRef.current?.(next);
  };

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${safeW} ${safeH}`}
      preserveAspectRatio="none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        overflow: "visible",
        zIndex: 35,
        pointerEvents: drawMode ? "auto" : "none",
        touchAction: drawMode ? "none" : "auto",
        cursor: drawMode ? "crosshair" : "default",
      }}
    >
      {strokes.map((st) => {
        const d = buildSmoothSvgPath(st.points);
        if (!d) return null;

        if (st.tool === "laser") {
          return (
            <g
              key={st.id}
              ref={(el) => {
                if (el) {
                  laserGroupRefs.current.set(st.id, el);
                } else {
                  laserGroupRefs.current.delete(st.id);
                }
              }}
            >
              <path
                d={d}
                fill="none"
                stroke={st.color}
                strokeWidth={st.size * 2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={0.45}
                style={{ filter: `drop-shadow(0 0 6px ${st.color})` }}
              />
              <path
                d={d}
                fill="none"
                stroke={st.color}
                strokeWidth={Math.max(1.5, st.size * 0.85)}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={1}
                style={{ filter: `drop-shadow(0 0 2px ${st.color})` }}
              />
            </g>
          );
        }

        if (st.tool === "highlighter") {
          return (
            <path
              key={st.id}
              d={d}
              fill="none"
              stroke={st.color}
              strokeWidth={st.size * 3.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.35}
            />
          );
        }

        return (
          <path
            key={st.id}
            d={d}
            fill="none"
            stroke={st.color}
            strokeWidth={st.size}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={1}
          />
        );
      })}

      {/* Live 60fps direct-DOM stroke paths (zero React re-renders on pointermove) */}
      <path
        ref={liveGlowPathRef}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ display: "none" }}
      />
      <path
        ref={liveMainPathRef}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ display: "none" }}
      />
    </svg>
  );
}
