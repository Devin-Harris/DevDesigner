import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import type { ProjectSummary } from '@devdesigner/shared';
import { ProjectThumbnailService } from './project-thumbnail.service';
import { ProjectPictureRenderer } from './project-picture-renderer';
import { ProjectsApiService } from '../../../services/projects-api.service';
import { ThemeService } from '../../../../core/theme/theme.service';

const graph = { schema: { tables: [{ id: 't' }], elements: [], lifelines: [] } };
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('ProjectThumbnailService', () => {
   let getGraph: jest.Mock;
   let service: ProjectThumbnailService;

   beforeEach(() => {
      getGraph = jest.fn(() => of(graph));
      (URL as unknown as { createObjectURL: () => string }).createObjectURL = jest.fn(() => 'blob:x');
      (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = jest.fn();
      TestBed.configureTestingModule({
         providers: [
            { provide: ProjectsApiService, useValue: { getGraph } },
            { provide: ProjectPictureRenderer, useValue: { svgOf: jest.fn(async () => '<svg/>') } },
            { provide: ThemeService, useValue: { dark$: signal(false) } },
         ],
      });
      service = TestBed.inject(ProjectThumbnailService);
   });

   const project = (revision?: number) => ({ id: 'p1', revision }) as ProjectSummary;

   it('rebuilds only when the project revision changes (perf round 2, PN-6)', async () => {
      service.state(project(3));
      await flush();
      expect(service.state(project(3)).status).toBe('ready');
      service.invalidate(); // the dialog opening no longer refetches a picture that's current
      service.state(project(3));
      await flush();
      expect(getGraph).toHaveBeenCalledTimes(1);
      service.state(project(4));
      await flush();
      expect(getGraph).toHaveBeenCalledTimes(2);
   });

   it('falls back to invalidate() when the server sends no revision', async () => {
      service.state(project());
      await flush();
      service.state(project());
      await flush();
      expect(getGraph).toHaveBeenCalledTimes(1);
      service.invalidate();
      service.state(project());
      await flush();
      expect(getGraph).toHaveBeenCalledTimes(2);
   });
});
