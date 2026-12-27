import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { ProjectSummary } from '@devdesigner/shared';
import { ProjectPictureRenderer } from './project-picture-renderer';
import { ProjectsApiService } from '../../../services/projects-api.service';
import { PreviewCacheService } from '../../../../core/cache/preview-cache.service';
import { ThemeService } from '../../../../core/theme/theme.service';

/** What a Projects dialog card should show for one project. */
export type ThumbState =
   { status: 'loading' } | { status: 'ready'; url: string } | { status: 'empty' } | { status: 'error' };

interface Entry {
   state: ThumbState;
   /**
    * What the current state was built for: the project's revision (equal revisions mean
    * an equal graph), else, for servers that don't send one, the generation; plus the
    * theme. A mismatch triggers a rebuild.
    */
   revision: number | undefined;
   gen: number;
   dark: boolean;
   inFlight: boolean;
}

const MAX_CONCURRENT = 3;
const LOADING: ThumbState = { status: 'loading' };

/**
 * Renders the Projects dialog thumbnails from the real project content. It loads
 * a project's graph and runs it through the same SVG builder the image export
 * uses, so the preview matches the canvas (tables, relationships, sequence
 * diagrams, shapes, text), then exposes the result as an object URL for an
 * <img> (so a stored SVG can never run script). Results are cached in memory,
 * keyed by the project's revision (perf round 2, PN-6): a picture is rebuilt only
 * when the project changed since it was drawn, and the old picture keeps showing
 * meanwhile. Opening the dialog used to rebuild every one (a graph download each).
 * Without a revision (older servers) `invalidate()` marks entries stale as before.
 * Finished pictures are also kept between visits (PreviewCacheService), so opening the
 * screen again after a restart downloads nothing for unchanged projects.
 * Builds run through a small queue so a long list never floods the API or blocks
 * the UI.
 */
@Injectable({ providedIn: 'root' })
export class ProjectThumbnailService {
   private readonly projects = inject(ProjectsApiService);
   private readonly renderer = inject(ProjectPictureRenderer);
   private readonly theme = inject(ThemeService);
   private readonly kept = inject(PreviewCacheService);

   private readonly states = signal<ReadonlyMap<string, ThumbState>>(new Map());
   private readonly entries = new Map<string, Entry>();
   private readonly queue: string[] = [];
   private active = 0;
   private gen = 0;

   /**
    * The thumbnail state for a project. Reading it in a template re-evaluates as
    * builds finish; the first read (or a stale one) queues a build, unless the card is not
    * `wanted` yet (never scrolled to).
    */
   state(project: ProjectSummary, wanted = true): ThumbState {
      const map = this.states();
      if (!wanted) return map.get(project.id) ?? LOADING;
      const entry = this.entries.get(project.id);
      const dark = this.theme.dark$();
      const stale = (e: Entry): boolean =>
         e.dark !== dark || (project.revision === undefined ? e.gen !== this.gen : e.revision !== project.revision);
      if (!entry || (!entry.inFlight && stale(entry))) {
         this.enqueue(project.id, project.revision);
      }
      return map.get(project.id) ?? LOADING;
   }

   /** Mark thumbnails of projects without a revision stale (rebuilt the next time they're shown). */
   invalidate(): void {
      this.gen++;
   }

   private enqueue(id: string, revision: number | undefined): void {
      const existing = this.entries.get(id);
      if (existing?.inFlight) {
         return;
      }
      this.entries.set(id, {
         state: existing?.state ?? LOADING,
         revision,
         gen: this.gen,
         dark: this.theme.dark$(),
         inFlight: true,
      });
      this.queue.push(id);
      this.pump();
   }

   private pump(): void {
      while (this.active < MAX_CONCURRENT && this.queue.length) {
         const id = this.queue.shift() as string;
         this.active++;
         void this.build(id).finally(() => {
            this.active--;
            this.pump();
         });
      }
   }

   private async build(id: string): Promise<void> {
      const entry = this.entries.get(id);
      if (!entry) {
         return;
      }
      let state: ThumbState;
      try {
         const svg = await this.pictureOf(id, entry);
         state =
            svg === null
               ? { status: 'empty' }
               : { status: 'ready', url: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })) };
      } catch {
         // Keep a previously built picture if a refresh fails.
         state = entry.state.status === 'ready' ? entry.state : { status: 'error' };
      }
      this.publish(id, state);
   }

   /** The project drawn as SVG, or null when there is nothing on it. */
   private async pictureOf(id: string, { revision, dark }: Entry): Promise<string | null> {
      const kept = revision === undefined ? null : await this.kept.read(id, revision, dark);
      if (kept) return kept.svg;
      const { schema } = await firstValueFrom(this.projects.getGraph(id));
      const empty = schema.tables.length === 0 && schema.elements.length === 0 && schema.lifelines.length === 0;
      const svg = empty ? null : await this.renderer.svgOf(schema);
      // Drawn in the theme as it is now, which may no longer be the one asked for.
      if (revision !== undefined && this.theme.dark$() === dark) {
         void this.kept.write({ projectId: id, revision, dark, svg });
      }
      return svg;
   }

   private publish(id: string, state: ThumbState): void {
      const entry = this.entries.get(id);
      if (!entry) {
         return;
      }
      const previous = entry.state;
      if (previous.status === 'ready' && previous !== state) {
         URL.revokeObjectURL(previous.url);
      }
      entry.state = state;
      entry.inFlight = false;
      const next = new Map(this.states());
      next.set(id, state);
      this.states.set(next);
   }
}
