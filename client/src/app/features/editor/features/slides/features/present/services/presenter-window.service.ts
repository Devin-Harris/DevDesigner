import {
   ApplicationRef,
   type Binding,
   type ComponentRef,
   createComponent,
   DestroyRef,
   EnvironmentInjector,
   inject,
   Injectable,
   signal,
} from '@angular/core';
import { PresenterViewComponent } from '../components/presenter-view/presenter-view.component';

/** The desktop app lets only this window open (desktop/src/main.ts). */
const NAME = 'dd-presenter';

/**
 * The presenter's own window. It is a same-origin pop-up holding a view of this page, so the
 * two never have to exchange messages: it shows the running show's signals directly.
 */
@Injectable()
export class PresenterWindowService {
   private readonly app = inject(ApplicationRef);
   private readonly environment = inject(EnvironmentInjector);

   /** Whether the window is open. */
   readonly open$ = signal(false);
   private popup: Window | null = null;
   private view: ComponentRef<PresenterViewComponent> | null = null;
   private watch: ReturnType<typeof setInterval> | null = null;
   private readonly close_ = (): void => this.close();

   constructor() {
      inject(DestroyRef).onDestroy(this.close_);
   }

   /** Open it (or bring it forward). False when the browser blocked the pop-up. */
   open(bindings: Binding[], onKey: (event: KeyboardEvent) => void): boolean {
      if (this.popup && !this.popup.closed) {
         this.popup.focus();
         return true;
      }
      const popup = window.open('about:blank', NAME, 'popup,width=1200,height=760');
      if (!popup) return false;
      const doc = popup.document;
      // Written out, so the page is in standards mode and stays the same document.
      doc.open();
      doc.write('<!doctype html><html lang="en"><head><title>Presenter view</title></head><body></body></html>');
      doc.close();
      const host = doc.body.appendChild(doc.createElement('dd-presenter-view'));
      this.view = createComponent(PresenterViewComponent, {
         environmentInjector: this.environment,
         hostElement: host,
         bindings,
      });
      this.app.attachView(this.view.hostView);
      copyStyles(document, doc);
      doc.addEventListener('keydown', (event) => {
         // A focused button is pressed by its own keys.
         const pressing = event.key === 'Enter' || event.key === ' ';
         if (!(pressing && (event.target as Element | null)?.closest('button'))) onKey(event);
      });
      popup.addEventListener('pagehide', this.close_);
      // Not every browser says so when a pop-up is closed.
      this.watch = setInterval(() => popup.closed && this.close(), 500);
      window.addEventListener('pagehide', this.close_);
      this.popup = popup;
      this.open$.set(true);
      popup.focus();
      return true;
   }

   close(): void {
      const popup = this.popup;
      if (!popup) return;
      this.popup = null;
      if (this.watch) clearInterval(this.watch);
      window.removeEventListener('pagehide', this.close_);
      this.view?.destroy();
      this.view = null;
      this.open$.set(false);
      popup.close();
   }
}

/** Give the pop-up this page's styles: tokens, fonts and the components' own. */
function copyStyles(from: Document, to: Document): void {
   for (const node of from.querySelectorAll<HTMLElement>('head style, head link[rel="stylesheet"]')) {
      const copy = to.importNode(node, true);
      // The pop-up has no address of its own to resolve a relative one against.
      if (node instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = node.href;
      to.head.appendChild(copy);
   }
   for (const { name, value } of from.documentElement.attributes) to.documentElement.setAttribute(name, value);
}
