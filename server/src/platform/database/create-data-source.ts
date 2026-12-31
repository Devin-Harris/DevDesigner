import { DataSource, type DataSourceOptions } from 'typeorm';
import { PostgresDataSource } from './postgres';

/** The data source for these options (see `buildDataSourceOptions`). */
export function createDataSource(options: DataSourceOptions): DataSource {
  return options.type === 'postgres' ? new PostgresDataSource(options) : new DataSource(options);
}

export function isPostgres(dataSource: DataSource): boolean {
  return dataSource.options.type === 'postgres';
}
