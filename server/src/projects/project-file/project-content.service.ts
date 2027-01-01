import { ConflictException, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ParsedProjectImport } from '@devdesigner/shared';
import { AccessCache } from '../../collaboration/access/access-cache';
import { GraphCache } from '../../platform/graph-cache/graph-cache';
import { ElementEntity } from '../canvas/elements/element.entity';
import { ImagesService } from '../canvas/images/images.service';
import { ProjectImageEntity } from '../canvas/images/project-image.entity';
import { LifelineEntity } from '../canvas/sequence/lifeline.entity';
import { SequenceDiagramEntity } from '../canvas/sequence/sequence-diagram.entity';
import { SequenceMessageEntity } from '../canvas/sequence/sequence-message.entity';
import { Project } from '../projects/project.entity';
import { writeThemesJson } from '../projects/project-themes';
import { RelationshipEntity } from '../schema/relationships/relationship.entity';
import { TableEntity } from '../schema/tables/table.entity';
import { writeSchemaInto, type ImportedImage } from './project-import.writer';

/** Swaps a project's whole content, for desktop sync mirrors and version history. */
@Injectable()
export class ProjectContentService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly images: ImagesService,
    private readonly graphCache: GraphCache,
    @Optional() private readonly accessCache?: AccessCache,
  ) {}

  /**
   * Replace ALL of a project's content, keeping every id as written. The project keeps its id,
   * owner and share links; `details` also takes its name, description and type from the file.
   * `images` are in the media store already. Telling collaborators is up to the caller.
   */
  async replace(
    projectId: string,
    parsed: Omit<ParsedProjectImport, 'images'>,
    images: ImportedImage[],
    opts: { details?: boolean } = {},
  ): Promise<void> {
    const { schema } = parsed;
    /** Media files the old content used: released once nothing points at them. */
    const replacedFiles: string[] = [];
    await this.dataSource
      .transaction(async (manager) => {
        const old = await manager.find(ProjectImageEntity, {
          where: { projectId },
          select: { id: true, sha256: true, location: true },
        });
        for (const row of old) if (row.location === 'media' && row.sha256) replacedFiles.push(row.sha256);
        // Children before parents (arrows bind to tables; messages hang off lifelines).
        for (const entity of [
          ElementEntity,
          SequenceMessageEntity,
          LifelineEntity,
          SequenceDiagramEntity,
          RelationshipEntity,
          TableEntity,
          ProjectImageEntity,
        ]) {
          await manager.delete(entity, { projectId });
        }
        await manager.update(
          Project,
          { id: projectId },
          {
            ...(opts.details ? { name: parsed.name, description: parsed.description, type: parsed.type } : {}),
            homeX: schema.home?.x ?? null,
            homeY: schema.home?.y ?? null,
            homeZoom: schema.home?.zoom ?? null,
          },
        );
        await writeThemesJson(manager, projectId, schema.themes?.length ? JSON.stringify(schema.themes) : null);
        await writeSchemaInto(manager, projectId, schema, { images, keepIds: true, keepImageIds: true });
      })
      .catch(async (err: unknown) => {
        // Nothing was written: drop the files stored for it that nothing else uses.
        await this.images.releaseFiles(images.map((i) => i.sha256).filter((h): h is string => !!h));
        if (/UNIQUE constraint failed|PRIMARY/i.test(String((err as Error)?.message))) {
          throw new ConflictException(
            'Some items in this file already exist in another project on this server, so it cannot be mirrored here.',
          );
        }
        throw err;
      });
    void this.images.releaseFiles(replacedFiles);
    // Child ids that left the project must not keep resolving to it.
    this.accessCache?.invalidateProject(projectId);
    this.graphCache.invalidateProject(projectId);
  }
}
