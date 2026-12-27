import type { CanvasElementModel, PointModel, TableModel } from '@devdesigner/shared';
import type { Box, Point } from '../models/geometry.model';
import { tableHeight, tableWidth } from './node-metrics.helper';
import { textInkInsets, textMetricsGeneration } from './text-metrics';

/** Vertex-based element types whose geometry lives in `points`, not width/height. */
export function isPathElement(type: CanvasElementModel['type']): boolean {
   return type === 'line' || type === 'arrow' || type === 'freedraw';
}

/** A stroke's points in absolute world coordinates (points are stored relative to x/y). */
export function absolutePoints(element: CanvasElementModel): Point[] {
   return (element.points ?? []).map((p) => ({ x: element.x + p.x, y: element.y + p.y }));
}

/** Same boxes in the same order (an `equal` for computeds that derive box lists). */
export function sameBoxes(a: readonly Box[], b: readonly Box[]): boolean {
   if (a === b) return true;
   if (a.length !== b.length) return false;
   return a.every((p, i) => p.x0 === b[i].x0 && p.y0 === b[i].y0 && p.x1 === b[i].x1 && p.y1 === b[i].y1);
}

let boxes = new WeakMap<CanvasElementModel, Box>();
let boxesGeneration = 0;

/**
 * The element's axis-aligned bounding box in world coordinates (ignoring rotation).
 * Worked out once per row: rows are never changed in place, and every pass over the canvas
 * asks for these boxes. Shared, so copy it before changing it.
 */
export function elementBox(element: CanvasElementModel): Readonly<Box> {
   // Text boxes hug glyphs, which measure differently once their web font has loaded.
   if (boxesGeneration !== textMetricsGeneration()) {
      boxesGeneration = textMetricsGeneration();
      boxes = new WeakMap();
   }
   let box = boxes.get(element);
   if (!box) boxes.set(element, (box = measureElementBox(element)));
   return box;
}

function measureElementBox(element: CanvasElementModel): Box {
   if (isPathElement(element.type)) {
      const pts = absolutePoints(element);
      if (pts.length === 0) {
         return { x0: element.x, y0: element.y, x1: element.x, y1: element.y };
      }
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const p of pts) {
         if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue; // eraser gap
         x0 = Math.min(x0, p.x);
         y0 = Math.min(y0, p.y);
         x1 = Math.max(x1, p.x);
         y1 = Math.max(y1, p.y);
      }
      return { x0, y0, x1, y1 };
   }
   if (element.type === 'text') {
      // Text is measured by its glyphs, not its line boxes.
      const ink = textInkInsets(element);
      return {
         x0: element.x + ink.left,
         y0: element.y + ink.top,
         x1: element.x + element.width - ink.right,
         y1: element.y + element.height - ink.bottom,
      };
   }
   return {
      x0: element.x,
      y0: element.y,
      x1: element.x + element.width,
      y1: element.y + element.height,
   };
}

export function elementCenter(element: CanvasElementModel): Point {
   const b = elementBox(element);
   return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
}

export function tableBox(table: TableModel): Box {
   return {
      x0: table.x,
      y0: table.y,
      x1: table.x + tableWidth(table),
      y1: table.y + tableHeight(table),
   };
}

function boxContains(box: Box, p: Point, pad = 0): boolean {
   return p.x >= box.x0 - pad && p.x <= box.x1 + pad && p.y >= box.y0 - pad && p.y <= box.y1 + pad;
}

/** Distance from a point to a line segment (used to hit-test thin strokes). */
function distanceToSegment(p: Point, a: Point, b: Point): number {
   const dx = b.x - a.x;
   const dy = b.y - a.y;
   const lenSq = dx * dx + dy * dy;
   if (lenSq === 0) {
      return Math.hypot(p.x - a.x, p.y - a.y);
   }
   let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
   t = Math.max(0, Math.min(1, t));
   return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Hit-test an element at a world point. Shapes/text use their box (filled shapes
 * are grabbable anywhere inside, outlines within a tolerance of the edge); strokes
 * (line/arrow/freedraw) hit within `tolerance` of the drawn path.
 */
export function hitTestElement(element: CanvasElementModel, p: Point, tolerance = 3): boolean {
   if (isPathElement(element.type)) {
      const pts = absolutePoints(element);
      for (let i = 0; i < pts.length - 1; i += 1) {
         if (distanceToSegment(p, pts[i], pts[i + 1]) <= tolerance + element.strokeWidth / 2) {
            return true;
         }
      }
      return pts.length === 1 ? Math.hypot(p.x - pts[0].x, p.y - pts[0].y) <= tolerance : false;
   }
   if (element.type === 'frame') {
      // A frame is a transparent page outline: only its border and title are
      // grabbable, so clicks inside it still reach the canvas (and what it frames).
      const b = elementBox(element);
      const edge = tolerance + 4;
      const outer = boxContains(b, p, edge);
      const inner = p.x > b.x0 + edge && p.x < b.x1 - edge && p.y > b.y0 + edge && p.y < b.y1 - edge;
      const title =
         !element.slide && p.x >= b.x0 && p.x <= b.x0 + FRAME_TITLE_W && p.y >= b.y0 - FRAME_TITLE_H && p.y <= b.y0;
      return (outer && !inner) || title;
   }
   return boxContains(elementBox(element), p, tolerance);
}

/** World size of the clickable name strip above a frame's top-left corner. */
export const FRAME_TITLE_W = 240;
export const FRAME_TITLE_H = 26;

/** True when segment a-b passes through the rect (Liang-Barsky clip). */
function segmentIntersectsRect(
   a: Point,
   b: Point,
   rect: { minX: number; minY: number; maxX: number; maxY: number }
): boolean {
   let t0 = 0;
   let t1 = 1;
   const dx = b.x - a.x;
   const dy = b.y - a.y;
   const edges: [number, number][] = [
      [-dx, a.x - rect.minX],
      [dx, rect.maxX - a.x],
      [-dy, a.y - rect.minY],
      [dy, rect.maxY - a.y],
   ];
   for (const [p, q] of edges) {
      if (p === 0) {
         if (q < 0) return false;
      } else {
         const r = q / p;
         if (p < 0) {
            if (r > t1) return false;
            t0 = Math.max(t0, r);
         } else {
            if (r < t0) return false;
            t1 = Math.min(t1, r);
         }
      }
   }
   return true;
}

/**
 * True when the element lies within (intersects) the given world rect. Strokes
 * (line/arrow/freedraw) test their actual path, not their bounding box, so a
 * click in the empty space beside a diagonal line doesn't select it.
 */
export function elementIntersectsRect(
   element: CanvasElementModel,
   rect: { minX: number; minY: number; maxX: number; maxY: number }
): boolean {
   if (isPathElement(element.type)) {
      const pad = element.strokeWidth / 2 + 3;
      const padded = {
         minX: rect.minX - pad,
         minY: rect.minY - pad,
         maxX: rect.maxX + pad,
         maxY: rect.maxY + pad,
      };
      const pts = absolutePoints(element);
      if (pts.length === 1) {
         const p = pts[0];
         return p.x >= padded.minX && p.x <= padded.maxX && p.y >= padded.minY && p.y <= padded.maxY;
      }
      for (let i = 0; i < pts.length - 1; i += 1) {
         if (segmentIntersectsRect(pts[i], pts[i + 1], padded)) {
            return true;
         }
      }
      return false;
   }
   const b = elementBox(element);
   if (element.type === 'frame') {
      // A marquee only picks up a frame it fully encloses; otherwise dragging over
      // part of a frame to select its contents would grab the frame too.
      return b.x0 >= rect.minX && b.x1 <= rect.maxX && b.y0 >= rect.minY && b.y1 <= rect.maxY;
   }
   return b.x0 <= rect.maxX && b.x1 >= rect.minX && b.y0 <= rect.maxY && b.y1 >= rect.minY;
}

/**
 * The point on a box's boundary along the ray from its center toward `toward`,
 * pushed `gap` pixels further out along that ray. Used to anchor a bound arrow
 * just outside the edge of the shape/table it connects to (so the marker and a
 * small gap stay clear of the shape, matching the ERD connectors).
 */
export function boundaryPoint(box: RotatedBox, toward: Point, gap = 0): Point {
   const angle = box.angle ?? 0;
   if (!angle) {
      return boundaryPointAxisAligned(box, toward, gap);
   }
   // Work in the shape's own (unrotated) frame, then rotate the result back.
   const cx = (box.x0 + box.x1) / 2;
   const cy = (box.y0 + box.y1) / 2;
   const cos = Math.cos(angle);
   const sin = Math.sin(angle);
   const rx = toward.x - cx;
   const ry = toward.y - cy;
   const local = boundaryPointAxisAligned(box, { x: cx + rx * cos + ry * sin, y: cy - rx * sin + ry * cos }, gap);
   const lx = local.x - cx;
   const ly = local.y - cy;
   return { x: cx + lx * cos - ly * sin, y: cy + lx * sin + ly * cos };
}

/** A box plus the rotation (radians, about its center) of the shape it bounds. */
export type RotatedBox = Box & { angle?: number };

/** A bound end's focus within a target box, as 0..1 fractions of its (unrotated) size. */
export interface BindingFocus {
   x: number;
   y: number;
}

/** Within this distance of the center (as a fraction of the box), a focus means "automatic". */
const FOCUS_CENTER_SNAP = 0.12;

/** The world point a focus names on a (possibly rotated) box. */
export function focusPoint(box: RotatedBox, focus: BindingFocus): Point {
   const cx = (box.x0 + box.x1) / 2;
   const cy = (box.y0 + box.y1) / 2;
   const lx = box.x0 + focus.x * (box.x1 - box.x0) - cx;
   const ly = box.y0 + focus.y * (box.y1 - box.y0) - cy;
   const a = box.angle ?? 0;
   if (!a) return { x: cx + lx, y: cy + ly };
   const cos = Math.cos(a);
   const sin = Math.sin(a);
   return { x: cx + lx * cos - ly * sin, y: cy + lx * sin + ly * cos };
}

/**
 * The focus for a world point dropped on a box (clamped to it), or undefined near the
 * center, where the end keeps its automatic anchor (aimed from the other end).
 */
export function focusAt(box: RotatedBox, p: Point): BindingFocus | undefined {
   const cx = (box.x0 + box.x1) / 2;
   const cy = (box.y0 + box.y1) / 2;
   const a = box.angle ?? 0;
   let dx = p.x - cx;
   let dy = p.y - cy;
   if (a) {
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      [dx, dy] = [dx * cos + dy * sin, -dx * sin + dy * cos];
   }
   const w = box.x1 - box.x0 || 1;
   const h = box.y1 - box.y0 || 1;
   const fx = Math.min(1, Math.max(0, 0.5 + dx / w));
   const fy = Math.min(1, Math.max(0, 0.5 + dy / h));
   if (Math.abs(fx - 0.5) < FOCUS_CENTER_SNAP && Math.abs(fy - 0.5) < FOCUS_CENTER_SNAP) return undefined;
   const r = (v: number): number => Math.round(v * 1000) / 1000;
   return { x: r(fx), y: r(fy) };
}

/**
 * Where a bound end sits on its target: on the boundary toward its focus when it has
 * one (the user placed it), else toward `other` (the automatic anchor).
 */
export function anchorPoint(box: RotatedBox, focus: BindingFocus | undefined, other: Point, gap = 0): Point {
   // A focus at the very center names no direction (mid-morph from an automatic anchor).
   const aimed = focus && (Math.abs(focus.x - 0.5) > 0.01 || Math.abs(focus.y - 0.5) > 0.01);
   return boundaryPoint(box, aimed ? focusPoint(box, focus) : other, gap);
}

function boundaryPointAxisAligned(box: Box, toward: Point, gap: number): Point {
   const cx = (box.x0 + box.x1) / 2;
   const cy = (box.y0 + box.y1) / 2;
   const dx = toward.x - cx;
   const dy = toward.y - cy;
   if (dx === 0 && dy === 0) {
      return { x: cx, y: cy };
   }
   const halfW = (box.x1 - box.x0) / 2;
   const halfH = (box.y1 - box.y0) / 2;
   // Scale the ray so it just reaches the nearest box edge.
   const scale = 1 / Math.max(Math.abs(dx) / (halfW || 1), Math.abs(dy) / (halfH || 1));
   const ex = cx + dx * scale;
   const ey = cy + dy * scale;
   if (gap > 0) {
      const len = Math.hypot(dx, dy) || 1;
      return { x: ex + (dx / len) * gap, y: ey + (dy / len) * gap };
   }
   return { x: ex, y: ey };
}

/** Convert an absolute world point to a point relative to an element's origin. */
export function toRelative(element: CanvasElementModel, p: Point): PointModel {
   return { x: p.x - element.x, y: p.y - element.y };
}
