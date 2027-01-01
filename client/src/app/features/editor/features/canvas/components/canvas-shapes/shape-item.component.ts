import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { ArrowheadType } from '@devdesigner/shared';
import { CallPipe, AtPipe } from '../../../../../../shared/ui/pipes/collection.pipes';
import { FRAME_TITLE_H, FRAME_TITLE_W } from '../../../../helpers/element-geometry.helper';
import type { CodeDotAction, ImageView, ShapeView } from '../../../../models/shape-view.model';
import { CodeActionsService } from '../../../../services/code-actions.service';
import type { MediaKind } from '../../../../services/element-images.service';
import { EmbedFramesService } from '../../../../services/embed-frames.service';
import { FrameScrollService } from '../../../../services/frame-scroll.service';
import { GridTableService } from '../../../../services/grid-table.service';
import { MediaActionsService } from '../../../../services/media-actions.service';
import { EmbedFrameComponent } from '../../../../shared/components/embed-frame/embed-frame.component';
import { EmbedUrlBarComponent } from '../../../../shared/components/embed-frame/embed-url-bar.component';
import { MediaVideoComponent } from '../../../../shared/components/media-video/media-video.component';
import { ImageKindPipe, ImagePosterPipe, ImageUrlPipe } from '../../../../shared/pipes/element-image.pipes';
import { CanvasContent } from '../../services/canvas-content.service';
import { ShapeLayer } from './shape-layer';

/**
 * One element drawn on the canvas, with its selection box and handles. A component of its own
 * (rather than a block in the layer's template) so that a frame in which one element moved
 * checks that element only: with a thousand shapes in view, checking all of them took most of
 * every drag frame.
 */
@Component({
   // Attribute selector: the host has to be a real <g> inside the layer's <svg>.
   // eslint-disable-next-line @angular-eslint/component-selector
   selector: 'g[ddShapeItem]',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [
      AtPipe,
      CallPipe,
      EmbedFrameComponent,
      EmbedUrlBarComponent,
      ImageKindPipe,
      ImagePosterPipe,
      ImageUrlPipe,
      MediaVideoComponent,
   ],
   templateUrl: './shape-item.component.html',
   styleUrl: './shape-item.component.scss',
})
export class ShapeItemComponent {
   protected readonly layer = inject(ShapeLayer);
   protected readonly content = inject(CanvasContent);
   protected readonly embeds = inject(EmbedFramesService);
   private readonly codeActions = inject(CodeActionsService);
   private readonly grids = inject(GridTableService);
   private readonly frameScroll = inject(FrameScrollService);
   private readonly media = inject(MediaActionsService);

   readonly view$ = input.required<ShapeView>({ alias: 'view' });

   protected readonly frameTitleW = FRAME_TITLE_W;
   protected readonly frameTitleH = FRAME_TITLE_H;

   protected readonly interactive$ = this.layer.interactive$;
   /** Edited inline: its text and selection box are hidden (the textarea owns it). */
   protected readonly editing$ = computed(() => this.layer.editingId$() === this.view$().id);
   /** Being cropped inline: the crop overlay draws it instead. */
   protected readonly cropping$ = computed(() => this.media.croppingId() === this.view$().id);
   /** The pointer is over the picture (GIFs set to play on hover animate meanwhile). */
   protected readonly hovered$ = signal(false);

   /** The element's own transform, shifted by the scroll of the frame holding it. */
   protected readonly transform$ = computed(() => {
      const { frameScroll, transform } = this.view$();
      const scroll = frameScroll ? this.frameScroll.transformOf$()(frameScroll) : null;
      return scroll && transform ? `${scroll} ${transform}` : (scroll ?? transform);
   });

   /** The selected cell range of a grid table, in its own coordinates (null when none). */
   protected readonly cellRange$ = computed(() => {
      const { id, grid: g } = this.view$();
      const r = g ? this.grids.range() : null;
      if (!g || !r || r.id !== id || !this.interactive$()) return null;
      const x = g.colEdges[r.c0];
      const x1 = g.colEdges[r.c1 + 1];
      const y = g.rowEdges[r.r0];
      const y1 = g.rowEdges[r.r1 + 1];
      return x1 === undefined || y1 === undefined ? null : { x, y, width: x1 - x, height: y1 - y };
   });

   /**
    * What an image element draws: the file, except a GIF stays on its first frame until its
    * playback says go (auto = always; hover = while hovered; click = while selected, the
    * canvas stand-in for a click).
    */
   protected pictureSrc(
      img: ImageView,
      selected: boolean,
      hovered: boolean,
      kind: MediaKind | null,
      url: string | null,
      poster: string | null
   ): string | null {
      if (kind !== 'gif') return url;
      const playback = img.playback ?? 'click';
      return playback === 'auto' || (playback === 'hover' ? hovered : selected) ? url : poster;
   }

   /** SVG marker url for an arrowhead type, or null for 'none'. */
   protected markerUrl(type: ArrowheadType): string | null {
      return type === 'none' ? null : `url(#dd-ah-${type})`;
   }

   /** Length of a side's grab strip: the side minus room for the corner handles. */
   protected edgeLen(side: number): number {
      return Math.max(0, side - 12);
   }

   /** A live frame's address was typed in: save it (the page loads from the new value). */
   protected commitEmbedUrl(id: string, url: string): void {
      void this.content.updateElement(id, { text: url });
   }

   /** Drag a split diff's middle rule: sets the left side's share of the card's width. */
   protected onDiffDivider(id: string, event: PointerEvent): void {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      const el = this.content.elements().find((e) => e.id === id);
      const ctm = (event.target as SVGGraphicsElement).getScreenCTM()?.inverse();
      if (!el || !ctm || !this.content.canEdit$()) return;
      const start = el.diffSplit;
      let split = start;
      const move = (e: PointerEvent): void => {
         const x = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm).x;
         split = Math.round(Math.min(0.85, Math.max(0.15, (x - el.x) / el.width)) * 1000) / 1000;
         this.content.patchElementLocal(id, { diffSplit: split });
      };
      const up = (): void => {
         window.removeEventListener('pointermove', move);
         window.removeEventListener('pointerup', up);
         window.removeEventListener('pointercancel', up);
         if (split !== start && split != null) void this.content.updateElement(id, { diffSplit: split });
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      // Without this a cancelled pointer left the move listener attached (PR-18).
      window.addEventListener('pointercancel', up);
   }

   /** A control dot on a code block's title bar. */
   protected onDot(action: CodeDotAction, id: string, event: PointerEvent): void {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      if (!this.content.canEdit$()) return;
      switch (action) {
         case 'delete':
            void this.content.deleteElement(id);
            break;
         case 'collapse':
            void this.codeActions.toggleCollapsed(id);
            break;
         case 'fit':
            void this.codeActions.fitToContent([id]);
            break;
      }
   }

   protected onGridBorder(id: string, axis: 'col' | 'row', index: number, event: PointerEvent): void {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      this.grids.beginBorderDrag(id, axis, index, event);
   }

   protected onGridBorderFit(id: string, axis: 'col' | 'row', index: number, event: MouseEvent): void {
      event.stopPropagation();
      event.preventDefault();
      this.grids.autoFit(id, axis, index);
   }

   protected onGridFitAll(id: string, event: MouseEvent): void {
      event.stopPropagation();
      event.preventDefault();
      this.grids.autoFitAll(id);
   }
}
