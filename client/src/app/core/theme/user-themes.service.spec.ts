import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of, throwError } from 'rxjs';
import { ApiClientService } from '../http/api-client.service';
import { SessionScope } from '../auth/session-scope.service';
import { UserThemesService } from './user-themes.service';

describe('UserThemesService (perf round 2, PN-14)', () => {
   function setup() {
      const userId = signal<string | null>('u1');
      const api = { get: jest.fn() };
      TestBed.configureTestingModule({
         providers: [
            { provide: ApiClientService, useValue: api },
            { provide: SessionScope, useValue: { userId } },
         ],
      });
      return { userId, api, themes: TestBed.inject(UserThemesService) };
   }

   it('loads once per identity and starts over for another one', async () => {
      const { userId, api, themes } = setup();
      api.get.mockReturnValue(of([{ id: 't1' }]));
      await themes.load();
      await themes.load();
      expect(api.get).toHaveBeenCalledTimes(1);
      expect(themes.themes().map((t) => t.id)).toEqual(['t1']);

      userId.set('u2');
      api.get.mockReturnValue(of([{ id: 't2' }]));
      const pending = themes.load();
      expect(themes.themes()).toEqual([]); // u1's themes are gone at once
      await pending;
      expect(themes.themes().map((t) => t.id)).toEqual(['t2']);
   });

   it('tries again after a failed load instead of staying empty', async () => {
      const { api, themes } = setup();
      api.get.mockReturnValueOnce(throwError(() => new Error('offline')));
      await themes.load();
      expect(themes.error()).not.toBeNull();
      api.get.mockReturnValueOnce(of([{ id: 't1' }]));
      await themes.load();
      expect(themes.themes().map((t) => t.id)).toEqual(['t1']);
      expect(themes.error()).toBeNull();
   });
});
