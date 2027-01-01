import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import type { ProjectSummary } from '@devdesigner/shared';
import { ProjectsStore } from '../../../../state/projects/projects.store';
import {
   ConfirmDialogComponent,
   type ConfirmDialogData,
} from '../../../../ui/components/confirm-dialog/confirm-dialog.component';
import { IconComponent } from '../../../../ui/components/icon/icon.component';

const DAY_MS = 24 * 60 * 60_000;

/** The Projects dialog's trash: deleted projects, to take back or to delete for good. */
@Component({
   selector: 'dd-trash-panel',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [IconComponent],
   templateUrl: './trash-panel.component.html',
   styleUrl: './trash-panel.component.scss',
})
export class TrashPanelComponent {
   private readonly store = inject(ProjectsStore);
   private readonly dialog = inject(MatDialog);
   private readonly snackBar = inject(MatSnackBar);

   protected readonly days$ = this.store.trashDays;
   protected readonly rows$ = computed(() => {
      const now = Date.now();
      return this.store.trash().map((project) => ({ project, when: whenOf(project, this.days$(), now) }));
   });
   protected readonly busy$ = signal(false);

   protected restore(project: ProjectSummary): Promise<void> {
      return this.run('restore the project', async () => {
         await this.store.restore(project.id);
         this.snackBar.open(`"${project.name}" is back${project.archived ? ' in the archive' : ''}`, undefined, {
            duration: 2500,
         });
      });
   }

   protected async purge(project: ProjectSummary): Promise<void> {
      const sure = await this.confirm({
         title: 'Delete for good',
         message: `Delete "${project.name}" for good? This cannot be undone.`,
         confirmLabel: 'Delete for good',
      });
      if (sure) await this.run('delete the project', () => this.store.purge(project.id));
   }

   protected async empty(): Promise<void> {
      const count = this.store.trash().length;
      const sure = await this.confirm({
         title: 'Empty trash',
         message: `Delete ${count === 1 ? 'the project' : `all ${count} projects`} in the trash for good? This cannot be undone.`,
         confirmLabel: 'Empty trash',
      });
      if (sure) await this.run('empty the trash', () => this.store.emptyTrash());
   }

   private async confirm(data: ConfirmDialogData): Promise<boolean> {
      const ref = this.dialog.open<ConfirmDialogComponent, ConfirmDialogData, boolean>(ConfirmDialogComponent, {
         data,
         width: '420px',
      });
      return (await firstValueFrom(ref.afterClosed())) === true;
   }

   private async run(what: string, action: () => Promise<void>): Promise<void> {
      if (this.busy$()) return;
      this.busy$.set(true);
      try {
         await action();
      } catch (err) {
         const detail = err instanceof HttpErrorResponse ? err.error?.message : null;
         this.snackBar.open(`Could not ${what}${detail ? `: ${detail}` : ''}`, 'Dismiss', { duration: 5000 });
      } finally {
         this.busy$.set(false);
      }
   }
}

/** "Deleted 3 days ago · 27 days left" */
function whenOf(project: ProjectSummary, days: number, now: number): string {
   const deleted = Date.parse(project.deletedAt ?? '');
   if (Number.isNaN(deleted)) return '';
   const ago = Math.floor((now - deleted) / DAY_MS);
   const left = Math.max(0, Math.ceil((deleted + days * DAY_MS - now) / DAY_MS));
   return [
      ago < 1 ? 'Deleted today' : ago === 1 ? 'Deleted yesterday' : `Deleted ${ago} days ago`,
      left === 0 ? 'gone soon' : left === 1 ? '1 day left' : `${left} days left`,
   ].join(' · ');
}
