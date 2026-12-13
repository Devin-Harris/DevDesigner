import { HttpErrorResponse, HttpHandlerFn, HttpRequest, HttpResponse, type HttpEvent } from '@angular/common/http';
import { defer, of, throwError, type Observable } from 'rxjs';
import { SandboxBackendService, SandboxError } from './sandbox-backend.service';

export { SandboxBackendService };

/** Answer `req` from the sandbox backend, or pass it on when it isn't a sandbox's. */
export function routeThroughSandbox(
   backend: SandboxBackendService,
   req: HttpRequest<unknown>,
   path: string,
   next: HttpHandlerFn
): Observable<HttpEvent<unknown>> {
   // Media for sandbox elements.
   const img = /^\/images\/([^/?]+)/.exec(path);
   if (img && req.method === 'GET') {
      const blob = backend.image(img[1]);
      return blob ? of(new HttpResponse({ status: 200, body: blob, url: req.url })) : next(req);
   }

   let result: { body: unknown } | undefined;
   try {
      result = backend.handle(req.method, path, req.body);
   } catch (err) {
      const status = err instanceof SandboxError ? err.status : 500;
      const message = err instanceof Error ? err.message : 'Sandbox error';
      return throwError(() => new HttpErrorResponse({ status, error: { message }, url: req.url }));
   }
   if (!result) return next(req);
   const body = result.body;
   // Async like a real request, so callers never see a synchronous emission.
   return defer(() => Promise.resolve(new HttpResponse({ status: 200, body, url: req.url })));
}
