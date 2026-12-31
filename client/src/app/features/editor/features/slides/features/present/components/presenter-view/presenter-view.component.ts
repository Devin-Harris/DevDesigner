import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { IconComponent } from '../../../../../../../../shared/ui/components/icon/icon.component';

const NOTE_SIZES = [14, 16, 19, 23, 28, 34];

/**
 * What the presenter sees in their own window while the audience sees the slides: the slide on
 * screen, what the next press brings, the notes and the time.
 */
@Component({
   selector: 'dd-presenter-view',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [IconComponent],
   templateUrl: './presenter-view.component.html',
   styleUrl: './presenter-view.component.scss',
})
export class PresenterViewComponent {
   /** Picture of the slide on screen, and of what comes next ('' at the end). */
   readonly current$ = input('', { alias: 'current' });
   readonly upNext$ = input('', { alias: 'upNext' });
   readonly atEnd$ = input(false, { alias: 'atEnd' });
   readonly notes$ = input('', { alias: 'notes' });
   readonly position$ = input(1, { alias: 'position' });
   readonly count$ = input(1, { alias: 'count' });
   readonly clicks$ = input(0, { alias: 'clicks' });
   readonly clickStep$ = input(0, { alias: 'clickStep' });
   readonly elapsed$ = input('', { alias: 'elapsed' });
   readonly running$ = input(true, { alias: 'running' });
   readonly time$ = input('', { alias: 'time' });
   readonly blank$ = input<'black' | 'white' | null>(null, { alias: 'blank' });
   readonly canPrev$ = input(true, { alias: 'canPrev' });

   readonly prev = output();
   readonly next = output();
   readonly toggleClock = output();
   readonly resetClock = output();
   readonly blankTo = output<'black' | 'white'>();
   readonly exit = output();

   private readonly size = signal(1);
   protected readonly noteSize$ = computed(() => NOTE_SIZES[this.size()]);
   protected readonly canShrink$ = computed(() => this.size() > 0);
   protected readonly canGrow$ = computed(() => this.size() < NOTE_SIZES.length - 1);

   protected resizeNotes(by: number): void {
      this.size.update((s) => Math.max(0, Math.min(NOTE_SIZES.length - 1, s + by)));
   }
}
