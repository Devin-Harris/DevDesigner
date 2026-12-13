import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { moveLegacyThemes } from './project-themes';

/** On boot, moves theme libraries out of `projects.themesJson` (perf round 2, PS-2). */
@Injectable()
export class ProjectThemesBackfill implements OnModuleInit {
  private readonly logger = new Logger(ProjectThemesBackfill.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async onModuleInit(): Promise<void> {
    try {
      const moved = await moveLegacyThemes(this.dataSource.manager);
      if (moved) this.logger.log(`Moved ${moved} project theme libraries to project_themes.`);
    } catch (err) {
      // Reads still fall back to the old column, so nothing is lost; retried next boot.
      this.logger.warn(`Could not move project themes: ${(err as Error).message}`);
    }
  }
}
