import type { LifelineModel, SequenceDiagramModel, SequenceMessageModel, TableModel } from '@devdesigner/shared';
import type { ShapeView } from '../../../models/shape-view.model';
import type { Connector } from '../../../models/connector.model';
import type { Box } from '../../../models/geometry.model';
import { tableBox } from '../../../helpers/node-metrics.helper';
import { esc, attr, type Theme } from '../../../helpers/diagram-svg/diagram-svg-base.helper';
import { arrowheadDefs, markerDefs, renderShape } from '../../../helpers/diagram-svg/diagram-svg-shapes.helper';
import { renderTable } from '../../../helpers/diagram-svg/diagram-svg-table.helper';
import {
   renderSequence,
   sequenceBounds,
   type SequenceExportData,
} from '../../../helpers/diagram-svg/diagram-svg-sequence.helper';
import { FRAME_TITLE_H, FRAME_TITLE_W } from '../../../helpers/element-geometry.helper';

/** How an item is drawn, which also sets its layer (see `LAYER`). */
export type OverviewKind = 'frame' | 'connector' | 'content' | 'table' | 'diagram' | 'line';

/**
 * One thing the canvas draws on its own plane (not inside a zoomed slide): its world box
 * (padded for strokes, frame titles and rotation), its place in the stacking order and the
 * object it was drawn from (a new object means it changed).
 */
export interface OverviewItem {
   id: string;
   kind: OverviewKind;
   box: Box;
   /** Stacking order, lowest first, matching the DOM layers. */
   z: number;
   /** Equal (===) while the item draws the same: the object it was drawn from, or a signature. */
   key: unknown;
   view?: ShapeView;
   table?: TableModel;
   connector?: Connector;
   diagram?: SequenceDiagramModel;
   /** Connector: the tables at its two ends. */
   ends?: readonly string[];
   /** Never drawn into tiles: live frames (iframes) and videos stay DOM. */
   domOnly?: boolean;
   /** Held by a scrolling frame: the frame's scroll when this item was built. */
   scroll?: { x: number; y: number };
   /**
    * Lines, arrows and relationship lines: the polyline drawn. What the item covers is the
    * line itself, not its whole box (a long diagonal's box would take in half the canvas).
    */
   path?: readonly Point[];
}

type Point = { x: number; y: number };

/** What the canvas shows on its own plane, as the canvas view derives it. */
export interface OverviewSceneInput {
   views: readonly ShapeView[];
   tables: readonly TableModel[];
   connectors: readonly Connector[];
   diagrams: readonly SequenceDiagramModel[];
   lifelines: readonly LifelineModel[];
   messages: readonly SequenceMessageModel[];
   /** Content slice per element and the z of each sequence diagram (CanvasViewService.diagramLayers$). */
   layers: { z: ReadonlyMap<string, number>; segmentOf: ReadonlyMap<string, number>; segments: number };
   /** Relationship id -> the tables at its two ends. */
   connectorTables: ReadonlyMap<string, readonly string[]>;
   /** Items that must stay DOM (embeds, videos). */
   domOnly: (view: ShapeView) => boolean;
   /** A scrollable frame's current scroll (FrameScrollService.offsetOf$). */
   scrollOf: (frameId: string) => { x: number; y: number };
}

/**
 * Stacking, as the editor template layers it: frames, connectors, content slices
 * (z 10 + 2 × slice) with sequence diagrams between them, table nodes (400), the
 * above-tables slice (401), diagrams above everything (402+), then lines and arrows (1000).
 */
const ORDER = 1e6;

/** World padding around drawn boxes: stroke width, markers, shadows. */
const PAD = 12;

function viewBox(v: ShapeView): Box {
   const b = v.bbox;
   // A rotated shape can reach past its unrotated box by up to half its diagonal.
   const grow = v.transform ? Math.hypot(b.width, b.height) / 2 : 0;
   const box = { x0: b.x - PAD - grow, y0: b.y - PAD - grow, x1: b.x + b.width + PAD + grow, y1: b.y + b.height + PAD + grow };
   if (v.frameClip) {
      // A frame's member never draws outside the frame (it is clipped to it).
      const c = v.frameClip;
      box.x0 = Math.max(box.x0, c.x - PAD);
      box.y0 = Math.max(box.y0, c.y - PAD);
      box.x1 = Math.min(box.x1, c.x + c.width + PAD);
      box.y1 = Math.min(box.y1, c.y + c.height + PAD);
      if (v.frameScroll) return { x0: c.x - PAD, y0: c.y - PAD, x1: c.x + c.width + PAD, y1: c.y + c.height + PAD };
   }
   if (v.type === 'frame') {
      // The name strip sits above the frame's top-left corner.
      box.y0 -= FRAME_TITLE_H;
      box.x1 = Math.max(box.x1, b.x + FRAME_TITLE_W);
   }
   return box;
}

const kindOf = (v: ShapeView): 'frame' | 'line' | 'content' =>
   v.type === 'frame' ? 'frame' : v.type === 'line' || v.type === 'arrow' ? 'line' : 'content';

function connectorPath(c: Connector): Point[] {
   return c.routePoints.length
      ? c.routePoints
      : [
           { x: c.ax, y: c.ay },
           { x: c.bx, y: c.by },
        ];
}

/** A line's drawn course: its elbow route, or start, bend and end (a curve stays near those). */
function linePath(v: ShapeView): Point[] | undefined {
   if (v.elbowRoute?.length) return v.elbowRoute;
   if (!v.ends) return undefined;
   return v.bend ? [v.ends.start, v.bend, v.ends.end] : [v.ends.start, v.ends.end];
}

function connectorBox(c: Connector): Box {
   const pts = connectorPath(c);
   let x0 = Infinity;
   let y0 = Infinity;
   let x1 = -Infinity;
   let y1 = -Infinity;
   for (const p of pts) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
   }
   return { x0: x0 - PAD * 2, y0: y0 - PAD * 2, x1: x1 + PAD * 2, y1: y1 + PAD * 2 };
}

/** A content slice's z (CanvasViewService.contentSegments$): the slice past the last is above the tables. */
function contentZ(segment: number | undefined, segments: number): number {
   const s = segment ?? segments - 1;
   return s === segments ? 401 : 10 + 2 * s;
}

/** Every item of the scene, bottom first. */
export function overviewItems(input: OverviewSceneInput): OverviewItem[] {
   const out: OverviewItem[] = [];
   input.views.forEach((v, n) => {
      const path = kindOf(v) === 'line' && !v.transform && !v.frameClip ? linePath(v) : undefined;
      const kind: OverviewKind = kindOf(v);
      const layer =
         kind === 'frame' ? 0 : kind === 'line' ? 1000 : contentZ(input.layers.segmentOf.get(v.id), input.layers.segments);
      out.push({
         id: v.id,
         kind,
         box: viewBox(v),
         z: layer * ORDER + n,
         key: v.frameScroll ? scrolledKey(v, input.scrollOf(v.frameScroll)) : v,
         view: v,
         scroll: v.frameScroll ? input.scrollOf(v.frameScroll) : undefined,
         domOnly: input.domOnly(v) || undefined,
         path,
      });
   });
   input.connectors.forEach((c, n) => {
      out.push({
         id: c.id,
         kind: 'connector',
         box: connectorBox(c),
         z: 1 * ORDER + n,
         // Rebuilt on every selection change; the tiles draw only its course and ends.
         key: `${c.d}|${c.markerStart}|${c.markerEnd}`,
         connector: c,
         path: connectorPath(c),
         ends: input.connectorTables.get(c.id) ?? [],
      });
   });
   input.tables.forEach((t, n) => {
      const b = tableBox(t);
      out.push({
         id: t.id,
         kind: 'table',
         box: { x0: b.x0 - PAD, y0: b.y0 - PAD, x1: b.x1 + PAD, y1: b.y1 + PAD },
         z: 400 * ORDER + n,
         key: t,
         table: t,
      });
   });
   for (const d of input.diagrams) {
      const lls = input.lifelines.filter((l) => l.diagramId === d.id);
      const msgs = input.messages.filter((m) => m.diagramId === d.id);
      const b = sequenceBounds(d, input.lifelines, input.messages);
      if (!b) continue;
      out.push({
         id: d.id,
         kind: 'diagram',
         box: { x0: b.x0 - PAD * 3, y0: b.y0 - PAD * 3, x1: b.x1 + PAD * 3, y1: b.y1 + PAD * 3 },
         z: (input.layers.z.get(d.id) ?? 402) * ORDER,
         // A diagram changes when it or any of its participants or messages does.
         key: diagramKey(d, lls, msgs),
         diagram: d,
      });
   }
   return out.sort((a, b) => a.z - b.z);
}

/** One stable object per (view, scroll) pair: a scrolled frame's members change when it scrolls. */
const scrolledKeys = new WeakMap<object, { x: number; y: number; key: object }>();
function scrolledKey(v: ShapeView, o: { x: number; y: number }): object {
   const prev = scrolledKeys.get(v);
   if (prev && prev.x === o.x && prev.y === o.y) return prev.key;
   const key = {};
   scrolledKeys.set(v, { x: o.x, y: o.y, key });
   return key;
}

/** One stable object per (diagram, its lifelines, its messages) combination. */
const diagramKeys = new WeakMap<object, { parts: readonly object[]; key: object }>();
function diagramKey(d: SequenceDiagramModel, lls: readonly object[], msgs: readonly object[]): object {
   const parts = [...lls, ...msgs];
   const prev = diagramKeys.get(d);
   if (prev && prev.parts.length === parts.length && prev.parts.every((p, i) => p === parts[i])) return prev.key;
   const key = {};
   diagramKeys.set(d, { parts, key });
   return key;
}

/** What a tile's SVG needs beyond its items. */
export interface TileContext {
   theme: Theme;
   /** fileId -> picture `data:` URI (overview thumbnails). */
   imageData: ReadonlyMap<string, string>;
   sequences: SequenceExportData;
}

/**
 * The SVG of one tile: `items` (bottom first) drawn into a `pw` × `ph` picture of the world
 * rect `box`, with the export's renderers so the tile looks like the DOM it replaces.
 */
export function tileSvg(items: readonly OverviewItem[], box: Box, pw: number, ph: number, ctx: TileContext): string {
   const { theme } = ctx;
   const parts: string[] = [];
   const hatch: string[] = [];
   const markerColors: string[] = [];
   for (const it of items) {
      if (it.view) {
         const v = it.view;
         if (v.hatch) {
            hatch.push(
               `<pattern id="${esc(v.hatch.id)}" width="7" height="7" patternUnits="userSpaceOnUse" ` +
                  `patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" stroke="${attr(v.hatch.color)}" stroke-width="1.3" /></pattern>`
            );
         }
         if (v.markerStart !== 'none' || v.markerEnd !== 'none') markerColors.push(v.markerColor);
         parts.push(shapeSvg(v, it.scroll, ctx));
      } else if (it.table) {
         parts.push(`<g data-tid="${esc(it.table.id)}">${renderTable(it.table, theme)}</g>`);
      } else if (it.connector) {
         const c = it.connector;
         parts.push(
            `<path d="${attr(c.d)}" fill="none" stroke="${attr(theme.connector)}" stroke-width="1.75" ` +
               `marker-start="${attr(c.markerStart)}" marker-end="${attr(c.markerEnd)}" />`
         );
      } else if (it.diagram) {
         const laid = renderSequence(
            it.diagram,
            ctx.sequences.lifelines,
            ctx.sequences.messages,
            theme,
            ctx.sequences
         );
         if (laid) parts.push(`<g data-seq="${esc(it.diagram.id)}">${laid.svg}</g>`);
      }
   }
   const w = box.x1 - box.x0;
   const h = box.y1 - box.y0;
   return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}" ` +
      `viewBox="${attr(box.x0)} ${attr(box.y0)} ${attr(w)} ${attr(h)}">` +
      `<defs>${markerDefs(theme)}${arrowheadDefs(theme, markerColors.filter(Boolean))}${hatch.join('')}</defs>` +
      parts.join('') +
      `</svg>`
   );
}

/** As the canvas draws one element: clipped by its frame, shifted by the frame's scroll. */
function shapeSvg(v: ShapeView, scroll: { x: number; y: number } | undefined, ctx: TileContext): string {
   if (!v.frameClip) return `<g data-eid="${esc(v.id)}">${renderShape(v, ctx.imageData)}</g>`;
   const shift = scroll && (scroll.x || scroll.y) ? ` transform="translate(${attr(-scroll.x)},${attr(-scroll.y)})"` : '';
   const c = v.frameClip;
   return (
      `<clipPath id="fclip-${esc(v.id)}"><rect x="${attr(c.x)}" y="${attr(c.y)}" width="${attr(c.width)}" height="${attr(c.height)}" /></clipPath>` +
      `<g data-eid="${esc(v.id)}" clip-path="url(#fclip-${esc(v.id)})"><g${shift}>${renderShape(v, ctx.imageData)}</g></g>`
   );
}

function distanceToSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
   const dx = b.x - a.x;
   const dy = b.y - a.y;
   const len = dx * dx + dy * dy;
   const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
   return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * The items at world point `p` among `candidates`, topmost first: `hitElement` tests drawn
 * elements (frames only by border and name strip), tables and sequence diagrams go by their
 * box, relationship lines by `tolerance` from the line. Generous on purpose: these are only
 * put in the DOM, which then decides exactly what the pointer is on. Layout items drawn
 * under a slide (locked) are never hit.
 */
export function overviewHits(
   candidates: readonly OverviewItem[],
   p: { x: number; y: number },
   tolerance: number,
   hitElement: (id: string, p: { x: number; y: number }, tolerance: number) => boolean
): OverviewItem[] {
   const inside = (b: Box, pad: number): boolean => p.x >= b.x0 + pad && p.x <= b.x1 - pad && p.y >= b.y0 + pad && p.y <= b.y1 - pad;
   const out: OverviewItem[] = [];
   for (const it of [...candidates].sort((a, b) => b.z - a.z)) {
      if (it.view) {
         if (!it.view.locked && hitElement(it.id, p, tolerance)) out.push(it);
      } else if (it.table) {
         if (inside(it.box, PAD)) out.push(it);
      } else if (it.diagram) {
         if (inside(it.box, PAD * 3)) out.push(it);
      } else if (it.path) {
         const pts = it.path;
         for (let i = 0; i < pts.length - 1; i++) {
            if (distanceToSegment(p, pts[i], pts[i + 1]) <= tolerance + 2) {
               out.push(it);
               break;
            }
         }
      }
   }
   return out;
}

/** True when segment a-b passes through (or within `pad` of) box `b`. */
function segmentMeetsBox(a: Point, c: Point, box: Box, pad: number): boolean {
   const x0 = box.x0 - pad;
   const y0 = box.y0 - pad;
   const x1 = box.x1 + pad;
   const y1 = box.y1 + pad;
   let t0 = 0;
   let t1 = 1;
   const dx = c.x - a.x;
   const dy = c.y - a.y;
   const clip = (p: number, q: number): boolean => {
      if (p === 0) return q >= 0;
      const r = q / p;
      if (p < 0) {
         if (r > t1) return false;
         if (r > t0) t0 = r;
      } else {
         if (r < t0) return false;
         if (r < t1) t1 = r;
      }
      return true;
   };
   return clip(-dx, a.x - x0) && clip(dx, x1 - a.x) && clip(-dy, a.y - y0) && clip(dy, y1 - a.y);
}

function segmentsNear(a: Point, b: Point, c: Point, d: Point, pad: number): boolean {
   const cross = (o: Point, p: Point, q: Point): number => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
   const d1 = cross(c, d, a);
   const d2 = cross(c, d, b);
   const d3 = cross(a, b, c);
   const d4 = cross(a, b, d);
   if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
   return (
      distanceToSegment(a, c, d) <= pad ||
      distanceToSegment(b, c, d) <= pad ||
      distanceToSegment(c, a, b) <= pad ||
      distanceToSegment(d, a, b) <= pad
   );
}

/** True when what `it` draws reaches into `box`. */
export function itemMeetsBox(it: OverviewItem, box: Box): boolean {
   if (!overlapBoxes(it.box, box)) return false;
   const p = it.path;
   if (!p || p.length < 2) return true;
   for (let i = 0; i < p.length - 1; i++) if (segmentMeetsBox(p[i], p[i + 1], box, PAD)) return true;
   return false;
}

/** True when what `a` and `b` draw overlap (lines by their course, everything else by its box). */
export function itemsMeet(a: OverviewItem, b: OverviewItem): boolean {
   if (!overlapBoxes(a.box, b.box)) return false;
   const pa = a.path && a.path.length > 1 ? a.path : null;
   const pb = b.path && b.path.length > 1 ? b.path : null;
   if (!pa) return itemMeetsBox(b, a.box);
   if (!pb) return itemMeetsBox(a, b.box);
   for (let i = 0; i < pa.length - 1; i++) {
      for (let j = 0; j < pb.length - 1; j++) if (segmentsNear(pa[i], pa[i + 1], pb[j], pb[j + 1], PAD * 2)) return true;
   }
   return false;
}

const overlapBoxes = (a: Box, b: Box): boolean => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
