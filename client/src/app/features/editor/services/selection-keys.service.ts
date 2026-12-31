import { inject, Injectable } from '@angular/core';
import { ProjectStore } from '../state/project/project.store';

/** What Ctrl+A and Esc do to the selection. `deck` is the presentation open in focus mode, if any. */
@Injectable()
export class SelectionKeysService {
   private readonly store = inject(ProjectStore);

   /** Ctrl+A: everything on the slide being edited, else everything loose on the canvas. */
   selectAll(deck: string | null): void {
      const slides = new Set(this.store.slideFrames().map((f) => f.id));
      const selected = new Set([
         ...this.store.selectedElementIds(),
         ...this.store.selectedTableIds(),
         ...this.store.selectedDiagramIds(),
      ]);
      const shown = this.store.activeSlideId();
      const onSlide =
         !!shown &&
         (!!deck ||
            selected.has(shown) ||
            [...this.store.elements(), ...this.store.tables(), ...this.store.sequenceDiagrams()].some(
               (i) => i.slideId === shown && selected.has(i.id)
            ));
      const wanted = (i: { id: string; slideId?: string | null }): boolean =>
         !slides.has(i.id) && (onSlide ? i.slideId === shown : !i.slideId);
      const ids = (all: readonly { id: string; slideId?: string | null }[]): string[] =>
         all.filter(wanted).map((i) => i.id);
      this.store.setSelection(
         ids(this.store.tables()),
         [],
         ids(this.store.elements()),
         [],
         [],
         ids(this.store.sequenceDiagrams())
      );
   }

   /** Esc lets go of the selection first. A slide selected on its own in focus mode does not count. */
   escapeItems(deck: string | null): boolean {
      const slide = deck ? this.store.shownByPresentation().get(deck) : null;
      const any =
         this.store.selectedElementIds().some((id) => id !== slide) ||
         this.store.selectedTableIds().length > 0 ||
         this.store.selectedRelationshipIds().length > 0 ||
         this.store.selectedDiagramIds().length > 0;
      if (any) this.store.clearSelection();
      return any;
   }

   /**
    * Esc walks up from sequence parts: selected messages/participants → their whole
    * diagram(s); diagram(s) alone → nothing. Returns whether it handled the key.
    */
   escapeSequenceParts(): boolean {
      const msgs = this.store.selectedMessageIds();
      const lls = this.store.selectedLifelineIds();
      const diagrams = this.store.selectedDiagramIds();
      if (msgs.length || lls.length) {
         const parents = new Set(diagrams);
         for (const m of this.store.sequenceMessages()) if (msgs.includes(m.id)) parents.add(m.diagramId);
         for (const l of this.store.lifelines()) if (lls.includes(l.id)) parents.add(l.diagramId);
         this.store.setSelection(
            this.store.selectedTableIds(),
            this.store.selectedRelationshipIds(),
            this.store.selectedElementIds(),
            [],
            [],
            [...parents]
         );
         return true;
      }
      const onlyDiagrams =
         diagrams.length > 0 &&
         !this.store.selectedTableIds().length &&
         !this.store.selectedRelationshipIds().length &&
         !this.store.selectedElementIds().length;
      if (onlyDiagrams) {
         this.store.clearSelection();
         return true;
      }
      return false;
   }
}
