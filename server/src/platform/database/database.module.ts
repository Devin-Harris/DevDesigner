import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { DataSourceOptions } from 'typeorm';
import { adoptSynchronizedDatabase } from './adopt-synchronized-database';
import { fillFromSqlite } from './copy-database';
import { createDataSource } from './create-data-source';
import { buildDataSourceOptions } from './data-source';

/**
 * Wires TypeORM to the application database. Feature modules register
 * their own entities via TypeOrmModule.forFeature([...]).
 */
@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        buildDataSourceOptions({
          DATABASE_PATH: config.get<string>('DATABASE_PATH', 'devdesigner.sqlite'),
          // Synchronize (default) or migrations: see docs/database-migrations.md.
          DATABASE_SYNCHRONIZE: config.get<string>('DATABASE_SYNCHRONIZE', 'true'),
          DATABASE_MIGRATIONS_RUN: config.get<string>('DATABASE_MIGRATIONS_RUN', 'false'),
          DATABASE_URL: config.get<string>('DATABASE_URL', ''),
          DATABASE_SSL: config.get<string>('DATABASE_SSL', 'false'),
          DATABASE_POOL_SIZE: String(config.get<number>('DATABASE_POOL_SIZE', 10)),
          SLOW_QUERY_MS: String(config.get<number>('SLOW_QUERY_MS', 200)),
        } as NodeJS.ProcessEnv),
      // With migrations on, a database created by synchronize is adopted first (its
      // migrations recorded as applied) so the baseline never re-creates existing tables.
      dataSourceFactory: async (options?: DataSourceOptions) => {
        if (!options) throw new Error('No data source options');
        const dataSource = createDataSource({ ...options, migrationsRun: false });
        await dataSource.initialize();
        if (options.migrationsRun) {
          if (options.type !== 'postgres') await adoptSynchronizedDatabase(dataSource);
          await dataSource.runMigrations({ transaction: 'each' });
          // The ConfigModule has put .env into process.env by now.
          const { DATABASE_PATH = 'devdesigner.sqlite', DATABASE_COPY_FROM = '' } = process.env;
          const logger = new Logger('Database');
          await fillFromSqlite(dataSource, { DATABASE_PATH, DATABASE_COPY_FROM }, (line) => logger.log(line));
        }
        return dataSource;
      },
    }),
  ],
})
export class DatabaseModule {}
