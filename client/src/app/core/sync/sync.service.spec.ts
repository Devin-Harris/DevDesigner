import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { ApiClientService } from '../http/api-client.service';
import { runtimeConfig } from '../config/runtime-config';
import { SyncService } from './sync.service';

/** Perf round 2, PN-13: the desktop link poll is gated and quiet. */
describe('SyncService poll', () => {
   const wasDesktop = runtimeConfig.desktop;
   let get: jest.Mock;
   let remotes: unknown[];
   let hidden: boolean;

   beforeEach(() => {
      jest.useFakeTimers();
      runtimeConfig.desktop = true;
      hidden = false;
      jest.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
      remotes = [{ id: 'r1', name: 'Cloud', url: 'https://x/api' }];
      get = jest.fn((path: string) => {
         if (path === '/sync/remotes') return of(remotes);
         if (path === '/sync/default-remote') return of(null);
         return of([{ projectId: 'p1', remoteId: 'r1', status: 'live' }]);
      });
      TestBed.configureTestingModule({ providers: [{ provide: ApiClientService, useValue: { get } }] });
   });

   afterEach(() => {
      runtimeConfig.desktop = wasDesktop;
      jest.useRealTimers();
      jest.restoreAllMocks();
   });

   const linkCalls = (): number => get.mock.calls.filter(([p]) => p === '/sync/links').length;

   async function start(): Promise<SyncService> {
      const service = TestBed.inject(SyncService);
      await jest.advanceTimersByTimeAsync(0);
      return service;
   }

   it('polls only the links endpoint, every 5 s, and keeps the same map when nothing changed', async () => {
      const service = await start();
      const first = service.links$();
      get.mockClear();
      await jest.advanceTimersByTimeAsync(15_000);
      expect(get.mock.calls.map(([p]) => p)).toEqual(['/sync/links', '/sync/links', '/sync/links']);
      expect(service.links$()).toBe(first);
   });

   it('does not poll while the window is hidden, and catches up when it is shown', async () => {
      await start();
      get.mockClear();
      hidden = true;
      await jest.advanceTimersByTimeAsync(20_000);
      expect(get).not.toHaveBeenCalled();
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(0);
      expect(linkCalls()).toBe(1);
   });

   it('does not poll when no server is set up', async () => {
      remotes = [];
      await start();
      get.mockClear();
      await jest.advanceTimersByTimeAsync(20_000);
      expect(get).not.toHaveBeenCalled();
   });

   it('backs off after failures', async () => {
      await start();
      get.mockImplementation(() => throwError(() => new Error('down')));
      get.mockClear();
      await jest.advanceTimersByTimeAsync(5_000); // fail 1, next in 10 s
      await jest.advanceTimersByTimeAsync(10_000); // fail 2, next in 20 s
      await jest.advanceTimersByTimeAsync(10_000);
      expect(linkCalls()).toBe(2);
   });
});
