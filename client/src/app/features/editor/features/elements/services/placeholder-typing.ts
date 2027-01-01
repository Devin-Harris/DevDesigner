import { afterNextRender, type Injector } from '@angular/core';
import { placeholderAfter, placeholdersInOrder } from '../../../helpers/layout-placeholders';
import type { TextEditingService } from './text-editing.service';

/** Typing through a slide's placeholders without reaching for the mouse. Split out of TextEditingService. */
export class PlaceholderTyping {
   constructor(
      private readonly host: TextEditingService,
      private readonly injector: Injector
   ) {}

   /** Select a text item and open it for typing. */
   openText(id: string): void {
      if (this.host.editingTextId$()) this.host.commitTextEdit();
      this.host.store.selectElement(id, false);
      // The editor of the text just left has to go first: each one is set up when it appears.
      const open = (): void => {
         if (this.host.store.canEdit() && this.host.store.elements().some((e) => e.id === id))
            this.host.editingTextId$.set(id);
      };
      afterNextRender({ write: open }, { injector: this.injector });
   }

   /** Type into a slide's first placeholder (a slide just added on a layout). */
   openFirstPlaceholder(slideId: string): void {
      const first = placeholdersInOrder(this.host.store.elements(), slideId).at(0);
      if (first) this.openText(first.id);
   }

   /**
    * Tab in a title or an empty placeholder, and Ctrl+Enter in any, go on to the slide's next
    * placeholder (Shift: the previous one). Elsewhere Tab indents. True when handled.
    */
   onPlaceholderKey(event: KeyboardEvent): boolean {
      const mod = event.ctrlKey || event.metaKey;
      const el = this.host.store.elements().find((e) => e.id === this.host.editingTextId$());
      const oneLine = el?.placeholder?.role === 'title' || el?.placeholder?.role === 'subtitle';
      const tab = event.key === 'Tab' && !mod && !event.altKey && (oneLine || !(el?.text ?? '').trim());
      if (!tab && !(event.key === 'Enter' && mod)) return false;
      const next = placeholderAfter(this.host.store.elements(), this.host.editingTextId$(), event.shiftKey ? -1 : 1);
      if (!next) return false;
      event.preventDefault();
      this.openText(next.id);
      return true;
   }
}
