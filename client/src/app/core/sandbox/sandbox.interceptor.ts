import { HttpInterceptorFn } from '@angular/common/http';
import { EnvironmentInjector, inject } from '@angular/core';
import { from, switchMap } from 'rxjs';
import { runtimeConfig } from '../config/runtime-config';
import { sandboxMayHandle } from './sandbox-presence';

type SandboxRoute = typeof import('./sandbox-route');
/** The backend module once imported (later requests are routed synchronously). */
let loaded: SandboxRoute | null = null;

/**
 * Serves API requests for the canvas guide's sandbox projects from the browser
 * (SandboxBackendService) so sandbox edits never reach the server. Everything
 * else passes through untouched. The backend is imported the first time a request
 * may be a sandbox's, so it stays out of the startup bundle.
 */
export const sandboxInterceptor: HttpInterceptorFn = (req, next) => {
   const base = runtimeConfig.apiBaseUrl;
   if (!req.url.startsWith(base)) return next(req);
   const path = req.url.slice(base.length);
   if (!sandboxMayHandle(path)) return next(req);
   const injector = inject(EnvironmentInjector);
   const route = (m: SandboxRoute) => m.routeThroughSandbox(injector.get(m.SandboxBackendService), req, path, next);
   if (loaded) return route(loaded);
   return from(import('./sandbox-route')).pipe(
      switchMap((m) => {
         loaded = m;
         return route(m);
      })
   );
};
