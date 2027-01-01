import { inject, Injectable } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
   ProjectExportFile,
   ProjectVersionContent,
   ProjectVersionRestored,
   ProjectVersionSummary,
} from '@devdesigner/shared';
import { ApiClientService } from '../../../core/http/api-client.service';

/** A project's version history (/projects/:id/versions). */
@Injectable({ providedIn: 'root' })
export class VersionsApiService {
   private readonly api = inject(ApiClientService);

   /** Newest first. */
   list(projectId: string): Observable<ProjectVersionSummary[]> {
      return this.api.get<ProjectVersionSummary[]>(`/projects/${projectId}/versions`);
   }

   /** Keep the project as it is now under a name. */
   create(projectId: string, name: string): Observable<ProjectVersionSummary> {
      return this.api.post<ProjectVersionSummary>(`/projects/${projectId}/versions`, { name });
   }

   get(projectId: string, versionId: string): Observable<ProjectVersionContent> {
      return this.api.get<ProjectVersionContent>(`/projects/${projectId}/versions/${versionId}`);
   }

   /** The version as a project file with its images. */
   file(projectId: string, versionId: string): Observable<ProjectExportFile> {
      return this.api.get<ProjectExportFile>(`/projects/${projectId}/versions/${versionId}/file`);
   }

   restore(projectId: string, versionId: string): Observable<ProjectVersionRestored> {
      return this.api.post<ProjectVersionRestored>(`/projects/${projectId}/versions/${versionId}/restore`, {});
   }

   /** Name it to keep it, or null to let it go with age. */
   rename(projectId: string, versionId: string, name: string | null): Observable<ProjectVersionSummary> {
      return this.api.patch<ProjectVersionSummary>(`/projects/${projectId}/versions/${versionId}`, { name });
   }

   remove(projectId: string, versionId: string): Observable<void> {
      return this.api.delete<void>(`/projects/${projectId}/versions/${versionId}`);
   }
}
