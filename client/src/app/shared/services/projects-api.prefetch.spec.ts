import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError, defer } from 'rxjs';
import { ProjectsApiService } from './projects-api.service';
import { ApiClientService } from '../../core/http/api-client.service';
import { ShareSessionService } from '../../core/auth/share-session.service';

describe('ProjectsApiService graph prefetch (perf round 2, PN-2)', () => {
   let calls: number;
   let fail: boolean;
   let api: ProjectsApiService;

   beforeEach(() => {
      calls = 0;
      fail = false;
      const get = jest.fn(() =>
         defer(() => {
            calls++;
            return fail ? throwError(() => new Error('down')) : of({ n: calls });
         })
      );
      TestBed.configureTestingModule({
         providers: [
            { provide: ApiClientService, useValue: { get } },
            { provide: ShareSessionService, useValue: {} },
         ],
      });
      api = TestBed.inject(ProjectsApiService);
   });

   it('the first getGraph of the prefetched id reuses the request, once', async () => {
      api.prefetchGraph('p1');
      expect(calls).toBe(1);
      expect(await firstValueFrom(api.getGraph('p1'))).toEqual({ n: 1 });
      expect(calls).toBe(1);
      expect(await firstValueFrom(api.getGraph('p1'))).toEqual({ n: 2 });
   });

   it('another id, or a failed prefetch, fetches afresh', async () => {
      api.prefetchGraph('p1');
      expect(await firstValueFrom(api.getGraph('p2'))).toEqual({ n: 2 });
      fail = true;
      api.prefetchGraph('p3');
      fail = false;
      expect(await firstValueFrom(api.getGraph('p3'))).toEqual({ n: 4 });
   });
});
