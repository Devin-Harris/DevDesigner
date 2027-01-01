import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Put,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import { ExportLimiter } from './export-limiter';
import type {
  ImportIntoProjectResponse,
  ProjectExportFile,
  ProjectRevisionsResponse,
  ProjectSummary,
} from '@devdesigner/shared';
import type { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { GUEST_COOKIE, GUEST_COOKIE_MAX_AGE_MS, guestOwnerId } from '../../identity/auth/guest-id';
import { baseCookieOptions } from '../../identity/auth/cookies';
import { GraphCache } from '../../platform/graph-cache/graph-cache';
import {
  CallerScoped,
  ProjectTokenOk,
  ProjectAccess,
  RequiresAccess,
  type ResolvedProjectAccess,
} from '../../collaboration/access/access-policy';
import { Caller } from '../../platform/http/caller';
import { RateLimit } from '../../platform/throttle/rate-limit';
import { ProjectsService } from './projects.service';
import { TrashService } from './trash.service';
import { CreateProjectDto } from './dto/create-project.dto';
import { AdoptGuestDto } from './dto/adopt-guest.dto';
import { UpdateProjectDto } from './dto/update-project.dto';
import { UpdateViewportDto } from './dto/update-viewport.dto';
import { UpdateHomeDto } from './dto/update-home.dto';
import { PatchThemesDto, UpdateThemesDto } from './dto/update-themes.dto';

/**
 * Project routes. Controllers only parse/validate input and delegate; every
 * `:projectId` route declares the access it needs and ProjectAccessGuard has
 * resolved it before the handler runs. List/create/import act for the caller.
 */
/** At most this many hashes in `?omit=` (the URL stays well under 8 KB). */
const MAX_OMIT = 100;

/** The sha256 hashes listed in an export's `?omit=` (anything else ignored). */
export function omitHashes(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const h of (raw ?? '').split(',')) {
    if (out.size >= MAX_OMIT) break;
    if (/^[0-9a-f]{64}$/.test(h)) out.add(h);
  }
  return out;
}

@Controller('projects')
export class ProjectsController {
  /** One export per project and level at a time, two in all (security round 2, DS-5). */
  private readonly exports = new ExportLimiter<ProjectExportFile>();

  constructor(
    private readonly projects: ProjectsService,
    private readonly trash: TrashService,
    private readonly graphs: GraphCache,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @CallerScoped()
  @ProjectTokenOk()
  async list(@Caller() caller: Caller, @Query('archived') archived?: string): Promise<ProjectSummary[]> {
    const all = await this.projects.list(caller.ownerId, archived === 'true');
    // A project-scoped API token lists only its project.
    return caller.tokenProjectId ? all.filter((p) => p.id === caller.tokenProjectId) : all;
  }

  /**
   * The revision of each project the caller owns, for a cheap "did anything change"
   * poll (desktop sync, perf round 2 RP5.2): it used to read both full project lists.
   */
  @Get('revisions')
  @CallerScoped()
  @ProjectTokenOk()
  async revisions(@Caller() caller: Caller): Promise<ProjectRevisionsResponse> {
    const all = await this.projects.revisions(caller.ownerId);
    if (!caller.tokenProjectId) return { revisions: all };
    const own = all[caller.tokenProjectId];
    return { revisions: own === undefined ? {} : { [caller.tokenProjectId]: own } };
  }

  @Post()
  @CallerScoped()
  @RateLimit('projectCreate')
  create(@Body() dto: CreateProjectDto, @Caller() caller: Caller): Promise<ProjectSummary> {
    return this.projects.create(dto, caller.ownerId);
  }

  /**
   * How many projects this browser created as a guest (X-Guest-Id), so a
   * freshly signed-in user can be offered to move them into their account.
   */
  @Get('guest-count')
  @CallerScoped()
  async guestCount(@Caller() caller: Caller): Promise<{ count: number }> {
    if (!caller.userId || !caller.guestId) {
      return { count: 0 };
    }
    return { count: await this.projects.countOwnedBy(caller.guestId) };
  }

  /**
   * One-time move of a guest id an older client kept in localStorage into the
   * httpOnly cookie (security round 2, AZ-8). Accepted only when that id owns
   * projects and this browser's current guest identity owns none, so it cannot be
   * used to swap a working guest identity or to mint arbitrary ones.
   */
  @Post('adopt-guest')
  @CallerScoped()
  @RateLimit('login')
  async adoptGuest(
    @Body() dto: AdoptGuestDto,
    @Caller() caller: Caller,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ adopted: boolean }> {
    const legacy = guestOwnerId(dto.guestId);
    if (!legacy) return { adopted: false };
    if (caller.guestId === legacy) return { adopted: true };
    if (caller.guestId && (await this.projects.countOwnedBy(caller.guestId)) > 0) return { adopted: false };
    if ((await this.projects.countOwnedBy(legacy)) === 0) return { adopted: false };
    res.cookie(GUEST_COOKIE, dto.guestId, baseCookieOptions(this.config, GUEST_COOKIE_MAX_AGE_MS));
    return { adopted: true };
  }

  /** Move this browser's guest projects into the signed-in account. */
  @Post('claim-guest')
  @CallerScoped()
  async claimGuest(@Caller() caller: Caller): Promise<{ count: number }> {
    if (!caller.userId) {
      throw new UnauthorizedException('Sign in to claim guest projects.');
    }
    return {
      count: caller.guestId
        ? await this.projects.transferOwnership(caller.guestId, caller.userId)
        : 0,
    };
  }

  /** Create a project from an exported file. Declared before ':projectId' routes. */
  @Post('import')
  @CallerScoped()
  @RateLimit('projectImport')
  import(@Body() body: unknown, @Caller() caller: Caller): Promise<ProjectSummary> {
    return this.projects.importProject(body, caller.ownerId);
  }

  /** Merge an exported file into this existing project. */
  @Post(':projectId/import-content')
  @RequiresAccess('write')
  @RateLimit('projectImport')
  importContent(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Body() body: unknown,
  ): Promise<ImportIntoProjectResponse> {
    return this.projects.importIntoProject(projectId, body);
  }

  /**
   * Insert rows under the ids they carry, at their own place and stacking, in one
   * transaction: undo of a delete re-creates rows this way, and the MCP creates many
   * items at once (perf round 2, RP2.2 / RP2.6). Same checks as import-content, plus
   * UUID ids that must be unused. Ordinary write rate limit and body size.
   */
  @Post(':projectId/insert-content')
  @RequiresAccess('write')
  insertContent(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Body() body: unknown,
  ): Promise<ImportIntoProjectResponse> {
    const { file } = (body ?? {}) as { file?: unknown };
    return this.projects.importIntoProject(projectId, { file }, { restore: true });
  }

  /**
   * Make this project an exact, id-preserving mirror of an exported file (desktop
   * sync). Owner only: it replaces everything, name included, and desktop sync only
   * ever links projects the account owns (security round 2, AZ-3).
   */
  @Post(':projectId/mirror-content')
  @RequiresAccess('owner')
  @RateLimit('projectImport')
  mirrorContent(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Body() body: unknown,
  ): Promise<{ revision: number }> {
    return this.projects.mirrorProjectContent(projectId, body);
  }

  @Get(':projectId/export-file')
  @RequiresAccess('read')
  @RateLimit('exportFile')
  export(
    @ProjectAccess() { projectId, accessLevel }: ResolvedProjectAccess,
    @Query('omit') omit?: string,
  ): Promise<ProjectExportFile> {
    // Files the caller already has come without their bytes (desktop sync, RP5.2).
    const skip = omitHashes(omit);
    const key = `${projectId}:${accessLevel}${skip.size ? `:${[...skip].sort().join(',')}` : ''}`;
    return this.exports.run(key, () => this.projects.exportProject(projectId, accessLevel, skip));
  }

  @Get(':projectId')
  @RequiresAccess('read')
  async get(
    @ProjectAccess() { projectId, accessLevel }: ResolvedProjectAccess,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | undefined> {
    // 304 while the caller's copy is current; else the cached (pre-gzipped) body.
    return this.graphs.respond(projectId, accessLevel, req, res, () =>
      this.projects.getGraph(projectId, accessLevel),
    );
  }

  @Patch(':projectId')
  @RequiresAccess('owner')
  update(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Body() dto: UpdateProjectDto,
  ): Promise<ProjectSummary> {
    return this.projects.update(projectId, dto);
  }

  @Patch(':projectId/viewport')
  @RequiresAccess('write')
  @HttpCode(HttpStatus.NO_CONTENT)
  updateViewport(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Body() dto: UpdateViewportDto,
  ): Promise<void> {
    return this.projects.updateViewport(projectId, dto);
  }

  @Patch(':projectId/home')
  @RequiresAccess('write')
  @HttpCode(HttpStatus.NO_CONTENT)
  updateHome(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Body() dto: UpdateHomeDto,
  ): Promise<void> {
    return this.projects.updateHome(projectId, dto);
  }

  @Put(':projectId/themes')
  @RequiresAccess('write')
  @HttpCode(HttpStatus.NO_CONTENT)
  updateThemes(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Body() dto: UpdateThemesDto,
  ): Promise<void> {
    return this.projects.updateThemes(projectId, dto);
  }

  @Patch(':projectId/themes')
  @RequiresAccess('write')
  @HttpCode(HttpStatus.NO_CONTENT)
  patchThemes(
    @ProjectAccess() { projectId }: ResolvedProjectAccess,
    @Body() dto: PatchThemesDto,
  ): Promise<void> {
    return this.projects.patchThemes(projectId, dto);
  }

  @Post(':projectId/duplicate')
  @RequiresAccess('owner')
  @RateLimit('projectCreate')
  duplicate(@ProjectAccess() { projectId }: ResolvedProjectAccess): Promise<ProjectSummary> {
    return this.projects.duplicate(projectId);
  }

  /** Into the trash (see TrashService). */
  @Delete(':projectId')
  @RequiresAccess('owner')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@ProjectAccess() { projectId }: ResolvedProjectAccess): Promise<void> {
    return this.trash.trash(projectId);
  }
}
