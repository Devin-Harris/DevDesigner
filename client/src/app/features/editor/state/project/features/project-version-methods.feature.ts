import { inject } from '@angular/core';
import { signalStoreFeature, type, withMethods } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import type { ProjectVersionSummary } from '@devdesigner/shared';
import { VersionsApiService } from '../../../services/versions-api.service';
import type { ProjectInternals } from './project-internals';

/** Version history: what the open project looked like before, and going back to it. */
export function withProjectVersionMethods() {
   return signalStoreFeature(
      type<ProjectInternals>(),
      withMethods((store, versions = inject(VersionsApiService)) => {
         /** Edits still on their way belong to the version about to be recorded. */
         async function saved(): Promise<string> {
            const projectId = store.projectId();
            if (!projectId) throw new Error('No project is open.');
            store._queue.flushAll();
            await store._queue.settled();
            return projectId;
         }
         return {
            /** Keep the project as it is now under a name. */
            async nameVersion(name: string): Promise<ProjectVersionSummary> {
               return firstValueFrom(versions.create(await saved(), name));
            },

            /**
             * Put the project back to a version. Undo steps from before no longer fit what is on
             * the canvas, so they go; the returned id is the version that takes this back.
             */
            async restoreVersion(versionId: string): Promise<string | null> {
               const projectId = await saved();
               const { schema, previousId } = await firstValueFrom(versions.restore(projectId, versionId));
               if (store.projectId() !== projectId) return null;
               store.applyRemote({ kind: 'project.replaced', schema });
               store._history.reset();
               return previousId;
            },
         };
      })
   );
}
