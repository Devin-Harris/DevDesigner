import type { CanvasElementModel, ElementBinding, TableModel } from '@devdesigner/shared';
import { embedLabel, hasThemeStroke, isEmbedUrl } from '@devdesigner/shared';
import type { Box, Point } from '../../models/geometry.model';
import type { ShapeView } from '../../models/shape-view.model';
import { usableRuns } from '../rich-text.helper';
import {
   absolutePoints,
   type RotatedBox,
   elementBox,
   elementCenter,
   FRAME_TITLE_H,
   FRAME_TITLE_W,
   tableBox,
} from '../element-geometry.helper';
import { curvedPath, freehandFillPath, polylinePath } from '../freedraw-path.helper';
import { textInkInsets } from '../text-metrics';
import { elbowLineRoute } from '../route.helper';
import { fontWeightFor } from './fonts';
import { SURFACE_FILL, contrastSafe, sentinelColor, type ThemeColors } from './theme-colors';
import { DEFAULT_FONT_SIZE, LINE_HEIGHT, layoutTextBlock } from './text-layout';
import { codeBlockView } from './code-block.render';
import { gridTableView } from './grid-table.render';
import { clipFramesOf, holdingFrame } from './frame-scroll.helper';
import {
   arrowLabel,
   boxToBbox,
   dashArray,
   fillOf,
   imageView,
   hasMixedCorners,
   rectCornerRadii,
   rectCornerRadius,
   roundedRectPath,
   roundedPolygonPath,
   shapeCornerRadii,
   shapeVertices,
   rotation,
   lineEnds,
   shapeLabel,
   splitAtGaps,
} from './shape-primitives';

interface ViewMemo {
   el: CanvasElementModel;
   /** What else the view was built from. */
   generation: number;
   selected: boolean;
   diffEditing: boolean;
   theme: ThemeColors | undefined;
   bound: string;
   view: ShapeView;
   clip?: { key: string; view: ShapeView; base: ShapeView };
}

/**
 * Per-element memo for `buildShapeViews` (one per caller, e.g. the editor canvas). An element
 * whose model and inputs (selection, theme guard, bound-end boxes, font generation) are
 * unchanged keeps its previous view object, so layout work runs only for what changed and
 * `@for` sees the same object.
 */
export class ShapeViewCache {
   readonly entries = new Map<string, ViewMemo>();
}

/** Two values equal by reference, or arrays/plain objects equal one level down. */
function sameField(a: unknown, b: unknown): boolean {
   if (a === b) return true;
   if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((x, i) => x === b[i] || sameShallow(x, b[i]));
   }
   return sameShallow(a, b);
}

function sameShallow(a: unknown, b: unknown): boolean {
   if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) {
      return false;
   }
   const ka = Object.keys(a);
   if (ka.length !== Object.keys(b).length) return false;
   return ka.every((k) => (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k]);
}

/** Same element content (derived copies such as themed or placeholder elements count as equal). */
function sameElement(a: CanvasElementModel, b: CanvasElementModel): boolean {
   if (a === b) return true;
   const ka = Object.keys(a) as (keyof CanvasElementModel)[];
   if (ka.length !== Object.keys(b).length) return false;
   return ka.every((k) => sameField(a[k], b[k]));
}

const sameTheme = (a: ThemeColors | undefined, b: ThemeColors | undefined): boolean =>
   a === b || (a?.canvasBg === b?.canvasBg && a?.text === b?.text && a?.surface === b?.surface);

const boxKey = (b: RotatedBox | null): string => (b ? `${b.x0},${b.y0},${b.x1},${b.y1},${b.angle ?? 0}` : '-');

/**
 * Build render views for every element, resolving styling, rotation, bound arrow
 * endpoints, text layout, and shape labels. Bound connectors route around other
 * shapes/tables. `tables`/`elements` supply binding targets and obstacles.
 */
export function buildShapeViews(
   elements: readonly CanvasElementModel[],
   tables: readonly TableModel[],
   selectedIds: ReadonlySet<string>,
   canvasTheme?: ThemeColors,
   messageBoxes?: ReadonlyMap<string, Box>,
   /** A diff code block being edited: drawn as two plain halves under its two editors. */
   diffEditingId?: string | null,
   /** Reuse unchanged views from earlier calls; `generation` changes when web fonts load. */
   memo?: { cache: ShapeViewCache; generation: number }
): ShapeView[] {
   const tableById = new Map(tables.map((t) => [t.id, t]));
   const elementById = new Map(elements.map((e) => [e.id, e]));
   // Items on a filled slide are kept readable against the slide, not the canvas
   // (a deck theme's dark text on a light slide must not flip in dark mode).
   const guards = new Map<string, ThemeColors | undefined>();
   const guardFor = (element: CanvasElementModel): ThemeColors | undefined => {
      if (!element.slideId || !canvasTheme) return canvasTheme;
      if (guards.has(element.slideId)) return guards.get(element.slideId);
      const frame = elementById.get(element.slideId);
      const guard =
         frame &&
         frame.fillStyle !== 'none' &&
         frame.backgroundColor &&
         frame.backgroundColor !== SURFACE_FILL &&
         frame.backgroundColor !== 'transparent'
            ? { ...canvasTheme, canvasBg: frame.backgroundColor }
            : canvasTheme;
      guards.set(element.slideId, guard);
      return guard;
   };
   const targetBox = (binding: ElementBinding): RotatedBox | null => {
      if (binding.targetKind === 'message') {
         return messageBoxes?.get(binding.targetId) ?? null;
      }
      if (binding.targetKind === 'table') {
         const t = tableById.get(binding.targetId);
         return t ? tableBox(t) : null;
      }
      const e = elementById.get(binding.targetId);
      return e ? { ...elementBox(e), angle: e.angle } : null;
   };

   const seen = memo?.cache.entries;
   const views = elements.map((element) => {
      if (!memo || !seen) return buildView(element);
      const theme = guardFor(element);
      const bound =
         element.type === 'line' || element.type === 'arrow'
            ? `|${element.startBinding ? boxKey(targetBox(element.startBinding)) : ''}|${element.endBinding ? boxKey(targetBox(element.endBinding)) : ''}`
            : '';
      const selected = selectedIds.has(element.id);
      const diffEditing = element.id === diffEditingId;
      const prev = seen.get(element.id);
      if (
         prev &&
         prev.generation === memo.generation &&
         prev.selected === selected &&
         prev.diffEditing === diffEditing &&
         prev.bound === bound &&
         sameTheme(prev.theme, theme) &&
         sameElement(prev.el, element)
      ) {
         // An equal copy becomes the one to compare with, so next time identity settles it.
         prev.el = element;
         return prev.view;
      }
      const view = buildView(element);
      seen.set(element.id, { el: element, generation: memo.generation, selected, diffEditing, theme, bound, view });
      return view;
   });
   if (seen && seen.size > elementById.size) {
      for (const id of [...seen.keys()]) if (!elementById.has(id)) seen.delete(id);
   }

   function buildView(element: CanvasElementModel): ShapeView {
      const theme = guardFor(element);
      const box = elementBox(element);
      const center = elementCenter(element);
      // Text in the stroke color always stays readable against the page. An outline may blend
      // in, so a deck theme color is drawn as picked ("Surface" on a dark slide must not turn
      // into the app's text color).
      const textColor = contrastSafe(element.strokeColor, theme);
      const stroke = hasThemeStroke(element) ? sentinelColor(element.strokeColor, theme) : textColor;
      const { fill, fillOpacity, hatch } = fillOf(element, theme);
      const base: ShapeView = {
         id: element.id,
         type: element.type,
         selected: selectedIds.has(element.id),
         opacity: element.opacity / 100,
         stroke,
         strokeOpacity: (element.strokeOpacity ?? 100) / 100,
         strokeWidth: element.strokeWidth,
         dash: dashArray(element),
         fill,
         fillOpacity: fillOpacity * ((element.fillOpacity ?? 100) / 100),
         hatch,
         transform: rotation(element, center),
         freehand: false,
         markerStart: 'none',
         markerEnd: 'none',
         markerColor: stroke,
         bbox: boxToBbox(box),
      };

      switch (element.type) {
         case 'rectangle':
            base.rect = {
               x: element.x,
               y: element.y,
               width: element.width,
               height: element.height,
               rx: rectCornerRadius(element),
               d: hasMixedCorners(element)
                  ? roundedRectPath(element.x, element.y, element.width, element.height, rectCornerRadii(element))
                  : undefined,
            };
            base.label = shapeLabel(element, base.bbox, theme);
            break;
         case 'code':
            base.code = codeBlockView(element, theme, element.id === diffEditingId);
            // The card carries its own fill; the SVG layer draws the border from stroke.
            base.fill = base.code.background;
            break;
         case 'grid':
            base.grid = gridTableView(element, theme, stroke, fill);
            break;
         case 'embed': {
            // A live frame: a card (exports and placeholders draw this) under the page.
            const rx = element.cornerRadius ?? 8;
            base.rect = { x: element.x, y: element.y, width: element.width, height: element.height, rx };
            const url = isEmbedUrl(element.text) ? element.text!.trim() : null;
            base.embed = { x: element.x, y: element.y, width: element.width, height: element.height, rx, url };
            base.label = layoutTextBlock(
               url ? embedLabel(url) : 'Live frame',
               { x: element.x, y: element.y, width: element.width, height: element.height },
               {
                  fontSize: Math.max(11, Math.min(16, Math.round(element.height / 22))),
                  fontFamilyKey: 'normal',
                  fontWeight: 500,
                  color: textColor,
                  align: 'center',
                  vAlign: 'middle',
                  padding: 12,
                  wrap: true,
               }
            );
            break;
         }
         case 'image':
            if (element.fileId) {
               base.image = imageView(element, element.fileId);
            }
            break;
         case 'frame': {
            // A page outline: square corners, transparent unless a fill was chosen,
            // with its name sitting above the top-left corner (outside the frame, so
            // it never lands in an export crop).
            base.rect = { x: element.x, y: element.y, width: element.width, height: element.height, rx: 0 };
            // A scrollable area is a viewport, not a page: a faint dashed outline, no name.
            if (element.scrollable) {
               base.dash = '4 4';
               base.strokeOpacity = Math.min(base.strokeOpacity, 0.6);
               break;
            }
            // A slide's name is drawn on the slide outline instead (editor overlay).
            if (element.text && !element.slide) {
               base.label = layoutTextBlock(
                  element.text,
                  { x: element.x, y: element.y - FRAME_TITLE_H, width: FRAME_TITLE_W, height: FRAME_TITLE_H },
                  {
                     fontSize: 14,
                     fontFamilyKey: 'normal',
                     fontWeight: 600,
                     color: textColor,
                     align: 'left',
                     vAlign: 'middle',
                     padding: 0,
                     wrap: false,
                  }
               );
            }
            break;
         }
         case 'ellipse':
            base.ellipse = {
               cx: element.x + element.width / 2,
               cy: element.y + element.height / 2,
               rx: element.width / 2,
               ry: element.height / 2,
            };
            base.label = shapeLabel(element, base.bbox, theme);
            break;
         case 'diamond': {
            const midX = element.x + element.width / 2;
            const midY = element.y + element.height / 2;
            base.polygon = [
               `${midX},${element.y}`,
               `${element.x + element.width},${midY}`,
               `${midX},${element.y + element.height}`,
               `${element.x},${midY}`,
            ].join(' ');
            base.roundedPath = roundedCorners(element);
            base.label = shapeLabel(element, base.bbox, theme);
            break;
         }
         case 'triangle':
            base.polygon = [
               `${element.x + element.width / 2},${element.y}`,
               `${element.x + element.width},${element.y + element.height}`,
               `${element.x},${element.y + element.height}`,
            ].join(' ');
            base.roundedPath = roundedCorners(element);
            base.label = shapeLabel(element, base.bbox, theme);
            break;
         case 'freedraw':
            // Non-finite points are gaps a live eraser drag has cut; draw each piece apart.
            base.path = splitAtGaps(absolutePoints(element))
               .map((run) => freehandFillPath(run, element.strokeWidth))
               .join(' ');
            base.freehand = true;
            base.centerline = splitAtGaps(absolutePoints(element))
               .map((run) => polylinePath(run))
               .join(' ');
            base.fill = stroke;
            break;
         case 'line':
         case 'arrow': {
            const ends: Point[] = lineEnds(element, targetBox);
            const curvature = ends.length >= 2 && !element.elbow ? (element.curvature ?? 0) : 0;
            let labelAt: Point | undefined;
            if (element.elbow && ends.length >= 2) {
               // Right-angle route through the stored bends (interior points), or a
               // default midpoint elbow. Each segment gets a drag handle (ERD-style).
               const s = ends[0];
               const t = ends[ends.length - 1];
               const route = elbowLineRoute(s, t, absolutePoints(element).slice(1, -1));
               base.path = polylinePath(route);
               base.elbowRoute = route;
               base.elbowSegments = [];
               for (let i = 0; i < route.length - 1; i += 1) {
                  const p = route[i];
                  const q = route[i + 1];
                  if (p.x === q.x && p.y === q.y) continue;
                  base.elbowSegments.push({
                     index: i,
                     mid: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 },
                     orient: Math.abs(p.y - q.y) < 0.5 ? 'h' : 'v',
                  });
               }
               const midSeg = base.elbowSegments[Math.floor(base.elbowSegments.length / 2)];
               labelAt = midSeg?.mid ?? { x: (s.x + t.x) / 2, y: (s.y + t.y) / 2 };
            } else if (Math.abs(curvature) > 0.5) {
               const curve = curvedPath(ends[0], ends[ends.length - 1], curvature);
               base.path = curve.path;
               base.bend = curve.mid;
               labelAt = curve.mid;
            } else {
               base.path = polylinePath(ends);
               if (ends.length >= 2) {
                  base.bend = {
                     x: (ends[0].x + ends[ends.length - 1].x) / 2,
                     y: (ends[0].y + ends[ends.length - 1].y) / 2,
                  };
               }
            }
            base.fill = 'none';
            // Default arrowheads: arrow => end only; line => none. Element can override.
            const defaultEnd: ShapeView['markerEnd'] = element.type === 'arrow' ? 'arrow' : 'none';
            base.markerStart = element.startArrowhead ?? 'none';
            base.markerEnd = element.endArrowhead ?? defaultEnd;
            if (ends.length >= 2) {
               base.ends = { start: ends[0], end: ends[ends.length - 1] };
               base.label = arrowLabel(element, labelAt ?? ends[0], labelAt ? labelAt : ends[ends.length - 1], theme);
            }
            // Recompute bbox from resolved ends so the selection box tracks bindings.
            if (ends.length) {
               const pts = base.elbowRoute ?? ends;
               const xs = pts.map((p) => p.x);
               const ys = pts.map((p) => p.y);
               base.bbox = {
                  x: Math.min(...xs),
                  y: Math.min(...ys),
                  width: Math.max(...xs) - Math.min(...xs),
                  height: Math.max(...ys) - Math.min(...ys),
               };
            }
            break;
         }
         case 'text': {
            // Text hugs its glyphs and never wraps: the box is sized to the content
            // (resizing scales the font instead). The one exception is legacy text
            // that was resized narrower before this model — it keeps its wrapping
            // until it is next edited, so existing drawings do not change.
            const tFontSize = element.fontSize ?? DEFAULT_FONT_SIZE;
            const tWeight = element.bold ? 800 : fontWeightFor(element.strokeWidth);
            // Legacy-wrapped text is recognised from its stored HEIGHT (taller than its
            // explicit lines), which — unlike a width measurement — does not depend on
            // whether the web font has loaded yet.
            const explicitLines = (element.text ?? '').split('\n').length;
            const lineH = tFontSize * (element.lineHeight ?? LINE_HEIGHT);
            const legacyWrapped = element.wrap ?? element.height > explicitLines * lineH + 4 + lineH * 0.5;
            // Lay out in the stored layout box (where the editor draws it), not the
            // glyph-trimmed `elementBox`, or the glyphs shift down by the top inset.
            const layoutBox = { x: element.x, y: element.y, width: element.width, height: element.height };
            base.text = layoutTextBlock(element.text ?? '', layoutBox, {
               fontSize: tFontSize,
               fontFamilyKey: element.fontFamily,
               fontWeight: tWeight,
               italic: element.italic,
               color: textColor,
               align: element.textAlign ?? 'left',
               vAlign: element.verticalAlign ?? 'top',
               padding: 2,
               wrap: legacyWrapped,
               lineHeight: element.lineHeight,
               runs: usableRuns(element.text ?? '', element.runs),
               resolveColor: (c) => contrastSafe(c, theme),
            });
            const contentH = base.text.lines.length * tFontSize * (element.lineHeight ?? LINE_HEIGHT) + 4;
            // The outline hugs the glyphs (the layout box keeps its line-height padding).
            const ink = textInkInsets(element);
            const bottom = legacyWrapped ? contentH : element.height - ink.bottom;
            base.bbox = {
               x: element.x + ink.left,
               y: element.y + ink.top,
               width: Math.max(1, element.width - ink.left - ink.right),
               height: Math.max(1, bottom - ink.top),
            };
            break;
         }
      }
      return base;
   }
   // Frames are page backdrops: draw them beneath everything else (stable sort).
   // Frames set to clip their content (or scroll it): shapes whose centre lies inside the
   // (smallest) such frame on the same slide are cut to its box. Slides keep their own clipping.
   const clipFrames = clipFramesOf(elements);
   // Views can be shared through the memo, so a clipped one is a copy (itself memoized).
   const out = clipFrames.length
      ? views.map((v) => {
           const el = elementById.get(v.id);
           const f = el ? holdingFrame(el, clipFrames) : undefined;
           if (!f) return v;
           const frameClip = { x: f.x, y: f.y, width: f.width, height: f.height };
           const frameScroll = f.scrollable ? f.id : undefined;
           const entry = seen?.get(v.id);
           const key = `${f.x},${f.y},${f.width},${f.height},${frameScroll ?? ''}`;
           if (entry?.clip && entry.clip.key === key && entry.clip.base === v) return entry.clip.view;
           const clipped = frameScroll ? { ...v, frameClip, frameScroll } : { ...v, frameClip };
           if (entry) entry.clip = { key, view: clipped, base: v };
           return clipped;
        })
      : views;
   const backdrops = out.filter((v) => v.type === 'frame');
   return backdrops.length ? [...backdrops, ...out.filter((v) => v.type !== 'frame')] : out;
}

/** A diamond/triangle's outline with rounded corners, or undefined while every corner is sharp. */
function roundedCorners(element: CanvasElementModel): string | undefined {
   const radii = shapeCornerRadii(element);
   return radii.some((r) => r > 0) ? roundedPolygonPath(shapeVertices(element), radii) : undefined;
}
