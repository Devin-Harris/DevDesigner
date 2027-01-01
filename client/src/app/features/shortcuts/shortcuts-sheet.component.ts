import { ChangeDetectionStrategy, Component, HostListener, output } from '@angular/core';
import { IconComponent } from '../../shared/ui/components/icon/icon.component';

interface ShortcutGroup {
   name: string;
   items: [keys: string, label: string][];
}

const GROUPS: ShortcutGroup[] = [
   {
      name: 'Tools',
      items: [
         ['V', 'Select'],
         ['H', 'Hand / pan (or hold Space)'],
         ['R · O · D', 'Rectangle · ellipse · diamond · triangle (press again to cycle)'],
         ['A · L', 'Arrow · line'],
         ['P', 'Draw'],
         ['T', 'Text'],
         ['E', 'ERD table'],
         ['Q', 'Sequence diagram'],
         ['G', 'Grid table'],
         ['C', 'Code block'],
         ['F', 'Frame'],
         ['S', 'Presentation'],
         ['K', 'Laser pointer'],
      ],
   },
   {
      name: 'Edit',
      items: [
         ['Ctrl Z', 'Undo'],
         ['Ctrl Shift Z', 'Redo'],
         ['Ctrl C · Ctrl V', 'Copy · paste'],
         ['Ctrl X', 'Cut shapes, text and pictures'],
         ['Ctrl D', 'Duplicate selection'],
         ['Ctrl A', 'Select all (on the slide being edited)'],
         ['Arrows', 'Move selection (Shift: 10 at a time)'],
         ['Delete', 'Delete selection'],
         ['Ctrl G', 'Group'],
         ['Ctrl E', 'Export the selection (choose a format)'],
         ['Ctrl Shift G', 'Ungroup'],
         ['Ctrl ] · Ctrl [', 'Bring forward · send backward'],
         ['Ctrl Shift ] · [', 'Bring to front · send to back'],
         ['Shift Alt F', 'Format code'],
      ],
   },
   {
      name: 'View',
      items: [
         ['Ctrl K', 'Projects & commands'],
         ['Shift 1', 'Zoom to fit'],
         ['Shift 2', 'Zoom to selection'],
         ['Home', 'Go to home view'],
         ['Ctrl scroll', 'Zoom'],
         ['Esc', 'Clear selection · leave focus mode'],
         ['?', 'This sheet'],
      ],
   },
   {
      name: 'Presenting',
      items: [
         ['Shift F', 'Focus the selected presentation · leave focus'],
         ['Scroll · Space drag', 'Zoom · move around the focused slide'],
         ['↑ · ↓', 'Previous · next slide while editing'],
         ['Tab · Ctrl Enter', 'Next placeholder while typing'],
         ['F5', 'Present from the start'],
         ['Shift F5', 'Present from this slide'],
         ['→ · Space', 'Next step or slide'],
         ['←', 'Previous'],
         ['G', 'All slides'],
         ['N', 'Speaker notes'],
         ['K', 'Laser pointer'],
         ['P', 'Presenter window: notes, timer, next slide'],
         ['B · W', 'Black · white screen'],
         ['1–9 Enter', 'Go to that slide'],
         ['F', 'Full screen'],
         ['Esc', 'Stop presenting'],
      ],
   },
];

/** Keyboard shortcuts reference (? or main menu). */
@Component({
   selector: 'dd-shortcuts-sheet',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [IconComponent],
   templateUrl: './shortcuts-sheet.component.html',
   styleUrl: './shortcuts-sheet.component.scss',
})
export class ShortcutsSheetComponent {
   readonly closed = output<void>();
   protected readonly groups = GROUPS;

   @HostListener('document:keydown.escape', ['$event'])
   protected onEsc(event: Event): void {
      event.preventDefault();
      this.closed.emit();
   }
}
