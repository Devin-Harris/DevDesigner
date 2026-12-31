import { runtimeConfig } from './core/config/runtime-config';
import { TitleBarComponent } from './core/desktop/title-bar/title-bar.component';
import {
   ChangeDetectionStrategy,
   Component,
   HostListener,
   computed,
   effect,
   inject,
   signal,
   untracked,
} from '@angular/core';
import { DesktopShellService } from './core/desktop/desktop-shell.service';
import { CommandPaletteComponent } from './features/command-palette/command-palette.component';
import { AutofocusDirective } from './shared/ui/directives/autofocus.directive';
import { ShortcutsSheetComponent } from './features/shortcuts/shortcuts-sheet.component';
import { ToolbarPrefsService } from './features/editor/services/toolbar-prefs.service';
import { ToolbarCustomizePanelComponent } from './features/editor/features/toolbar/components/toolbar-customize-panel/toolbar-customize-panel.component';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { filter, firstValueFrom, map } from 'rxjs';
import { forgetLegacyGuestId, legacyGuestId } from './core/auth/share-session.service';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { HttpErrorResponse } from '@angular/common/http';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ThemeService } from './core/theme/theme.service';
import { AuthService } from './core/auth/auth.service';
import { EditorActionsService } from './core/editor-bridge/editor-actions.service';
import { ProjectsApiService } from './shared/services/projects-api.service';
import { ProjectFileService } from './shared/services/project-file.service';
import { RealtimeService } from './core/realtime/realtime.service';
import { ProjectsStore } from './shared/state/projects/projects.store';
import { AccountDialogsService } from './shared/features/auth-dialogs/account-dialogs.service';
import { ProjectsOverlayService } from './shared/features/projects-overlay/projects-overlay.service';
import { IconComponent } from './shared/ui/components/icon/icon.component';
import { LogoComponent } from './shared/ui/components/logo/logo.component';
import { PopoverTriggerDirective } from './shared/ui/directives/popover-trigger.directive';
import type { ExportImageFormat } from './core/editor-bridge/editor-actions.service';
import { SlicePipe, UpperCasePipe } from '@angular/common';
import { isSqlFile, SqlImportService } from './shared/services/sql-import.service';

/**
 * Application shell: a single unified top bar (brand, breadcrumb → projects
 * overlay, and — while an editor is mounted — undo/redo, Export, Share and
 * presence avatars, plus account + theme) over the routed view.
 */
@Component({
   selector: 'dd-root',
   changeDetection: ChangeDetectionStrategy.OnPush,
   imports: [
      SlicePipe,
      UpperCasePipe,
      TitleBarComponent,
      CommandPaletteComponent,
      ShortcutsSheetComponent,
      AutofocusDirective,
      RouterLink,
      RouterOutlet,
      MatToolbarModule,
      MatTooltipModule,
      IconComponent,
      LogoComponent,
      PopoverTriggerDirective,
      ToolbarCustomizePanelComponent,
   ],
   templateUrl: './app.component.html',
   styleUrl: './app.component.scss',
})
export class AppComponent {
   protected readonly theme = inject(ThemeService);
   protected readonly auth = inject(AuthService);
   private readonly dialog = inject(MatDialog);
   private readonly accountDialogs = inject(AccountDialogsService);
   protected readonly projects = inject(ProjectsStore);
   protected readonly editorActions = inject(EditorActionsService);
   private readonly router = inject(Router);
   private readonly routeUrl = toSignal(
      this.router.events.pipe(
         filter((e): e is NavigationEnd => e instanceof NavigationEnd),
         map((e) => e.urlAfterRedirects)
      ),
      { initialValue: this.router.url }
   );
   /**
    * The canvas guide and the home page embed sandbox editors in their own layout: no floating islands there.
    * The workspace swaps between home and a project with location.replaceState (no router navigation), so the
    * home check keys off the selected project rather than the URL.
    */
   protected readonly onGuide$ = computed(() => {
      const path = this.routeUrl().split(/[?#]/)[0];
      if (path.startsWith('/guide')) return true;
      // Desktop has no home page: the empty workspace keeps its islands.
      if (runtimeConfig.desktop) return false;
      const onWorkspace = path === '/' || path === '' || path.startsWith('/projects/');
      // Home shows whenever the selected project is not one of the loaded ones (signed out,
      // no access, still loading), the same rule the workspace uses to pick home.
      const id = this.projects.selectedId();
      return onWorkspace && (!id || !this.projects.projects().some((p) => p.id === id));
   });
   protected readonly realtime = inject(RealtimeService);
   private readonly overlay = inject(ProjectsOverlayService);
   private readonly projectFile = inject(ProjectFileService);
   protected readonly sqlImport = inject(SqlImportService);
   private readonly snackBar = inject(MatSnackBar);
   private readonly projectsApi = inject(ProjectsApiService);

   protected readonly toolbarPrefs = inject(ToolbarPrefsService);
   // Store signals the template reads.
   protected readonly selected$ = this.projects.selected;
   /** Desktop app: no link sharing, home page or sign-in/out (single local account). */
   protected readonly desktop = runtimeConfig.desktop;

   /** Ctrl/Cmd+K command palette. */
   protected readonly paletteOpen$ = signal(false);
   /** Keyboard shortcuts sheet (?). */
   protected readonly shortcutsOpen$ = signal(false);
   /** The project name in the top-left island is being edited. */
   protected readonly renaming$ = signal(false);

   constructor() {
      void this.adoptLegacyGuest();
      void this.auth.loadMe().then(() => {
         // An OAuth round trip that failed: reopen sign-in, which shows the error.
         if (
            this.auth.oauthError$() ||
            this.auth.oauthLink$() ||
            (this.auth.setupToken$() && !this.auth.currentUser$())
         )
            void this.openAuth();
      });
      // Desktop File > Settings (Ctrl+,).
      const shell = inject(DesktopShellService);
      effect(() => {
         if (shell.settingsRequests() > 0) untracked(() => void this.openDesktopSettings());
      });
   }

   private settingsOpen = false;

   /** Desktop-only, so loaded on first use. Ctrl+, can arrive from both the menu and the page: open once. */
   private async openDesktopSettings(): Promise<void> {
      if (this.settingsOpen) return;
      this.settingsOpen = true;
      const { SettingsDialogComponent } = await import('./features/desktop-settings/settings-dialog.component').catch(
         (err: unknown) => {
            this.settingsOpen = false;
            throw err;
         }
      );
      const ref = this.dialog.open(SettingsDialogComponent, {
         width: '820px',
         maxWidth: '96vw',
         height: '640px',
         maxHeight: '92vh',
         autoFocus: false,
         panelClass: 'dd-settings-dialog',
      });
      ref.afterClosed().subscribe(() => (this.settingsOpen = false));
   }

   @HostListener('window:keydown', ['$event'])
   protected onKeydown(event: KeyboardEvent): void {
      if (this.desktop && (event.ctrlKey || event.metaKey) && event.key === ',') {
         event.preventDefault();
         void this.openDesktopSettings();
         return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
         // Presenting owns the keyboard.
         if (document.querySelector('dd-present-mode')) return;
         event.preventDefault();
         // It would open behind a dialog, and take the keys from it.
         if (this.dialog.openDialogs.length) return;
         this.paletteOpen$.update((v) => !v);
         return;
      }
      if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
         const t = event.target as HTMLElement | null;
         const typing =
            !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
         if (typing || document.querySelector('dd-present-mode') || this.dialog.openDialogs.length) return;
         event.preventDefault();
         this.shortcutsOpen$.update((v) => !v);
      }
   }

   // ---- this project (main menu) ----
   private nameClickTimer: ReturnType<typeof setTimeout> | null = null;

   /** Single click opens the project switcher, but waits briefly so a double-click can rename instead. */
   protected onNameClick(event: MouseEvent): void {
      if (event.detail > 1) return;
      if (this.nameClickTimer) clearTimeout(this.nameClickTimer);
      this.nameClickTimer = setTimeout(() => {
         this.nameClickTimer = null;
         this.openProjects();
      }, 250);
   }

   protected onNameDblClick(): void {
      if (this.nameClickTimer) {
         clearTimeout(this.nameClickTimer);
         this.nameClickTimer = null;
      }
      if (this.editorActions.accessMode$() === 'OWNER') this.startRename();
   }

   protected startRename(): void {
      this.renaming$.set(true);
   }
   protected async commitRename(value: string): Promise<void> {
      if (!this.renaming$()) return;
      this.renaming$.set(false);
      const project = this.projects.selected();
      const name = value.trim();
      if (!project || !name || name === project.name) return;
      try {
         await this.projects.rename(project.id, { name });
      } catch (err) {
         console.error('Could not rename project', err);
         this.snackBar.open('Could not rename project', 'Dismiss', { duration: 5000 });
      }
   }
   protected async duplicateProject(): Promise<void> {
      const project = this.projects.selected();
      if (!project) return;
      try {
         await this.projects.duplicate(project.id);
         this.snackBar.open(`Duplicated “${project.name}” (find it in All projects)`, undefined, { duration: 3000 });
      } catch (err) {
         console.error('Could not duplicate project', err);
         this.snackBar.open('Could not duplicate project', 'Dismiss', { duration: 5000 });
      }
   }
   protected async archiveProject(): Promise<void> {
      const project = this.projects.selected();
      if (!project) return;
      const archived = !project.archived;
      try {
         await this.projects.setArchived(project.id, archived);
         this.snackBar.open(archived ? `Archived “${project.name}”` : `Unarchived “${project.name}”`, undefined, {
            duration: 3000,
         });
      } catch (err) {
         console.error('Could not archive project', err);
         this.snackBar.open('Could not change archive state', 'Dismiss', { duration: 5000 });
      }
   }

   protected openProjects(): void {
      this.overlay.open();
   }

   /** Leave the editor for the landing page. */
   protected goHome(): void {
      this.projects.select(null);
   }

   // ---- editor actions bridged to the top bar ----
   protected undo(): void {
      this.editorActions.undo();
   }
   protected redo(): void {
      this.editorActions.redo();
   }
   protected exportSql(): void {
      this.editorActions.exportSql();
   }
   protected exportImage(format: ExportImageFormat): void {
      this.editorActions.exportImage(format);
   }
   protected exportFramesPdf(): void {
      this.editorActions.exportFramesPdf();
   }
   protected exportSlidesPdf(): void {
      this.editorActions.exportSlidesPdf();
   }
   protected exportProjectFile(): void {
      const id = this.editorActions.projectId();
      if (id) {
         void this.projectFile.download(id, this.projects.selected()?.name ?? 'project');
      }
   }
   /** Merge a chosen `.devdesigner.json` file into the open project; SQL shows what is in it first. */
   protected async importProjectFile(event: Event): Promise<void> {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = ''; // allow re-selecting the same file
      if (!file) return;
      if (isSqlFile(file)) return this.sqlImport.openFile(file);
      try {
         let parsed: unknown;
         try {
            parsed = JSON.parse(await file.text());
         } catch {
            throw new Error('That file is not valid JSON.');
         }
         const count = await this.editorActions.importFile(parsed);
         this.snackBar.open(`Imported ${count} item${count === 1 ? '' : 's'}`, undefined, {
            duration: 2500,
         });
      } catch (err) {
         const detail = err instanceof HttpErrorResponse ? err.error?.message : (err as Error).message;
         console.error('Could not import file', err);
         this.snackBar.open(`Could not import file${detail ? `: ${detail}` : ''}`, 'Dismiss', {
            duration: 5000,
         });
      }
   }
   protected exportSelectionFile(): void {
      this.editorActions.exportSelectionFile();
   }
   protected share(): void {
      this.editorActions.share();
   }

   /**
    * Older builds kept the guest id in localStorage and sent it as a header, which the
    * server no longer trusts (security round 2, AZ-8). Move it into the guest cookie
    * once, so those guest projects stay reachable, then forget it.
    */
   private async adoptLegacyGuest(): Promise<void> {
      const legacy = runtimeConfig.desktop ? null : legacyGuestId();
      if (!legacy) return;
      try {
         const { adopted } = await firstValueFrom(this.projectsApi.adoptGuest(legacy));
         forgetLegacyGuestId();
         if (adopted) this.projects.loadProjects();
      } catch {
         // Offline or refused: try again next load.
      }
   }

   protected async openAuth(): Promise<void> {
      if (await this.accountDialogs.openAuth()) {
         this.refreshForIdentity();
      }
   }

   protected openApiTokens(): void {
      void this.accountDialogs.openApiTokens();
   }

   protected async openAccount(): Promise<void> {
      if (await this.accountDialogs.openAccount()) {
         this.refreshForIdentity();
      }
   }

   protected async signOut(): Promise<void> {
      await this.auth.logout();
      this.refreshForIdentity();
   }

   private refreshForIdentity(): void {
      this.projects.select(null);
      this.projects.loadProjects();
   }
}
