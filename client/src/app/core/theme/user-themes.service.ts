import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { SlideTheme, UserThemeResponse } from '@devdesigner/shared';
import { ApiClientService } from '../http/api-client.service';
import { SessionScope } from '../auth/session-scope.service';

/**
 * The caller's personal theme library ("My themes"): themes kept across projects.
 * Loaded on first use; `themes` is empty (with `error` set) when it cannot be reached.
 */
@Injectable({ providedIn: 'root' })
export class UserThemesService {
   private readonly api = inject(ApiClientService);
   readonly themes = signal<readonly UserThemeResponse[]>([]);
   readonly error = signal<string | null>(null);
   private readonly scope = inject(SessionScope);
   /**
    * Whose library `themes` holds (undefined: nobody's yet). Set only once a load
    * succeeds, and a different signed-in identity starts over (perf round 2, PN-14).
    */
   private loadedFor: string | null | undefined = undefined;
   private loading: Promise<void> | null = null;

   async load(force = false): Promise<void> {
      const who = this.scope.userId();
      if (who !== this.loadedFor && this.loadedFor !== undefined) {
         // Another identity: never show the previous one's themes, even briefly.
         this.themes.set([]);
         this.loadedFor = undefined;
      }
      if (this.loadedFor === who && !force) return;
      if (this.loading && !force) return this.loading;
      this.loading = (async () => {
         try {
            const themes = await firstValueFrom(this.api.get<UserThemeResponse[]>('/me/themes'));
            if (this.scope.userId() !== who) return; // signed in/out meanwhile
            this.themes.set(themes);
            this.loadedFor = who;
            this.error.set(null);
         } catch {
            this.error.set('Your themes could not be loaded.');
         } finally {
            this.loading = null;
         }
      })();
      return this.loading;
   }

   /** Save (or update, by theme id) a theme in the library. */
   async save(theme: SlideTheme): Promise<void> {
      const saved = await firstValueFrom(this.api.post<UserThemeResponse>('/me/themes', { theme }));
      const rest = this.themes().filter((t) => t.id !== saved.id);
      this.themes.set([...rest, saved]);
   }

   async remove(id: string): Promise<void> {
      await firstValueFrom(this.api.delete<void>(`/me/themes/${id}`));
      this.themes.set(this.themes().filter((t) => t.id !== id));
   }
}
