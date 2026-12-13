import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal, effect, untracked } from '@angular/core';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { isEmbedUrl, isLocalEmbedUrl, isOwnOriginEmbed, normalizeEmbedUrl } from '@devdesigner/shared';
import { runtimeConfig } from '../../../../../core/config/runtime-config';

const LOAD_TIMEOUT_MS = 20000;

/**
 * A URL this frame may show: http(s), and not the app or its API (security round 2,
 * CL-4): with scripts and same-origin allowed, a framed copy of the app would run
 * with the viewer's session.
 */
function frameable(url: string | null | undefined): url is string {
   return isEmbedUrl(url) && !isOwnOriginEmbed(url, [globalThis.location?.origin, runtimeConfig.apiBaseUrl]);
}

function embedHost(url: string | null | undefined): string {
   try {
      const u = new URL(url ?? '');
      return u.host + (u.pathname === '/' ? '' : u.pathname);
   } catch {
      return url ?? '';
   }
}

/**
 * A live frame's page: a sandboxed iframe of a http(s) URL. Click-through unless
 * `interacting`, so the box stays grabbable on the canvas. With no URL yet and
 * `editable`, it shows a small address form instead. When nothing is loaded the
 * SVG placeholder card drawn underneath shows through.
 */
@Component({
   selector: 'dd-embed-frame',
   changeDetection: ChangeDetectionStrategy.OnPush,
   host: { class: 'embed-frame', '[class.interacting]': 'interacting$()' },
   template: `
      @if (gated$()) {
         <!-- Someone else's page: nothing is requested until this viewer asks (security round 2, CL-3). -->
         <div class="state gate">
            <div class="badge" aria-hidden="true">
               <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5S9.4 5.9 12 3.5z" /></svg>
            </div>
            <p class="title">Live page</p>
            <p class="sub url">{{ host$() }}</p>
            @if (local$()) {
               <p class="sub warn">This points at a private address. Loading it lets the page reach services on your own network.</p>
            }
            <button type="button" class="retry" (pointerdown)="$event.stopPropagation()" (click)="approve()">Load page</button>
         </div>
      } @else if (src$(); as s) {
         <!-- allow-same-origin keeps the page on its real origin: without it the origin is
              'null' and module scripts (Vite dev servers, most SPAs) fail CORS. -->
         @if (failed$()) {
            <div class="state error" role="alert">
               <div class="badge bad" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5.5M12 16.2v.3" /></svg>
               </div>
               <p class="title">Couldn't load this page</p>
               <p class="sub url">{{ host$() }}</p>
               <p class="sub">Check that it's running and reachable from this browser.</p>
               <button type="button" class="retry" (pointerdown)="$event.stopPropagation()" (click)="retry()">Try again</button>
            </div>
         } @else {
            <!-- Stays mounted and fades away once the page is in, revealing it underneath. -->
            <div class="state loading" aria-live="polite" [class.done]="loaded$()">
               <div class="spinner" aria-hidden="true"></div>
               <p class="sub">Loading</p>
               <p class="sub url">{{ host$() }}</p>
            </div>
         }
         @for (k of [nonce$() + retries$()]; track k) {
            <iframe
               title="Live frame"
               referrerpolicy="no-referrer"
               allow="clipboard-write; fullscreen; autoplay"
               sandbox="allow-scripts allow-forms allow-popups allow-same-origin"
               [class.ready]="loaded$() && !failed$()"
               [src]="s"
               (load)="onLoad($event)"
            ></iframe>
         }
         <!-- The frame's own border, drawn over the page so its corners never look cut off. -->
         <div class="edge" aria-hidden="true"></div>
         @if (askFirst$()) {
            <!-- Whose page this is, always visible to viewers (it may look like part of the app). -->
            <div class="host-label" aria-hidden="true">{{ host$() }}</div>
         }
      } @else if (editable$() && !url$()) {
         <!-- Only the field and button take the pointer: the rest drags the frame. -->
         <form class="ask" (submit)="submit($event, field.value)">
            <div class="panel">
               <div class="badge" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5S9.4 5.9 12 3.5z" /></svg>
               </div>
               <label class="title" [attr.for]="fieldId">Embed a live page</label>
               <p class="sub">A running site or your local dev server</p>
               <div class="field" [class.bad]="invalid$()">
                  <input
                     #field
                     type="text"
                     autocomplete="off"
                     spellcheck="false"
                     placeholder="localhost:4200"
                     [id]="fieldId"
                     (pointerdown)="$event.stopPropagation()"
                     (keydown)="$event.stopPropagation()"
                     (input)="invalid$.set(false)"
                  />
                  <button type="submit" (pointerdown)="$event.stopPropagation()">Embed</button>
               </div>
               @if (invalid$()) {
                  <p class="hint err">Use an http:// or https:// address of another site.</p>
               }
            </div>
         </form>
      }
   `,
   styles: `
      :host {
         display: block;
         width: 100%;
         height: 100%;
         pointer-events: none;
         overflow: hidden;
         border-radius: inherit;
         /* iframes ignore a parent's rounded overflow; clip-path rounds them reliably. */
         clip-path: inset(0 round var(--embed-radius, 0px));
      }
      :host {
         position: relative;
      }
      .state {
         position: absolute;
         inset: 0;
         z-index: 1;
         display: flex;
         flex-direction: column;
         align-items: center;
         justify-content: center;
         gap: 2px;
         padding: 16px;
         text-align: center;
         /* Quiet, like the frame's placeholder card: muted text on a soft surface. */
         background: color-mix(in srgb, var(--dd-surface, #1e2230) 94%, transparent);
         color: var(--dd-text-muted, #8b90a0);
         font: 12px/1.4 var(--dd-font, system-ui, sans-serif);
      }
      .state.loading {
         z-index: 2;
         transition:
            opacity 360ms ease 120ms,
            visibility 0s linear 480ms;
      }
      .state.loading.done {
         opacity: 0;
         visibility: hidden;
      }
      .edge {
         position: absolute;
         inset: 0;
         z-index: 3;
         pointer-events: none;
         border-radius: var(--embed-radius, 0px);
         box-shadow: inset 0 0 0 var(--embed-stroke-w, 0px) var(--embed-stroke, transparent);
      }
      .state .url {
         max-width: 100%;
         overflow: hidden;
         text-overflow: ellipsis;
         white-space: nowrap;
         font-family: var(--dd-mono, ui-monospace, monospace);
         font-size: 12px;
      }
      .spinner {
         width: 22px;
         height: 22px;
         margin-bottom: 8px;
         border-radius: 50%;
         border: 2px solid color-mix(in srgb, var(--dd-text-muted, #8b90a0) 25%, transparent);
         border-top-color: var(--dd-text-muted, #8b90a0);
         animation: spin 0.9s linear infinite;
      }
      @keyframes spin {
         to { transform: rotate(360deg); }
      }
      .state.gate {
         z-index: 2;
      }
      .state .warn {
         max-width: 320px;
         margin: 6px 0 0;
         color: var(--dd-amber, #b45309);
      }
      .host-label {
         position: absolute;
         top: 6px;
         left: 6px;
         z-index: 4;
         max-width: calc(100% - 12px);
         padding: 2px 7px;
         overflow: hidden;
         text-overflow: ellipsis;
         white-space: nowrap;
         border-radius: 6px;
         background: color-mix(in srgb, #000 62%, transparent);
         color: #fff;
         font: 11px/1.5 var(--dd-mono, ui-monospace, monospace);
         pointer-events: none;
      }
      .badge.bad {
         background: color-mix(in srgb, var(--dd-danger, #dc2626) 14%, transparent);
         color: var(--dd-danger, #dc2626);
      }
      .retry {
         pointer-events: auto;
         margin-top: 12px;
         padding: 7px 14px;
      }
      iframe {
         position: relative;
      }
      iframe {
         display: block;
         width: 100%;
         height: 100%;
         border: 0;
         border-radius: var(--embed-radius, 0px);
         background: #fff;
         pointer-events: none;
      }
      :host(.interacting) iframe {
         pointer-events: auto;
      }
      .ask {
         box-sizing: border-box;
         height: 100%;
         display: grid;
         place-items: center;
         padding: 16px;
         background: var(--dd-surface, #fff);
         font: 13px/1.4 var(--dd-font, system-ui, sans-serif);
         color: var(--dd-text, #111);
         cursor: move;
      }
      .panel {
         width: min(100%, 380px);
         display: flex;
         flex-direction: column;
         align-items: center;
         text-align: center;
      }
      .badge {
         display: grid;
         place-items: center;
         width: 40px;
         height: 40px;
         margin-bottom: 10px;
         border-radius: 12px;
         background: color-mix(in srgb, var(--dd-primary) 14%, transparent);
         color: var(--dd-primary);
      }
      .badge svg {
         width: 22px;
         height: 22px;
         fill: none;
         stroke: currentColor;
         stroke-width: 1.6;
      }
      .title {
         font-size: 15px;
         font-weight: 650;
      }
      .sub {
         margin: 2px 0 14px;
         color: var(--dd-text-muted, #666);
      }
      .field {
         pointer-events: auto;
         cursor: auto;
         display: flex;
         width: 100%;
         padding: 3px;
         border: 1px solid var(--dd-border-strong, #bbb);
         border-radius: 10px;
         background: var(--dd-chip-bg);
         transition: border-color 120ms, box-shadow 120ms;
      }
      .field:focus-within {
         border-color: var(--dd-primary);
         box-shadow: 0 0 0 3px color-mix(in srgb, var(--dd-primary) 22%, transparent);
      }
      .field.bad {
         border-color: var(--dd-danger, #dc2626);
         box-shadow: 0 0 0 3px color-mix(in srgb, var(--dd-danger, #dc2626) 18%, transparent);
      }
      input {
         flex: 1;
         min-width: 0;
         padding: 7px 9px;
         border: 0;
         background: transparent;
         color: inherit;
         font: inherit;
         font-family: var(--dd-mono, ui-monospace, monospace);
         font-size: 12.5px;
         outline: none;
      }
      button {
         flex: none;
         padding: 0 14px;
         border: 0;
         border-radius: 7px;
         background: var(--dd-primary);
         color: var(--dd-on-accent, #fff);
         font: inherit;
         font-weight: 600;
         cursor: pointer;
         transition: filter 120ms;
      }
      button:hover {
         filter: brightness(1.08);
      }
      .hint {
         margin: 8px 0 0;
         color: var(--dd-text-muted, #666);
         font-size: 11.5px;
      }
      .hint.err {
         color: var(--dd-danger, #dc2626);
      }
   `,
})
export class EmbedFrameComponent {
   private readonly sanitizer = inject(DomSanitizer);
   private static seq = 0;

   readonly url$ = input<string | null | undefined>(null, { alias: 'url' });
   /** Load the page (false = leave the placeholder underneath showing). */
   readonly live = input(true);
   /**
    * Not the owner's own frame: show the host and wait for a click before requesting
    * anything from the address (security round 2, CL-3).
    */
   readonly askFirst$ = input(false, { alias: 'askFirst' });
   readonly interacting$ = input(false, { alias: 'interacting' });
   readonly editable$ = input(false, { alias: 'editable' });
   /** Change to reload the page. */
   readonly nonce$ = input(0, { alias: 'nonce' });
   readonly urlCommit = output<string>();

   protected readonly fieldId = `embed-url-${(EmbedFrameComponent.seq += 1)}`;
   protected readonly invalid$ = signal(false);
   /** The page finished loading (fades in over the spinner). */
   protected readonly loaded$ = signal(false);
   /** The address could not be reached (or took too long). */
   protected readonly failed$ = signal(false);
   protected readonly retries$ = signal(0);
   protected readonly host$ = computed(() => embedHost(this.url$()));
   protected readonly local$ = computed(() => isLocalEmbedUrl(this.url$()?.trim() ?? ''));
   /** The address this viewer chose to load (a new address asks again). */
   private readonly approvedUrl$ = signal<string | null>(null);
   protected readonly gated$ = computed(() => {
      const url = this.url$()?.trim();
      return this.askFirst$() && this.live() && frameable(url) && this.approvedUrl$() !== url;
   });

   protected approve(): void {
      this.approvedUrl$.set(this.url$()?.trim() ?? null);
   }

   constructor() {
      // A new address or a reload starts hidden again until the page loads.
      effect((onCleanup) => {
         const url = this.url$()?.trim();
         this.nonce$();
         this.retries$();
         const live = this.live();
         const gated = this.gated$();
         this.loaded$.set(false);
         this.failed$.set(false);
         // Nothing is requested from the address before the frame itself loads it.
         if (!live || gated || !frameable(url)) return;
         // A cross-origin iframe never reports errors, so probe the address: a
         // no-cors fetch rejects when the server is down or the name won't resolve.
         let done = false;
         const fail = (): void => {
            if (!done) this.failed$.set(true);
         };
         const ctrl = new AbortController();
         fetch(url, { mode: 'no-cors', cache: 'no-store', signal: ctrl.signal }).catch(() => {
            if (!ctrl.signal.aborted) fail();
         });
         const timer = setTimeout(() => {
            if (!untracked(this.loaded$)) fail();
         }, LOAD_TIMEOUT_MS);
         onCleanup(() => {
            done = true;
            ctrl.abort();
            clearTimeout(timer);
         });
      });
   }

   /**
    * The iframe's first load event is often its initial about:blank document, which
    * would hide the spinner before the page arrives. A page we can't read (another
    * origin) or any real URL counts as loaded.
    */
   protected onLoad(event: Event): void {
      const frame = event.target as HTMLIFrameElement;
      try {
         const href = frame.contentWindow?.location.href;
         if (!href || href === 'about:blank') return;
      } catch {
         // Cross-origin: the real page is there.
      }
      this.loaded$.set(true);
   }

   protected retry(): void {
      this.retries$.update((n) => n + 1);
   }

   protected readonly src$ = computed<SafeResourceUrl | null>(() => {
      const url = this.url$()?.trim();
      if (!this.live() || this.gated$() || !frameable(url)) return null;
      return this.sanitizer.bypassSecurityTrustResourceUrl(url);
   });

   protected submit(event: Event, value: string): void {
      event.preventDefault();
      const url = normalizeEmbedUrl(value);
      const ok = !!url && frameable(url);
      this.invalid$.set(!ok);
      if (ok) this.urlCommit.emit(url);
   }
}
