import {
   ChangeDetectionStrategy,
   Component,
   DestroyRef,
   ElementRef,
   afterNextRender,
   computed,
   effect,
   inject,
   input,
   inputBinding,
   output,
   outputBinding,
   signal,
   untracked,
   viewChild,
} from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RealtimeService } from '../../../../../../core/realtime/realtime.service';
import { notifySignal } from '../../../../../../shared/helpers/signals';
import { slideAtStep, type RenderedSlide, type SlideMedia } from '../../services/slide-render.service';
import type { SlideShow } from '../../services/slide-show';
import { SlideMediaLayerComponent } from './components/slide-media-layer/slide-media-layer.component';
import { SlideScrollLayerComponent } from './components/slide-scroll-layer/slide-scroll-layer.component';
import { presentCommand, type PresentCommand, SlideNumber } from './helpers/present-keys';
import { ShowNavigator } from './helpers/show-navigator';
import { SlideUrls } from './helpers/slide-urls';
import { SlideTouch } from './helpers/swipe';
import { TransitionRunner } from './helpers/transition-runner';
import { PresenterWindowService } from './services/presenter-window.service';
import { LaserOverlayComponent } from './components/laser-overlay/laser-overlay.component';
import { PresenterControlsComponent } from './components/presenter-controls/presenter-controls.component';
import { IconComponent } from '../../../../../../shared/ui/components/icon/icon.component';
import { StopClicksDirective } from '../../../../../../shared/ui/directives/stop-clicks.directive';
import { CallPipe } from '../../../../../../shared/ui/pipes/collection.pipes';

/** The next morph is built once the slide has rested this long. */
const PREBUILD_AFTER_MS = 250;
/** Touch screens have no hover: the control bar shows for this long when called up. */
const TOUCH_BAR_MS = 4000;

/**
 * Full-screen slide presenter. Each slide is a pre-rendered SVG (the same image
 * the PDF/PNG export produces), so what is shown always matches the canvas.
 * Transitions are played on temporary layers and never touch project data.
 *
 * Keys are in helpers/present-keys.ts. A click or a swipe steps too.
 */
@Component({
   selector: 'dd-present-mode',
   changeDetection: ChangeDetectionStrategy.OnPush,
   providers: [PresenterWindowService],
   imports: [
      CallPipe,
      IconComponent,
      StopClicksDirective,
      LaserOverlayComponent,
      PresenterControlsComponent,
      SlideMediaLayerComponent,
      SlideScrollLayerComponent,
   ],
   templateUrl: './present-mode.component.html',
   styleUrl: './present-mode.component.scss',
   host: {
      '(document:keydown)': 'onKey($event)',
      '(document:fullscreenchange)': 'onFullscreenChange()',
      '(window:resize)': 'resized$.notify()',
   },
})
export class PresentModeComponent {
   readonly show = input.required<SlideShow>();
   readonly startIndex = input<number>(0);
   /** Preview: play one transition into the second slide, then close by itself. */
   readonly autoplay = input<boolean>(false);
   /** Follow another participant's presentation (their participant id). */
   readonly follow = input<string | null>(null);
   /** Emits the id of the slide that was showing when the presenter closed. */
   readonly closed = output<string | null>();

   private readonly destroyRef = inject(DestroyRef);
   private readonly realtime = inject(RealtimeService);
   private readonly snackBar = inject(MatSnackBar);
   private readonly rootRef = viewChild.required<ElementRef<HTMLElement>>('root');
   private readonly overlayRef = viewChild.required<ElementRef<HTMLElement>>('overlay');
   private readonly controls = viewChild(PresenterControlsComponent);

   private readonly presenterWindow = inject(PresenterWindowService);

   /** The slides in order; ones the show has not reached yet may still be drawing. */
   protected readonly slides$ = computed(() => this.show().slides());
   private readonly urls = new SlideUrls();
   /** Plays transitions on the overlay layers. */
   private readonly runner = new TransitionRunner(() => this.overlayRef().nativeElement);
   private readonly nav = new ShowNavigator(this.show, this.runner, this.urls);
   protected readonly index$ = this.nav.index$;
   protected readonly step$ = this.nav.step$;
   protected readonly busy$ = this.runner.busy;
   protected readonly showNotes$ = signal(false);
   /** Overview of every slide (G); click one to jump there. */
   protected readonly showGrid$ = signal(false);
   /** One picture per slide for the overview: the slide with everything shown ('' until it is drawn). */
   protected readonly gridThumbs$ = computed(() =>
      this.slides$().map((s) => ({ id: s.id, url: this.urls.at(s, s.maxStep), ratio: s.width / Math.max(1, s.height) }))
   );
   /** The screen is blanked to a color (the talk goes on without the slide). */
   protected readonly blank$ = signal<'black' | 'white' | null>(null);
   /** A slide number being typed (Enter goes there). */
   protected readonly typed$ = signal('');
   private readonly number = new SlideNumber((typed) => this.typed$.set(typed));
   private readonly touch = new SlideTouch();
   /** The browser window is not full screen while the presenter has their own window. */
   protected readonly presenterOn$ = this.presenterWindow.open$;
   protected readonly offerFullscreen$ = computed(() => this.presenterWindow.open$() && !this.fullscreen$());
   protected readonly barVisible$ = signal(false);
   /** Cursor shows on any mouse movement and hides after a stretch of stillness. */
   protected readonly cursorVisible$ = signal(true);
   private cursorTimer: ReturnType<typeof setTimeout> | null = null;
   protected readonly laserOn$ = signal(false);
   protected readonly resized$ = notifySignal();
   private readonly seconds = signal(0);
   private readonly clockRuns = signal(true);
   private readonly time = signal(timeNow());

   /** The slide on screen. */
   private readonly slide = computed<RenderedSlide | undefined>(() => this.slides$()[this.index$()]);
   /**
    * The pictures kept in the page (decoded), so stepping is a visibility flip with no load or
    * decode gap: what is on screen and what one step forward or back would show.
    */
   protected readonly near$ = computed(() => {
      const i = this.index$();
      const step = this.step$();
      return [i - 1, i, i + 1].flatMap((at) => {
         const s = this.slides$()[at];
         if (!s) return [];
         const wanted = at === i ? [step - 1, step, step + 1] : at < i ? [s.maxStep] : [0, this.nav.firstStep(at)];
         return this.urls.of(s).flatMap((url, k) => (wanted.includes(k) ? [{ key: `${s.id}:${k}`, url }] : []));
      });
   });
   /** `slide:picture` of the picture on screen (the current slide at its build step). */
   protected readonly shownKey$ = computed(() => {
      const s = this.slide();
      return s ? `${s.id}:${Math.min(this.step$(), s.maxStep)}` : '';
   });
   /** Nothing before what is on screen. */
   protected readonly atStart$ = computed(() => this.index$() === 0 && this.step$() <= this.nav.firstStep(0));
   protected readonly atEnd$ = computed(
      () => this.index$() === this.slides$().length - 1 && this.step$() >= this.current$().maxStep
   );

   /** The current slide's GIFs/videos and what its animation step hides (none while busy). */
   protected readonly liveMedia$ = computed(() => {
      const slide = this.slide();
      if (!slide?.media?.length || this.busy$()) {
         return null;
      }
      const hidden = slide.maxStep > 0 ? (slide.hiddenByStep[Math.min(this.step$(), slide.maxStep)] ?? null) : null;
      return { slide, hidden };
   });
   /** The current slide's scrollable frames and what its animation step hides (none while busy). */
   protected readonly liveScrolls$ = computed(() => {
      const slide = this.slide();
      if (!slide?.scrolls?.length || this.busy$()) {
         return null;
      }
      const hidden = slide.maxStep > 0 ? (slide.hiddenByStep[Math.min(this.step$(), slide.maxStep)] ?? null) : null;
      return { slide, hidden };
   });
   private readonly embedCache = new WeakMap<RenderedSlide, readonly SlideMedia[]>();
   /** A slide's live frames (kept mounted across slides). Cached so the array stays stable. */
   protected readonly embedsOf = (slide: RenderedSlide): readonly SlideMedia[] => {
      let v = this.embedCache.get(slide);
      if (!v) this.embedCache.set(slide, (v = (slide.media ?? []).filter((m) => m.kind === 'embed')));
      return v;
   };
   private readonly otherCache = new WeakMap<RenderedSlide, readonly SlideMedia[]>();
   /** A slide's GIFs and videos (live frames have their own persistent layer). */
   protected readonly otherMedia = (slide: RenderedSlide): readonly SlideMedia[] => {
      let v = this.otherCache.get(slide);
      if (!v) this.otherCache.set(slide, (v = (slide.media ?? []).filter((m) => m.kind !== 'embed')));
      return v;
   };
   protected readonly current$ = computed(() => this.slide() ?? { name: '', notes: '', maxStep: 0 });
   /** Steps of the current slide that wait for a click (a leading automatic group is not one). */
   protected readonly clicks$ = computed(() => {
      const i = this.index$();
      return Math.max(0, this.current$().maxStep - this.nav.firstStep(i));
   });
   protected readonly clickStep$ = computed(() => Math.max(0, this.step$() - this.nav.firstStep(this.index$())));
   protected readonly following$ = computed(() => {
      const id = this.follow();
      return id ? (this.realtime.participants$().find((p) => p.id === id)?.name ?? 'presenter') : null;
   });
   protected readonly clock$ = computed(() => {
      const s = this.seconds();
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
   });

   private idleTimer: ReturnType<typeof setTimeout> | null = null;
   private readonly fullscreen$ = signal(false);
   private closing = false;

   constructor() {
      afterNextRender(() => {
         const root = this.rootRef().nativeElement;
         this.index$.set(Math.min(Math.max(0, this.startIndex()), this.slides$().length - 1));
         root.focus();
         if (!this.autoplay()) this.goFullscreen();
         if (!this.follow()) {
            void this.nav.playAutomatic();
         }
         if (this.autoplay()) {
            setTimeout(() => {
               void this.nav.forward().then(() => setTimeout(() => this.exit(), 900));
            }, 600);
         }
      });

      // Tell the room where we are (so others can follow), unless we are following or previewing.
      effect(() => {
         const i = this.index$();
         const s = this.step$();
         if (this.follow() || this.autoplay()) {
            return;
         }
         const frame = untracked(() => this.slides$()[i]);
         if (frame) {
            this.realtime.sendPresenting(frame.id, s);
         }
      });

      // Following: mirror the presenter's slide and build step; leave when they stop.
      effect(() => {
         const id = this.follow();
         if (!id) {
            return;
         }
         const p = this.realtime.participants$().find((x) => x.id === id);
         untracked(() => {
            if (!p?.presenting) {
               this.exit();
               return;
            }
            const i = this.slides$().findIndex((s) => s.id === p.presenting?.frameId);
            if (i >= 0) {
               void this.nav.goTo(i, p.presenting.step);
            }
         });
      });

      // Draw what is around the current slide next, but not while something is moving.
      effect(() => {
         const show = this.show();
         const i = this.index$();
         const busy = this.busy$();
         untracked(() => {
            show.hold(busy);
            show.fillFrom(i);
         });
      });
      // Have the next morph ready by the time it is asked for.
      effect((onCleanup) => {
         const next = this.nav.upcoming();
         if (!next || this.busy$() || this.follow() || this.autoplay()) return;
         const timer = setTimeout(
            () => this.runner.prebuild(slideAtStep(next.from, next.step), slideAtStep(next.to, 0)),
            PREBUILD_AFTER_MS
         );
         onCleanup(() => clearTimeout(timer));
      });

      const tick = setInterval(() => {
         if (this.clockRuns()) this.seconds.update((s) => s + 1);
         this.time.set(timeNow());
      }, 1000);
      this.destroyRef.onDestroy(() => {
         clearInterval(tick);
         if (this.idleTimer) {
            clearTimeout(this.idleTimer);
         }
         if (this.cursorTimer) {
            clearTimeout(this.cursorTimer);
         }
         this.runner.cancel();
         if (!this.follow() && !this.autoplay()) {
            this.realtime.sendPresenting(null);
         }
         this.urls.dispose();
         if (document.fullscreenElement) {
            void document.exitFullscreen().catch(() => undefined);
         }
      });
   }

   // ---- navigation ----

   /** The slide was clicked: on to the next step, unless the click only ends a swipe. */
   protected onClick(event: MouseEvent): void {
      if (!this.touch.handled(event)) this.next();
   }

   protected next(): void {
      if (this.follow() || this.laserOn$() || this.unblank()) return;
      void this.nav.forward();
   }

   protected prev(): void {
      if (this.follow() || this.unblank()) return;
      void this.nav.backward();
   }

   /** Bring the slide back after a blank screen. False when it was not blank. */
   private unblank(): boolean {
      const was = this.blank$() !== null;
      this.blank$.set(null);
      return was;
   }

   protected blankTo(color: 'black' | 'white'): void {
      this.blank$.update((b) => (b === color ? null : color));
   }

   protected toggleGrid(): void {
      if (this.follow()) return;
      this.showGrid$.update((v) => !v);
   }

   /** Jump straight to a slide from the overview, at its first step. */
   protected jumpTo(i: number): void {
      this.showGrid$.set(false);
      if (this.follow() || i === this.index$()) return;
      this.blank$.set(null);
      void this.nav.jump(i);
   }

   protected toggleNotes(): void {
      this.showNotes$.update((v) => !v);
   }

   protected toggleLaser(): void {
      this.laserOn$.update((v) => !v);
   }

   protected onPointerDown(event: PointerEvent): void {
      if (!this.laserOn$()) this.touch.down(event);
   }

   protected onPointerUp(event: PointerEvent): void {
      const action = this.touch.up(event, this.rootRef().nativeElement.clientHeight);
      if (action === 'next') this.next();
      else if (action === 'prev') this.prev();
      else if (action === 'bar') {
         this.barVisible$.set(true);
         this.hideBarIn(TOUCH_BAR_MS);
      }
   }

   private hideBarIn(ms: number): void {
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
         this.idleTimer = null;
         this.barVisible$.set(false);
      }, ms);
   }

   // ---- the presenter's own window, full screen ----

   protected togglePresenterWindow(): void {
      if (this.presenterWindow.open$()) {
         this.presenterWindow.close();
         return;
      }
      const opened = this.presenterWindow.open(
         [
            inputBinding('current', () => this.urls.at(this.slide(), this.step$())),
            inputBinding('upNext', () => this.upNextUrl()),
            inputBinding('atEnd', this.atEnd$),
            inputBinding('notes', () => this.current$().notes),
            inputBinding('position', () => this.index$() + 1),
            inputBinding('count', () => this.slides$().length),
            inputBinding('clicks', this.clicks$),
            inputBinding('clickStep', this.clickStep$),
            inputBinding('elapsed', this.clock$),
            inputBinding('running', this.clockRuns),
            inputBinding('time', this.time),
            inputBinding('blank', this.blank$),
            inputBinding('canPrev', () => !this.atStart$()),
            outputBinding('prev', () => this.prev()),
            outputBinding('next', () => this.run('next')),
            outputBinding('toggleClock', () => this.clockRuns.update((v) => !v)),
            outputBinding('resetClock', () => this.seconds.set(0)),
            outputBinding<'black' | 'white'>('blankTo', (color) => this.blankTo(color)),
            outputBinding('exit', () => this.exit()),
         ],
         (event) => this.onKey(event)
      );
      if (!opened) {
         this.snackBar.open(
            'The browser blocked the presenter window. Allow pop-ups for this site to use it.',
            undefined,
            {
               duration: 5000,
            }
         );
      }
   }

   /** What the next press brings: this slide's next step, else the next slide as it opens. */
   private upNextUrl(): string {
      const i = this.index$();
      return this.step$() < this.nav.maxStep(i)
         ? this.urls.at(this.slide(), this.step$() + 1)
         : this.urls.at(this.slides$()[i + 1], this.nav.firstStep(i + 1));
   }

   protected goFullscreen(): void {
      void this.rootRef()
         .nativeElement.requestFullscreen?.()
         .then(() => this.fullscreen$.set(true))
         .catch(() => undefined);
   }

   private toggleFullscreen(): void {
      if (!document.fullscreenElement) {
         this.goFullscreen();
         return;
      }
      // Asked for here, so it does not end the show the way leaving with Esc does.
      this.fullscreen$.set(false);
      void document.exitFullscreen().catch(() => undefined);
   }

   protected exit(): void {
      if (this.closing) {
         return;
      }
      this.closing = true;
      this.closed.emit(this.slides$()[this.index$()]?.id ?? null);
   }

   /** Show the cursor and restart its stillness countdown (PowerPoint-style). */
   private wakeCursor(): void {
      this.cursorVisible$.set(true);
      if (this.cursorTimer) {
         clearTimeout(this.cursorTimer);
      }
      this.cursorTimer = setTimeout(() => {
         this.cursorTimer = null;
         // Keep the cursor while it rests on the visible bar or a drag is underway.
         if (!this.barVisible$() && !this.controls()?.dragging$()) {
            this.cursorVisible$.set(false);
         }
      }, 2600);
   }

   /** The cursor reveals on any movement; the control bar only while the pointer
    *  is over it (or dragging it), hiding shortly after the pointer leaves. */
   protected onPresentMove(event: PointerEvent): void {
      if (event.pointerType === 'touch') return;
      this.wakeCursor();
      const host = event.currentTarget as HTMLElement;
      const bar = host.querySelector('.bar');
      const r = bar?.getBoundingClientRect();
      const pad = 12;
      const overBar =
         !!this.controls()?.dragging$() ||
         (!!r &&
            event.clientX >= r.left - pad &&
            event.clientX <= r.right + pad &&
            event.clientY >= r.top - pad &&
            event.clientY <= r.bottom + pad);
      if (overBar) {
         if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
         }
         this.barVisible$.set(true);
      } else if (this.barVisible$() && !this.idleTimer) {
         this.hideBarIn(400);
      }
   }

   protected onFullscreenChange(): void {
      if (document.fullscreenElement || !this.fullscreen$()) return;
      this.fullscreen$.set(false);
      // Leaving fullscreen with Esc (the browser eats the key) ends the show. Opening the
      // presenter's window leaves it too, and then the show goes on.
      if (!this.presenterWindow.open$()) this.exit();
   }

   protected onKey(event: KeyboardEvent): void {
      if (event.ctrlKey || event.metaKey || event.altKey) {
         return;
      }
      // Keys never reveal the control bar (only the mouse does), so stepping through
      // slides keeps the picture clear. Everything stops here, so editor shortcuts can't
      // fire behind the show.
      event.stopPropagation();
      if (!this.follow() && this.number.key(event.key)) {
         event.preventDefault();
         return;
      }
      const command = presentCommand(event.key);
      if (!command) return;
      event.preventDefault();
      const typed = event.key === 'Enter' ? this.number.take() : null;
      if (typed) this.jumpTo(Math.min(typed, this.slides$().length) - 1);
      else this.run(command);
   }

   private run(command: PresentCommand): void {
      switch (command) {
         case 'next':
            // The laser takes clicks for itself, not keys.
            if (!this.follow() && !this.unblank()) void this.nav.forward();
            break;
         case 'prev':
            this.prev();
            break;
         case 'first':
            if (!this.follow()) void this.nav.jump(0);
            break;
         case 'last':
            if (!this.follow()) void this.nav.jump(this.slides$().length - 1, 'end');
            break;
         case 'notes':
            this.toggleNotes();
            break;
         case 'laser':
            this.toggleLaser();
            if (!this.laserOn$()) this.dropCursor();
            break;
         case 'grid':
            this.toggleGrid();
            break;
         case 'black':
         case 'white':
            this.blankTo(command);
            break;
         case 'presenter':
            this.togglePresenterWindow();
            break;
         case 'fullscreen':
            this.toggleFullscreen();
            break;
         case 'exit':
            if (this.showGrid$()) this.showGrid$.set(false);
            else if (!this.unblank()) this.exit();
      }
   }

   /** Turning the laser off from the keyboard drops the cursor with it. */
   private dropCursor(): void {
      if (this.barVisible$() || this.controls()?.dragging$()) return;
      if (this.cursorTimer) {
         clearTimeout(this.cursorTimer);
         this.cursorTimer = null;
      }
      this.cursorVisible$.set(false);
   }
}

function timeNow(): string {
   return new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
