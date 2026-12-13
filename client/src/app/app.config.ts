import { ApplicationConfig, inject, Injector, provideAppInitializer, provideZonelessChangeDetection } from '@angular/core';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { routes } from './app.routes';
import { withCredentialsInterceptor } from './core/http/interceptors/with-credentials.interceptor';
import { shareTokenInterceptor } from './core/http/interceptors/share-token.interceptor';
import { sandboxInterceptor } from './core/sandbox/sandbox.interceptor';
import { provideErrorTelemetry } from './core/telemetry/error-telemetry';
import { FontMetricsService } from './features/editor/services/font-metrics.service';
import {
   LazyProjectPictureRenderer,
   ProjectPictureRenderer,
} from './shared/features/projects-overlay/services/project-picture-renderer';
import { CodeBlockSizer, LazyCodeBlockSizer } from './core/sandbox/code-block-sizer';
import { startupProjectId } from './core/startup/startup-project';
import { ProjectsApiService } from './shared/services/projects-api.service';

/**
 * Application providers. Zoneless change detection is the default in Angular 22,
 * so there is no zone.js polyfill (see angular.json). HttpClient is used for all
 * API calls; the share-token and auth interceptors (core/interceptors) are
 * registered here as they land.
 */
export const appConfig: ApplicationConfig = {
   providers: [
      // Project thumbnails are drawn by the editor's renderer (shared/ only knows the
      // abstraction). Imported on first use: it stays out of the startup bundle.
      {
         provide: ProjectPictureRenderer,
         useFactory: () => {
            const injector = inject(Injector);
            return new LazyProjectPictureRenderer(() =>
               import('./features/editor/services/editor-project-picture-renderer.service').then((m) =>
                  injector.get(m.EditorProjectPictureRenderer)
               )
            );
         },
      },
      // The sandbox (guide/home examples) sizes code blocks with the editor's measurement.
      {
         provide: CodeBlockSizer,
         useFactory: () => {
            const injector = inject(Injector);
            return new LazyCodeBlockSizer(() =>
               import('./features/editor/services/editor-code-block-sizer.service').then((m) =>
                  injector.get(m.EditorCodeBlockSizer)
               )
            );
         },
      },
      provideZonelessChangeDetection(),
      provideRouter(routes),
      provideAnimationsAsync(),
      provideHttpClient(withInterceptors([sandboxInterceptor, withCredentialsInterceptor, shareTokenInterceptor])),
      provideErrorTelemetry(),
      // Listens for web fonts from the start, so text measured early is re-measured once they load.
      provideAppInitializer(() => void inject(FontMetricsService)),
      // The project the first screen opens: its graph loads alongside the editor chunk.
      provideAppInitializer(() => {
         const id = startupProjectId(location.pathname);
         if (id) inject(ProjectsApiService).prefetchGraph(id);
      }),
   ],
};
