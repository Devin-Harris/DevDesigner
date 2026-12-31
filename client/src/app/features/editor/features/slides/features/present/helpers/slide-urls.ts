import type { RenderedSlide } from '../../../services/slide-render.service';

/** Object URLs of slide pictures, made when first asked for and all revoked together. */
export class SlideUrls {
   private readonly made = new Map<RenderedSlide, readonly string[]>();

   /** One picture per build step (a single one for slides without steps); none while the slide is not drawn. */
   readonly of = (slide: RenderedSlide): readonly string[] => {
      if (slide.pending) return [];
      let urls = this.made.get(slide);
      if (!urls) {
         urls = (slide.maxStep > 0 ? slide.stepSvgs : [slide.svg]).map((svg) =>
            URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
         );
         this.made.set(slide, urls);
      }
      return urls;
   };

   /** The picture at a build step ('' while the slide is not drawn). */
   at(slide: RenderedSlide | undefined, step: number): string {
      const urls = slide ? this.of(slide) : [];
      return urls[Math.min(step, urls.length - 1)] ?? '';
   }

   dispose(): void {
      for (const urls of this.made.values()) urls.forEach((u) => URL.revokeObjectURL(u));
      this.made.clear();
   }
}
