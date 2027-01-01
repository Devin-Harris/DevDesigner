import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import type { ProjectExportFile, ProjectVersionContent, ProjectVersionRestored, ProjectVersionSummary } from '@devdesigner/shared';
import { ProjectAccess, RequiresAccess, type ResolvedProjectAccess } from '../../collaboration/access/access-policy';
import { RateLimit } from '../../platform/throttle/rate-limit';
import { CreateVersionDto, RenameVersionDto } from './dto/version.dto';
import { VersionsService } from './versions.service';

/** A project's version history, for whoever may edit it: a view-only link does not show the past. */
@Controller('projects/:projectId/versions')
export class VersionsController {
  constructor(private readonly versions: VersionsService) {}

  @Get()
  @RequiresAccess('write')
  list(@ProjectAccess() { projectId }: ResolvedProjectAccess): Promise<ProjectVersionSummary[]> {
    return this.versions.list(projectId);
  }

  /** Keep the project as it is now under a name. */
  @Post()
  @RequiresAccess('write')
  @RateLimit('projectCreate')
  create(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Body() dto: CreateVersionDto,
  ): Promise<ProjectVersionSummary | null> {
    return this.versions.record(projectId, 'named', dto.name.trim());
  }

  @Get(':versionId')
  @RequiresAccess('write')
  async get(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ): Promise<ProjectVersionContent> {
    return { schema: await this.versions.schemaOf(projectId, versionId) };
  }

  @Get(':versionId/file')
  @RequiresAccess('write')
  @RateLimit('exportFile')
  file(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ): Promise<ProjectExportFile> {
    return this.versions.file(projectId, versionId);
  }

  @Post(':versionId/restore')
  @RequiresAccess('write')
  @RateLimit('projectImport')
  @HttpCode(HttpStatus.OK)
  restore(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ): Promise<ProjectVersionRestored> {
    return this.versions.restore(projectId, versionId);
  }

  @Patch(':versionId')
  @RequiresAccess('write')
  rename(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() dto: RenameVersionDto,
  ): Promise<ProjectVersionSummary> {
    return this.versions.rename(projectId, versionId, dto.name?.trim() || null);
  }

  @Delete(':versionId')
  @RequiresAccess('owner')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ): Promise<void> {
    return this.versions.remove(projectId, versionId);
  }
}
