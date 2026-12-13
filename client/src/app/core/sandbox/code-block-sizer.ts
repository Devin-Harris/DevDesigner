import type { CanvasElementModel } from '@devdesigner/shared';

/**
 * Measures a code block's content (browser-measured fonts). The sandbox sizes seeded code
 * blocks with it; the editor feature implements it and `app.config.ts` binds it, so `core/`
 * never imports a feature.
 */
export abstract class CodeBlockSizer {
   /** Loads what `size()` needs; await it before the first `size()`. */
   abstract ready(): Promise<void>;
   abstract size(el: CanvasElementModel): { width: number; height: number };
}

/**
 * A sizer whose implementation is imported on first `ready()`, so the editor's render code
 * stays out of the startup bundle (perf round 2, PN-10).
 */
export class LazyCodeBlockSizer extends CodeBlockSizer {
   private impl: CodeBlockSizer | null = null;
   private loading: Promise<void> | null = null;

   constructor(private readonly load: () => Promise<CodeBlockSizer>) {
      super();
   }

   ready(): Promise<void> {
      this.loading ??= this.load().then((impl) => {
         this.impl = impl;
      });
      return this.loading;
   }

   size(el: CanvasElementModel): { width: number; height: number } {
      if (!this.impl) throw new Error('CodeBlockSizer used before ready()');
      return this.impl.size(el);
   }
}
