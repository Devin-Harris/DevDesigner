import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import type { ProjectPage } from '../../../../services/editor-project-picture-renderer.service';

/** One picture, drawn once it is `wanted` (scrolled to). */
@Component({
   selector: 'dd-version-page',
   changeDetection: ChangeDetectionStrategy.OnPush,
   template: `
      <figure [attr.aria-label]="page$().title">
         <div class="paper" [style.aspect-ratio]="page$().aspect">
            @if (url$(); as url) {
               <img [src]="url" [alt]="page$().title" />
            } @else if (failed$()) {
               <span class="msg">Could not draw this</span>
            }
         </div>
         <figcaption>{{ page$().title }}</figcaption>
      </figure>
   `,
   styleUrl: './version-page.component.scss',
})
export class VersionPageComponent {
   readonly page$ = input.required<ProjectPage>({ alias: 'page' });
   readonly wanted$ = input(false, { alias: 'wanted' });
   protected readonly url$ = signal<string | null>(null);
   protected readonly failed$ = signal(false);
   private gone = false;

   constructor() {
      inject(DestroyRef).onDestroy(() => {
         this.gone = true;
         this.show(null);
      });
      effect(() => {
         if (this.wanted$()) void this.draw(this.page$());
      });
   }

   private async draw(page: ProjectPage): Promise<void> {
      try {
         const svg = await page.draw();
         if (this.gone || page !== this.page$()) return;
         this.show(URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })));
      } catch {
         this.failed$.set(true);
      }
   }

   private show(url: string | null): void {
      const before = this.url$();
      if (before) URL.revokeObjectURL(before);
      if (!this.gone) this.url$.set(url);
   }
}
