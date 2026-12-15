import type { ElementImagesService } from '../../../services/element-images.service';
import type { Box } from '../../../models/geometry.model';
import { embedFonts } from '../../../helpers/font-embed.helper';
import { tileSvg, type OverviewItem, type TileContext } from './overview-scene.helper';
import { THUMB_PX } from '../overview.constants';

/**
 * Draws overview tiles and patches: the items' SVG (the export's renderers, with the web fonts
 * embedded as in the PNG export) rasterized into a canvas. Pictures go in as small thumbnails,
 * fetched on first use; `onThumb` is told when one arrives so tiles drawn without it redraw.
 */
export class OverviewRaster {
   /** fileId -> small `data:` picture (shared with the tiles' TileContext). */
   readonly thumbs = new Map<string, string>();
   private readonly loading = new Set<string>();

   constructor(
      private readonly images: ElementImagesService,
      private readonly onThumb: (fileId: string) => void
   ) {}

   /**
    * `items` (bottom first) drawn over the world rect `box` at `scale` device px per world unit.
    * `missing` lists the pictures drawn without their thumbnail. One that arrives while this draw
    * runs would never trigger `onThumb` for it (the caller hasn't stored the result yet), so the
    * draw is repeated once with it.
    */
   async draw(
      items: readonly OverviewItem[],
      box: Box,
      scale: number,
      ctx: TileContext
   ): Promise<{ canvas: HTMLCanvasElement; missing: Set<string> } | null> {
      const first = await this.drawOnce(items, box, scale, ctx);
      if (!first || ![...first.missing].some((f) => this.thumbs.has(f))) return first;
      return this.drawOnce(items, box, scale, ctx);
   }

   private async drawOnce(
      items: readonly OverviewItem[],
      box: Box,
      scale: number,
      ctx: TileContext
   ): Promise<{ canvas: HTMLCanvasElement; missing: Set<string> } | null> {
      const drawn = items.filter((it) => !it.domOnly);
      const missing = new Set<string>();
      for (const it of drawn) {
         const fileId = it.view?.image?.fileId;
         if (fileId && !this.thumbs.has(fileId)) {
            missing.add(fileId);
            this.loadThumb(fileId);
         }
      }
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((box.x1 - box.x0) * scale));
      canvas.height = Math.max(1, Math.round((box.y1 - box.y0) * scale));
      if (!drawn.length) return { canvas, missing };
      try {
         const svg = await embedFonts(tileSvg(drawn, box, canvas.width, canvas.height, ctx));
         const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
         try {
            const img = new Image();
            img.src = url;
            await img.decode();
            canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
         } finally {
            URL.revokeObjectURL(url);
         }
      } catch {
         return null;
      }
      return { canvas, missing };
   }

   private loadThumb(fileId: string): void {
      if (this.loading.has(fileId)) return;
      this.loading.add(fileId);
      void this.images
         .stillDataUrl(fileId)
         .then((url) => (url ? shrink(url, THUMB_PX) : null))
         .then((thumb) => {
            this.loading.delete(fileId);
            if (!thumb) return;
            this.thumbs.set(fileId, thumb);
            this.onThumb(fileId);
         })
         .catch(() => this.loading.delete(fileId));
   }
}

/** A picture scaled down to at most `max` px on its longer side, as a `data:` URI. */
async function shrink(url: string, max: number): Promise<string> {
   const img = new Image();
   img.src = url;
   await img.decode();
   const w = img.naturalWidth || max;
   const h = img.naturalHeight || max;
   const s = Math.min(1, max / Math.max(w, h));
   if (s === 1 && url.length < 400_000) return url;
   const c = document.createElement('canvas');
   c.width = Math.max(1, Math.round(w * s));
   c.height = Math.max(1, Math.round(h * s));
   c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
   return c.toDataURL('image/png');
}
