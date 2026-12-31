import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ImagesModule } from '../canvas/images/images.module';
import { GraphLoaderModule } from '../common/graph-loader.module';
import { Project } from './project.entity';
import { ProjectContentModule } from '../project-file/project-content.module';
import { TrashController } from './trash.controller';
import { TrashService } from './trash.service';
import { OutsideEdits } from './outside-edits.service';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { ProjectThemesEntity } from './project-themes.entity';
import { ProjectThemesBackfill } from './project-themes-backfill.service';

/**
 * Projects feature module (BUILD_INSTRUCTIONS.md section 5).
 *
 * Layers (section 7): ProjectsController (routing + DTO validation only) ->
 * ProjectsService (business logic, calls the policy layer once it lands) ->
 * TypeORM repository (data access). Entity and granular DTOs live in this folder.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Project, ProjectThemesEntity]), GraphLoaderModule, ImagesModule, ProjectContentModule],
  // TrashController first: its /projects/trash must not be read as /projects/:projectId.
  controllers: [TrashController, ProjectsController],
  providers: [ProjectsService, TrashService, ProjectThemesBackfill, OutsideEdits],
  exports: [ProjectsService],
})
export class ProjectsModule {}
