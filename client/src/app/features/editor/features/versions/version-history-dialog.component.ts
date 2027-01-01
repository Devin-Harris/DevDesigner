import { HttpErrorResponse } from '@angular/common/http';
import {
   ChangeDetectionStrategy,
   Component,
   afterNextRender,
   computed,
   effect,
   ElementRef,
   inject,
   Injector,
   signal,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';
import type { ProjectVersionSummary, SchemaModel } from '@devdesigner/shared';
import { ProjectsStore } from '../../../../shared/state/projects/projects.store';
import { IconComponent } from '../../../../shared/ui/components/icon/icon.component';
import { InputComponent } from '../../../../shared/ui/components/input/input.component';
import { VersionsApiService } from '../../services/versions-api.service';
import { ProjectStore } from '../../state/project/project.store';
import { contentsOf, versionDays } from './helpers/version-days.helper';
import { VersionPagesComponent } from './components/version-pages/version-pages.component';

/** The entry for the project as it is now. */
const NOW = 'now';
const NAME_MAX = 80;

/**
 * Version history: every recorded version by day, with a picture of what it held. A version can be
 * put back (which is itself undoable), opened as a project of its own, or named to keep it.
 */
@Component({
   selector: 'dd-version-history-dialog',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [
      ReactiveFormsModule,
      MatDialogModule,
      MatProgressSpinnerModule,
      MatTooltipModule,
      IconComponent,
      InputComponent,
      VersionPagesComponent,
   ],
   templateUrl: './version-history-dialog.component.html',
   styleUrl: './version-history-dialog.component.scss',
})
export class VersionHistoryDialogComponent {
   private readonly api = inject(VersionsApiService);
   private readonly store = inject(ProjectStore);
   private readonly projects = inject(ProjectsStore);
   private readonly snackBar = inject(MatSnackBar);
   private readonly dialogRef = inject(MatDialogRef<VersionHistoryDialogComponent>);
   private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
   private readonly injector = inject(Injector);
   private readonly projectId = this.store.projectId() ?? '';

   protected readonly now = NOW;
   protected readonly isOwner$ = computed(() => this.store.accessMode() === 'OWNER');
   private readonly versions$ = signal<ProjectVersionSummary[]>([]);
   protected readonly loading$ = signal(true);
   protected readonly error$ = signal<string | null>(null);
   protected readonly busy$ = signal(false);
   protected readonly days$ = computed(() => versionDays(this.versions$(), new Date()));
   protected readonly nowContents$ = computed(() => {
      const s = this.store.schema();
      return s
         ? contentsOf({
              tables: s.tables.length,
              elements: s.elements.filter((e) => e.type !== 'frame').length,
              slides: s.elements.filter((e) => e.type === 'frame' && e.slide).length,
              sequences: s.sequenceDiagrams.length,
           })
         : '';
   });

   protected readonly pickedId$ = signal<string>(NOW);
   protected readonly picked$ = computed(() => this.versions$().find((v) => v.id === this.pickedId$()) ?? null);
   protected readonly pickedTitle$ = computed(() => {
      const id = this.pickedId$();
      const day = this.days$().find((d) => d.rows.some((r) => r.version.id === id));
      const row = day?.rows.find((r) => r.version.id === id);
      return day && row ? (row.version.name ?? `${day.label}, ${row.title}`) : 'Now';
   });
   /** What the picked entry holds: null while it loads. */
   protected readonly schema$ = signal<SchemaModel | null>(this.store.schema());
   protected readonly pickError$ = signal(false);
   private readonly loaded = new Map<string, SchemaModel>();

   /** Naming: the project as it is now, or the picked version. */
   protected readonly naming$ = signal(false);
   protected readonly nameForm = new FormGroup({
      name: new FormControl('', {
         nonNullable: true,
         validators: [Validators.required, Validators.maxLength(NAME_MAX)],
      }),
   });

   constructor() {
      void this.load();
      effect((onCleanup) => {
         const id = this.pickedId$();
         this.pickError$.set(false);
         if (id === NOW) {
            this.schema$.set(this.store.schema());
            return;
         }
         const known = this.loaded.get(id);
         this.schema$.set(known ?? null);
         if (known) return;
         // Stepping through the list with the arrow keys fetches only where it stops.
         const timer = setTimeout(() => void this.fetch(id), 120);
         onCleanup(() => clearTimeout(timer));
      });
   }

   private async load(): Promise<void> {
      try {
         this.versions$.set(await firstValueFrom(this.api.list(this.projectId)));
         this.error$.set(null);
      } catch (err) {
         const missing = err instanceof HttpErrorResponse && err.status === 404;
         this.error$.set(missing ? 'This server does not keep a version history yet.' : 'Could not load the versions.');
      } finally {
         this.loading$.set(false);
      }
   }

   private async fetch(id: string): Promise<void> {
      try {
         const { schema } = await firstValueFrom(this.api.get(this.projectId, id));
         this.loaded.set(id, schema);
         if (this.pickedId$() === id) this.schema$.set(schema);
      } catch {
         if (this.pickedId$() === id) this.pickError$.set(true);
      }
   }

   protected pick(id: string): void {
      this.naming$.set(false);
      this.pickedId$.set(id);
   }

   /** Up and down step through the list. */
   protected onListKey(event: KeyboardEvent): void {
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const ids = [NOW, ...this.versions$().map((v) => v.id)];
      const next = ids[Math.min(ids.length - 1, Math.max(0, ids.indexOf(this.pickedId$()) + step))];
      this.pick(next);
      this.host.nativeElement.querySelector<HTMLElement>(`[data-version="${CSS.escape(next)}"]`)?.focus();
   }

   protected startNaming(): void {
      this.nameForm.reset({ name: this.picked$()?.name ?? '' });
      this.naming$.set(true);
      afterNextRender(() => this.host.nativeElement.querySelector<HTMLInputElement>('.name-input input')?.select(), {
         injector: this.injector,
      });
   }

   protected saveName(): Promise<void> {
      const name = this.nameForm.value.name?.trim();
      const picked = this.picked$();
      if (!name) return Promise.resolve();
      return this.run('keep this version', async () => {
         const saved = picked
            ? await firstValueFrom(this.api.rename(this.projectId, picked.id, name))
            : await this.store.nameVersion(name);
         this.naming$.set(false);
         await this.load();
         this.pickedId$.set(saved.id);
      });
   }

   /** Without a name it goes with age again, like the others. */
   protected unname(version: ProjectVersionSummary): Promise<void> {
      return this.run('change this version', async () => {
         await firstValueFrom(this.api.rename(this.projectId, version.id, null));
         await this.load();
      });
   }

   protected restore(version: ProjectVersionSummary): Promise<void> {
      return this.run('restore this version', async () => {
         const title = this.pickedTitle$();
         const previousId = await this.store.restoreVersion(version.id);
         this.dialogRef.close();
         const toast = this.snackBar.open(`Restored: ${title}`, previousId ? 'Undo' : undefined, { duration: 8000 });
         if (previousId) toast.onAction().subscribe(() => void this.undoRestore(previousId));
      });
   }

   private async undoRestore(previousId: string): Promise<void> {
      if (this.store.projectId() !== this.projectId) return;
      await this.run('undo that', async () => {
         await this.store.restoreVersion(previousId);
         this.snackBar.open('Back to how it was', undefined, { duration: 2500 });
      });
   }

   protected openAsProject(version: ProjectVersionSummary): Promise<void> {
      return this.run('open this version', async () => {
         const file = await firstValueFrom(this.api.file(this.projectId, version.id));
         const name = `${file.project.name} (${this.pickedTitle$()})`.slice(0, 200);
         const created = await this.projects.importProject({ ...file, project: { ...file.project, name } });
         this.dialogRef.close();
         this.projects.select(created.id);
      });
   }

   protected remove(version: ProjectVersionSummary): Promise<void> {
      return this.run('delete this version', async () => {
         await firstValueFrom(this.api.remove(this.projectId, version.id));
         const list = this.versions$();
         const at = list.findIndex((v) => v.id === version.id);
         this.versions$.set(list.filter((v) => v.id !== version.id));
         this.pick(this.versions$()[at]?.id ?? this.versions$()[at - 1]?.id ?? NOW);
      });
   }

   private async run(what: string, action: () => Promise<void>): Promise<void> {
      if (this.busy$()) return;
      this.busy$.set(true);
      try {
         await action();
      } catch (err) {
         console.error(`Could not ${what}`, err);
         const detail = err instanceof HttpErrorResponse ? err.error?.message : null;
         this.snackBar.open(`Could not ${what}${detail ? `: ${detail}` : ''}`, 'Dismiss', { duration: 5000 });
      } finally {
         this.busy$.set(false);
      }
   }
}
