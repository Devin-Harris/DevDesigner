import { Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { ProjectSummary, ProjectTrashResponse } from '@devdesigner/shared';
import { CallerScoped } from '../../collaboration/access/access-policy';
import { Caller } from '../../platform/http/caller';
import { TrashService } from './trash.service';

/**
 * The caller's deleted projects. They are found by owner, not through the project guard: to the
 * rest of the API a project in the trash does not exist. Registered before ProjectsController, so
 * `trash` is not read as a project id.
 */
@Controller('projects/trash')
export class TrashController {
  constructor(private readonly trash: TrashService) {}

  @Get()
  @CallerScoped()
  list(@Caller() caller: Caller): Promise<ProjectTrashResponse> {
    return this.trash.list(caller.ownerId);
  }

  @Post(':projectId/restore')
  @CallerScoped()
  @HttpCode(HttpStatus.OK)
  restore(@Caller() caller: Caller, @Param('projectId', ParseUUIDPipe) projectId: string): Promise<ProjectSummary> {
    return this.trash.restore(caller.ownerId, projectId);
  }

  /** Empty the trash. */
  @Delete()
  @CallerScoped()
  @HttpCode(HttpStatus.NO_CONTENT)
  empty(@Caller() caller: Caller): Promise<void> {
    return this.trash.empty(caller.ownerId);
  }

  @Delete(':projectId')
  @CallerScoped()
  @HttpCode(HttpStatus.NO_CONTENT)
  purge(@Caller() caller: Caller, @Param('projectId', ParseUUIDPipe) projectId: string): Promise<void> {
    return this.trash.purge(caller.ownerId, projectId);
  }
}
