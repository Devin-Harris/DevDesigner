import { InspectorPanelService } from '../../../../services/inspector-panel.service';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { MatTooltipModule } from '@angular/material/tooltip';
import type { TableModel } from '@devdesigner/shared';
import { ColumnEntryService } from '../../services/column-entry.service';
import { ErdEdits } from '../../services/erd-edits.service';
import { EditorActionsService } from '../../../../../../core/editor-bridge/editor-actions.service';
import { IconComponent } from '../../../../../../shared/ui/components/icon/icon.component';
import { ColorSwatchesComponent } from '../../../../../../shared/ui/components/color-swatches/color-swatches.component';
import { PopoverTriggerDirective } from '../../../../../../shared/ui/directives/popover-trigger.directive';

/**
 * Floating action bar shown above the selected table (mirrors the shape/connector
 * toolbars): add column, header color, note, duplicate, delete. Writes straight to
 * the store; the parent positions the host via left/top style bindings.
 */
@Component({
   selector: 'dd-table-toolbar',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [ColorSwatchesComponent, MatTooltipModule, IconComponent, PopoverTriggerDirective],
   templateUrl: './table-toolbar.component.html',
   styleUrl: './table-toolbar.component.scss',
})
export class TableToolbarComponent {
   protected readonly inspector = inject(InspectorPanelService);
   protected readonly edits = inject(ErdEdits);
   private readonly columnEntry = inject(ColumnEntryService);
   protected readonly actions = inject(EditorActionsService);
   readonly table$ = input.required<TableModel>({ alias: 'table' });

   /** Adds a column with its name open for typing. */
   protected addColumn(): void {
      this.columnEntry.addAndEdit(this.table$());
   }

   protected setColor(color: string): void {
      void this.edits.updateTable(this.table$().id, { color });
   }

   protected setNote(note: string): void {
      void this.edits.updateTable(this.table$().id, { note });
   }

   protected duplicate(): void {
      this.edits.duplicateTable(this.table$().id);
   }

   protected remove(): void {
      void this.edits.deleteTable(this.table$().id);
   }
}
