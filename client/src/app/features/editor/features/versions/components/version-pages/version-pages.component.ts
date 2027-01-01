import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import type { SchemaModel } from '@devdesigner/shared';
import { SeenDirective } from '../../../../../../shared/ui/directives/seen.directive';
import { EditorProjectPictureRenderer } from '../../../../services/editor-project-picture-renderer.service';
import { VersionPageComponent } from './version-page.component';

/** What a version looks like: a picture of every slide and of the canvas beside them. */
@Component({
   selector: 'dd-version-pages',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [SeenDirective, VersionPageComponent],
   template: `
      @for (page of shown$(); track page) {
         <div #spot="ddSeen" class="page" ddSeen [class.whole]="page.aspect === null">
            <dd-version-page [page]="page" [wanted]="spot.seen$()" />
         </div>
      } @empty {
         <p class="none">Nothing on the canvas</p>
      }
   `,
   styleUrl: './version-pages.component.scss',
   host: { '[class.many]': 'shown$().length > 1' },
})
export class VersionPagesComponent {
   private readonly renderer = inject(EditorProjectPictureRenderer);
   readonly schema$ = input.required<SchemaModel>({ alias: 'schema' });
   /** Splitting a large project into pages takes a moment: after the dialog has shown the choice. */
   private readonly ready$ = signal<SchemaModel | null>(null);
   protected readonly shown$ = computed(() => {
      const schema = this.ready$();
      return schema ? untracked(() => this.renderer.pagesOf(schema)) : [];
   });

   constructor() {
      effect((onCleanup) => {
         const schema = this.schema$();
         const timer = setTimeout(() => this.ready$.set(schema));
         onCleanup(() => clearTimeout(timer));
      });
   }
}
