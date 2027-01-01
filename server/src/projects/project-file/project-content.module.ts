import { Module } from '@nestjs/common';
import { ImagesModule } from '../canvas/images/images.module';
import { ProjectContentService } from './project-content.service';

@Module({ imports: [ImagesModule], providers: [ProjectContentService], exports: [ProjectContentService] })
export class ProjectContentModule {}
