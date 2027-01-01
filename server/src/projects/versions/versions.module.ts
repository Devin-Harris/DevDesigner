import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ImagesModule } from '../canvas/images/images.module';
import { GraphLoaderModule } from '../common/graph-loader.module';
import { ProjectContentModule } from '../project-file/project-content.module';
import { ProjectVersionEntity, ProjectVersionFileEntity } from './project-version.entity';
import { VersionRecorder } from './version-recorder.service';
import { VersionsController } from './versions.controller';
import { VersionsService } from './versions.service';

/** Version history of projects. */
@Module({
  imports: [
    TypeOrmModule.forFeature([ProjectVersionEntity, ProjectVersionFileEntity]),
    GraphLoaderModule,
    ImagesModule,
    ProjectContentModule,
  ],
  controllers: [VersionsController],
  providers: [VersionsService, VersionRecorder],
})
export class VersionsModule {}
