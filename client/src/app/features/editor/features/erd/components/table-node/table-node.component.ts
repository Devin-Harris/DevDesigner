import {
   ChangeDetectionStrategy,
   Component,
   DestroyRef,
   computed,
   effect,
   inject,
   input,
   output,
   signal,
   untracked,
} from '@angular/core';
import {
   DATA_TYPE_NAMES,
   isNumericType,
   type ColumnModel,
   type IndexModel,
   type TableModel,
   type UpdateColumnDto,
   isLightFill,
   isSwatchColor,
   themeColorCss,
} from '@devdesigner/shared';
import { AutofocusDirective } from '../../../../../../shared/ui/directives/autofocus.directive';
import { IconComponent } from '../../../../../../shared/ui/components/icon/icon.component';
import { ColorSwatchesComponent } from '../../../../../../shared/ui/components/color-swatches/color-swatches.component';
import { PopoverTriggerDirective } from '../../../../../../shared/ui/directives/popover-trigger.directive';
import { ColumnEntryService } from '../../services/column-entry.service';
import { ErdEdits, type TableGeometry } from '../../services/erd-edits.service';
import { HEADER_H, MAX_TABLE_SCALE, MIN_TABLE_SCALE, ROW_H } from '../../../../shared/constants/canvas.constants';
import { nodeHeight, tableBaseWidth, tableScale } from '../../../../helpers/node-metrics.helper';
import { AtPipe, HasPipe, CallPipe } from '../../../../../../shared/ui/pipes/collection.pipes';

export interface HandleEvent {
   event: PointerEvent;
   columnId: string;
   /** Which edge handle was used; new and re-pointed lines attach there. */
   side: 'left' | 'right';
}

/**
 * A single table node on the canvas. Fully self-editing: table name, column
 * name, data type, length and constraints are all edited inline via the store.
 * Emits low-level pointer intents (node drag start, connect-handle down/up) so
 * the parent canvas can coordinate dragging and relationship linking.
 */
/** Common type spellings typed on the card, mapped to the supported types. */
const TYPE_ALIASES: Record<string, { name: string; length?: number }> = {
   integer: { name: 'INT' },
   int4: { name: 'INT' },
   smallint: { name: 'INT' },
   int8: { name: 'BIGINT' },
   numeric: { name: 'DECIMAL' },
   money: { name: 'DECIMAL' },
   double: { name: 'FLOAT' },
   real: { name: 'FLOAT' },
   bool: { name: 'BOOLEAN' },
   string: { name: 'VARCHAR' },
   char: { name: 'VARCHAR' },
   uuid: { name: 'VARCHAR', length: 36 },
   timestamptz: { name: 'TIMESTAMP' },
   jsonb: { name: 'JSON' },
};

function resolveTypeName(word: string): string | undefined {
   const w = word.toLowerCase();
   return DATA_TYPE_NAMES.find((t) => t.toLowerCase() === w) ?? TYPE_ALIASES[w]?.name;
}

/** On-screen scale below which a card's chips are unreadable specks (under 5px tall). */
const FAR_ZOOM = 0.45;
/** Below this nobody can aim at a single control: pressing anywhere takes hold of the card itself. */
const TINY_ZOOM = 0.3;
/** How long the pointer has to rest on a zoomed-out card before its controls appear. */
const FAR_HOVER_MS = 90;

@Component({
   selector: 'dd-table-node',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [
      AtPipe,
      CallPipe,
      HasPipe,
      ColorSwatchesComponent,
      AutofocusDirective,
      IconComponent,
      PopoverTriggerDirective,
   ],
   templateUrl: './table-node.component.html',
   styleUrl: './table-node.component.scss',
   host: {
      '[style.left.px]': 'table$().x',
      '[style.top.px]': 'table$().y',
      '[style.width.px]': 'nodeWidth$()',
      '[style.transform]': 'transform$()',
      '[style.--inv-scale]': 'inverseScale$()',
      '[class.selected]': 'selected$()',
      '(pointerdown)': 'nodePointerDown.emit($event)',
      '(dblclick)': 'onDblClick($event)',
      '(pointerenter)': 'onPointerOver(true)',
      '(pointerleave)': 'onPointerOver(false)',
   },
})
export class TableNodeComponent {
   constructor() {
      inject(DestroyRef).onDestroy(() => clearTimeout(this.hoverTimer));
   }

   private readonly edits = inject(ErdEdits);
   private readonly columnEntry = inject(ColumnEntryService);

   /** True for custom pale header colors, which take dark text instead of white. Stock swatches use the theme text. */
   protected readonly isLight = (c: string | undefined | null): boolean => !isSwatchColor(c) && isLightFill(c);
   protected readonly isSwatch = isSwatchColor;
   /** CSS for a stored color (resolves the theme sentinels). */
   protected readonly css = themeColorCss;

   readonly table$ = input.required<TableModel>({ alias: 'table' });
   readonly selected$ = input<boolean>(false, { alias: 'selected' });
   readonly editable$ = input<boolean>(false, { alias: 'editable' });
   /** Column ids that are relationship endpoints; a non-PK one renders an FK glyph. */
   readonly fkColumnIds$ = input<ReadonlySet<string>>(new Set<string>(), { alias: 'fkColumnIds' });

   /** Snap a world coordinate to the grid (identity/null when grid-snap is off). */
   readonly snap = input<((n: number) => number) | null>(null);

   readonly nodePointerDown = output<PointerEvent>();
   readonly handleDown = output<HandleEvent>();
   readonly handleUp = output<HandleEvent>();

   /** Natural width: grows to fit the widest name; the scale is applied as a transform. */
   protected readonly nodeWidth$ = computed(() => tableBaseWidth(this.table$()));
   private readonly scale = computed(() => tableScale(this.table$()));
   protected readonly transform$ = computed(() => (this.scale() === 1 ? null : `scale(${this.scale()})`));
   /** Counter-scale so the corner handles keep a constant on-screen size. */
   protected readonly inverseScale$ = computed(() => 1 / this.scale());
   protected readonly headerH = HEADER_H;
   protected readonly rowH = ROW_H;
   protected readonly dataTypeNames = DATA_TYPE_NAMES;
   protected readonly isNumeric = isNumericType;

   // --- how much of the card is drawn ---

   /** The pointer rests on the card. */
   private readonly hovered$ = signal(false);
   /** One of the card's menus is open (the pointer is on the menu's backdrop meanwhile). */
   protected readonly menuOpen$ = signal(false);
   private hoverTimer: ReturnType<typeof setTimeout> | undefined;

   private readonly tiny$ = computed(() => this.edits.viewport().zoom * this.scale() < TINY_ZOOM);

   /** The card being worked on: only its rows carry buttons, menus and connection points. */
   protected readonly hot$ = computed(
      () =>
         this.editable$() &&
         (this.menuOpen$() ||
            this.editingColumnId$() !== null ||
            (!this.tiny$() && (this.hovered$() || (this.selected$() && this.edits.selectedTableIds().length === 1))))
   );

   /** Too small on screen to read the chips: just the names, types and keys. */
   protected readonly far$ = computed(() => this.edits.viewport().zoom * this.scale() < FAR_ZOOM && !this.hot$());

   protected onPointerOver(over: boolean): void {
      clearTimeout(this.hoverTimer);
      // Zoomed out, cards slide under a resting pointer while panning: wait for it to settle.
      if (over && this.far$()) this.hoverTimer = setTimeout(() => this.hovered$.set(true), FAR_HOVER_MS);
      else this.hovered$.set(over);
   }

   protected readonly farNames$ = computed(() =>
      this.table$()
         .columns.map((c) => c.name)
         .join('\n')
   );
   protected readonly farTypes$ = computed(() =>
      this.table$()
         .columns.map((c) => c.dataType.name)
         .join('\n')
   );
   protected readonly farKeys$ = computed(() => {
      const fks = this.fkColumnIds$();
      const uniques = this.uniqueTitles$();
      return this.table$().columns.flatMap((c, i) => {
         const kind = c.isPrimaryKey ? 'pk' : fks.has(c.id) ? 'fk' : uniques.has(c.id) ? 'uq' : null;
         return kind ? [{ kind, top: i * ROW_H }] : [];
      });
   });

   protected onFarDblClick(event: MouseEvent): void {
      const column = this.table$().columns[Math.floor(event.offsetY / ROW_H)];
      if (column) this.startEditColumn(event, column);
   }

   // --- unique keys ---

   /** The table's unique indexes (single- or multi-column). */
   protected readonly uniqueIndexes$ = computed(() => (this.table$().indexes ?? []).filter((ix) => ix.isUnique));

   /** Column id -> the unique indexes it belongs to. */
   protected readonly uniqueSets$ = computed(() => {
      const map = new Map<string, IndexModel[]>();
      for (const ix of this.uniqueIndexes$()) {
         for (const id of ix.columnIds) {
            map.set(id, [...(map.get(id) ?? []), ix]);
         }
      }
      return map;
   });

   /** Column whose unique key is hovered: its sets' members light up. */
   protected readonly hoverUnique = signal<string | null>(null);

   private readonly hoveredSets = computed(() => {
      const id = this.hoverUnique();
      return id ? (this.uniqueSets$().get(id) ?? []) : [];
   });

   protected readonly uniqueHighlight$ = computed(() => new Set(this.hoveredSets().flatMap((ix) => ix.columnIds)));

   /**
    * One bracket per hovered multi-column set, each in its own lane in the left
    * gutter so a column in several sets shows every grouping without overlap.
    */
   protected readonly uniqueBrackets$ = computed(() => {
      const order = new Map(this.table$().columns.map((c, i) => [c.id, i] as const));
      return this.hoveredSets()
         .filter((ix) => ix.columnIds.length > 1)
         .map((ix, lane) => {
            const rows = ix.columnIds
               .map((id) => order.get(id))
               .filter((i): i is number => i !== undefined)
               .sort((p, q) => p - q);
            const first = rows[0] ?? 0;
            const top = HEADER_H + first * ROW_H + ROW_H / 2;
            return {
               id: ix.id,
               name: `${ix.name}: ${this.indexColumnNames(ix)}`,
               top,
               height: ((rows[rows.length - 1] ?? first) - first) * ROW_H,
               left: 2 + lane * 5,
               dots: rows.map((i) => (i - first) * ROW_H),
            };
         });
   });

   /** Tooltip for the red unique key, or null when the column isn't unique. */
   /** "a, b" for each index of this table, by index id. */
   protected readonly indexColumnNames$ = computed(() => {
      const names = new Map(this.table$().columns.map((c) => [c.id, c.name] as const));
      return new Map(
         (this.table$().indexes ?? []).map(
            (ix) => [ix.id, ix.columnIds.map((id) => names.get(id) ?? '?').join(', ')] as const
         )
      );
   });
   /** Tooltip of each column's unique-key glyph, by column id (absent when it has none). */
   protected readonly uniqueTitles$ = computed(() => {
      const out = new Map<string, string>();
      for (const column of this.table$().columns) {
         const title = this.uniqueTitle(column);
         if (title) out.set(column.id, title);
      }
      return out;
   });

   protected uniqueTitle(column: ColumnModel): string | null {
      const sets = this.uniqueSets$().get(column.id) ?? [];
      const lines = sets.map((ix) => `Unique ${ix.name}: ${this.indexColumnNames(ix)}`);
      if (column.isUnique && !column.isPrimaryKey) {
         lines.unshift('Unique');
      }
      return lines.length ? lines.join('\n') : null;
   }

   protected indexColumnNames(ix: IndexModel): string {
      const byId = new Map(this.table$().columns.map((c) => [c.id, c.name] as const));
      return ix.columnIds.map((id) => byId.get(id) ?? '?').join(', ');
   }

   protected toggleIndexMember(ix: IndexModel, column: ColumnModel): void {
      if (!this.editable$()) {
         return;
      }
      const tableId = this.table$().id;
      const columnIds = ix.columnIds.includes(column.id)
         ? ix.columnIds.filter((id) => id !== column.id)
         : [...ix.columnIds, column.id];
      if (columnIds.length === 0) {
         void this.edits.deleteIndex(tableId, ix.id);
      } else {
         void this.edits.updateIndex(tableId, ix.id, { columnIds });
      }
   }

   /** Start a new unique set with this column; add the others from their UQ menus. */
   protected newUniqueIndex(column: ColumnModel): void {
      if (!this.editable$()) {
         return;
      }
      const table = this.table$();
      const taken = new Set((table.indexes ?? []).map((ix) => ix.name));
      let name = `uq_${table.name}_${column.name}`;
      for (let i = 2; taken.has(name); i += 1) {
         name = `uq_${table.name}_${column.name}_${i}`;
      }
      void this.edits.addIndex(table.id, { name, columnIds: [column.id], isUnique: true });
   }
   /** Saturated header colors, then pale tints (the shared palette the MCP server also uses). */

   protected setColor(color: string): void {
      if (!this.editable$()) {
         return;
      }
      void this.edits.updateTable(this.table$().id, { color });
   }

   protected readonly editingName$ = signal(false);
   protected readonly editingColumnId$ = signal<string | null>(null);

   // --- scale (drag a corner of the selection box; the opposite corner stays put) ---

   protected readonly corners = ['nw', 'ne', 'sw', 'se'] as const;

   protected onScaleDown(event: PointerEvent, corner: 'nw' | 'ne' | 'sw' | 'se'): void {
      event.stopPropagation();
      event.preventDefault();
      if (!this.editable$() || event.button !== 0) {
         return;
      }
      const table = this.table$();
      const startScale = tableScale(table);
      const baseW = tableBaseWidth(table);
      const baseH = nodeHeight(table.columns.length);
      const west = corner === 'nw' || corner === 'sw';
      const north = corner === 'nw' || corner === 'ne';
      // World position of the fixed (opposite) corner and the grabbed corner.
      const fx = west ? table.x + baseW * startScale : table.x;
      const fy = north ? table.y + baseH * startScale : table.y;
      const gx = west ? table.x : table.x + baseW * startScale;
      const gy = north ? table.y : table.y + baseH * startScale;
      const vx = gx - fx;
      const vy = gy - fy;
      const len2 = vx * vx + vy * vy;
      const startClientX = event.clientX;
      const startClientY = event.clientY;
      const zoom = this.edits.viewport().zoom;
      // Every selected table takes the same scale (so their text sizes match),
      // each keeping its own opposite corner fixed.
      const targets = this.scaleTargets().map((t) => {
         const s = tableScale(t);
         const w = tableBaseWidth(t);
         const h = nodeHeight(t.columns.length);
         return {
            id: t.id,
            w,
            h,
            before: { scale: s, x: t.x, y: t.y },
            fx: west ? t.x + w * s : t.x,
            fy: north ? t.y + h * s : t.y,
         };
      });
      let latest = startScale;
      const apply = (scale: number): void => {
         for (const t of targets) {
            const x = west ? t.fx - t.w * scale : t.fx;
            const y = north ? t.fy - t.h * scale : t.fy;
            this.edits.setTableScaleLocal(t.id, scale);
            this.edits.moveTable(t.id, Math.round(x), Math.round(y));
         }
      };
      const move = (e: PointerEvent): void => {
         const px = gx + (e.clientX - startClientX) / zoom - fx;
         const py = gy + (e.clientY - startClientY) / zoom - fy;
         // Project onto the box diagonal so proportions are always preserved.
         const raw = startScale * ((px * vx + py * vy) / len2);
         latest = Math.round(Math.min(MAX_TABLE_SCALE, Math.max(MIN_TABLE_SCALE, raw)) * 100) / 100;
         apply(latest);
      };
      const up = (): void => {
         window.removeEventListener('pointermove', move);
         window.removeEventListener('pointerup', up);
         window.removeEventListener('pointercancel', up);
         if (targets.some((t) => t.before.scale !== latest)) {
            this.commitScale(targets);
         }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
   }

   /** This table plus, when it is part of a multi-selection, the other selected tables. */
   private scaleTargets(): TableModel[] {
      const table = this.table$();
      const ids = this.edits.selectedTableIds();
      if (!ids.includes(table.id) || ids.length < 2) {
         return [table];
      }
      const others = this.edits.tables().filter((t) => t.id !== table.id && ids.includes(t.id));
      return [table, ...others];
   }

   /** Persist the scale gesture's result and record it as one undo step. */
   private commitScale(targets: { id: string; before: TableGeometry }[]): void {
      const changes = targets.flatMap((t) => {
         const now = this.edits.tables().find((x) => x.id === t.id);
         if (!now) return [];
         const after = { scale: tableScale(now), x: now.x, y: now.y };
         this.edits.updateTableSilently(t.id, { scale: after.scale });
         return [{ id: t.id, before: t.before, after }];
      });
      this.edits.recordTableScale(changes);
   }

   /** Double-click a corner handle to return to natural size (all selected tables). */
   protected resetScale(event: Event): void {
      event.stopPropagation();
      const targets = this.scaleTargets().filter((t) => tableScale(t) !== 1);
      if (!this.editable$() || !targets.length) {
         return;
      }
      const before = targets.map((t) => ({
         id: t.id,
         before: { scale: tableScale(t), x: t.x, y: t.y },
      }));
      for (const t of targets) {
         this.edits.setTableScaleLocal(t.id, 1);
      }
      this.commitScale(before);
   }

   // --- connect handles (delegated to the parent canvas) ---

   protected onHandleDown(event: PointerEvent, columnId: string, side: 'left' | 'right'): void {
      event.stopPropagation();
      this.handleDown.emit({ event, columnId, side });
   }

   protected onHandleUp(event: PointerEvent, columnId: string, side: 'left' | 'right'): void {
      this.handleUp.emit({ event, columnId, side });
   }

   // --- inline table name ---

   /**
    * Double-clicking a grouped table that isn't yet "entered" steps into its group
    * (selecting just this table) instead of starting an edit. True when it did.
    */
   private enterGroupInstead(event: Event): boolean {
      event.stopPropagation();
      const gid = this.edits.groupIdOf(this.table$().id);
      if (!gid || gid === this.edits.enteredGroupId()) {
         return false;
      }
      this.edits.enterGroup('table', this.table$().id);
      return true;
   }

   protected onDblClick(event: Event): void {
      this.enterGroupInstead(event);
   }

   protected startEditName(event: Event): void {
      if (this.enterGroupInstead(event) || !this.editable$()) {
         return;
      }
      this.editingColumnId$.set(null);
      this.editingName$.set(true);
   }

   protected commitName(event: Event): void {
      if (!this.editingName$()) {
         return;
      }
      this.editingName$.set(false);
      const name = (event.target as HTMLInputElement).value.trim();
      if (name && name !== this.table$().name) {
         void this.edits.updateTable(this.table$().id, { name });
      }
   }

   // --- inline column name ---

   protected startEditColumn(event: Event, column: ColumnModel): void {
      if (this.enterGroupInstead(event) || !this.editable$()) {
         return;
      }
      this.editingName$.set(false);
      this.editingColumnId$.set(column.id);
   }

   protected commitColumn(column: ColumnModel, event: Event): void {
      if (this.editingColumnId$() !== column.id) {
         return;
      }
      this.editingColumnId$.set(null);
      this.saveColumnText(column, (event.target as HTMLInputElement).value);
   }

   /**
    * Keyboard flow while renaming a column: Tab / Shift+Tab move to the next /
    * previous row, Enter commits and — on the last row — adds a new column ready
    * to type into.
    */
   protected onColumnKey(column: ColumnModel, event: KeyboardEvent): void {
      const cols = this.table$().columns;
      const i = cols.findIndex((c) => c.id === column.id);
      if (event.key === 'Tab') {
         event.preventDefault();
         this.saveColumnText(column, (event.target as HTMLInputElement).value);
         const next = cols[i + (event.shiftKey ? -1 : 1)];
         this.editingColumnId$.set(next ? next.id : null);
      } else if (event.key === 'Enter') {
         event.preventDefault();
         this.saveColumnText(column, (event.target as HTMLInputElement).value);
         this.editingColumnId$.set(null);
         if (i === cols.length - 1 && this.editable$()) {
            this.columnEntry.addAndEdit(this.table$());
         }
      }
   }

   /**
    * Save typed column text. "price numeric" or "name varchar(80)" sets the type
    * too, when the last word is a known data type.
    */
   private saveColumnText(column: ColumnModel, raw: string): void {
      const text = raw.trim();
      if (!text) {
         return;
      }
      const m = /^(.*\S)\s+([A-Za-z]+)(?:\((\d+)\))?$/.exec(text);
      const typeName = m ? resolveTypeName(m[2]) : undefined;
      const aliasLength = m && !m[3] ? TYPE_ALIASES[m[2].toLowerCase()]?.length : undefined;
      const name = typeName && m ? m[1].trim() : text;
      const patch: UpdateColumnDto = {};
      if (name !== column.name) patch.name = name;
      if (typeName) {
         const length = m?.[3]
            ? Number(m[3])
            : (aliasLength ?? (typeName === 'VARCHAR' ? (column.dataType.length ?? 255) : undefined));
         if (typeName !== column.dataType.name || length !== column.dataType.length) {
            patch.dataType = { name: typeName, length };
            if (column.isUnsigned && !isNumericType(typeName)) patch.isUnsigned = false;
         }
      }
      if (Object.keys(patch).length) {
         void this.edits.updateColumn(this.table$().id, column.id, patch);
      }
   }

   /** A column was just added to this table (here, or from the toolbar or inspector): type into it. */
   private readonly editNewColumn = effect(() => {
      const pending = this.columnEntry.pending();
      if (pending?.tableId !== this.table$().id || !this.table$().columns.some((c) => c.id === pending.columnId))
         return;
      untracked(() => {
         this.columnEntry.pending.set(null);
         this.editingName$.set(false);
         this.editingColumnId$.set(pending.columnId);
      });
   });

   protected cancelInline(): void {
      this.editingName$.set(false);
      this.editingColumnId$.set(null);
   }

   // --- data type + constraints ---

   protected setType(column: ColumnModel, name: string): void {
      if (!this.editable$()) {
         return;
      }
      const length = name === 'VARCHAR' ? (column.dataType.length ?? 255) : undefined;
      void this.edits.updateColumn(this.table$().id, column.id, {
         dataType: { name, length },
         ...(column.isUnsigned && !isNumericType(name) ? { isUnsigned: false } : {}),
      });
   }

   protected setLength(column: ColumnModel, event: Event): void {
      if (!this.editable$()) {
         return;
      }
      const raw = Number((event.target as HTMLInputElement).value);
      const length = Number.isFinite(raw) && raw > 0 ? raw : undefined;
      void this.edits.updateColumn(this.table$().id, column.id, {
         dataType: { name: column.dataType.name, length },
      });
   }

   protected togglePk(column: ColumnModel): void {
      this.editColumn(column, { isPrimaryKey: !column.isPrimaryKey });
   }

   protected toggleNotNull(column: ColumnModel): void {
      this.editColumn(column, { isNullable: !column.isNullable });
   }

   protected toggleUnique(column: ColumnModel): void {
      this.editColumn(column, { isUnique: !column.isUnique });
   }

   protected toggleAuto(column: ColumnModel): void {
      this.editColumn(column, { isAutoIncrement: !column.isAutoIncrement });
   }

   protected toggleUnsigned(column: ColumnModel): void {
      this.editColumn(column, { isUnsigned: !column.isUnsigned });
   }

   private editColumn(column: ColumnModel, patch: UpdateColumnDto): void {
      if (!this.editable$()) {
         return;
      }
      void this.edits.updateColumn(this.table$().id, column.id, patch);
   }

   // --- add / delete ---

   protected deleteColumn(column: ColumnModel): void {
      if (!this.editable$()) {
         return;
      }
      void this.edits.deleteColumn(this.table$().id, column.id);
   }

   protected deleteTable(): void {
      if (!this.editable$()) {
         return;
      }
      void this.edits.deleteTable(this.table$().id);
   }
}
