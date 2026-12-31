import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Deleted projects go to a trash first (projects.deletedAt), and projects keep a version history.
 * Written by hand: the generated version rebuilt the whole projects table to add one column.
 */
export class AddTrashAndVersions1798754035399 implements MigrationInterface {
  name = 'AddTrashAndVersions1798754035399';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "projects" ADD COLUMN "deletedAt" datetime');
    await queryRunner.query(
      'CREATE TABLE "project_versions" ("id" varchar PRIMARY KEY NOT NULL, "projectId" varchar NOT NULL, "kind" varchar(16) NOT NULL, "name" varchar, "revision" integer NOT NULL, "hash" varchar(64) NOT NULL, "content" blob NOT NULL, "contentBytes" integer NOT NULL, "tables" integer NOT NULL DEFAULT (0), "elements" integer NOT NULL DEFAULT (0), "slides" integer NOT NULL DEFAULT (0), "sequences" integer NOT NULL DEFAULT (0), "createdAt" datetime NOT NULL DEFAULT (datetime(\'now\')), CONSTRAINT "FK_e03248bd62e51cc0dcf7c9712d1" FOREIGN KEY ("projectId") REFERENCES "projects" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)',
    );
    await queryRunner.query('CREATE INDEX "idx_project_versions_project_created" ON "project_versions" ("projectId", "createdAt") ');
    await queryRunner.query(
      'CREATE TABLE "project_version_files" ("versionId" varchar NOT NULL, "imageId" varchar NOT NULL, "sha256" varchar(64) NOT NULL, "mimeType" varchar NOT NULL, "byteSize" integer NOT NULL, CONSTRAINT "FK_b6b5c4e82f00e5a5f38b8499b44" FOREIGN KEY ("versionId") REFERENCES "project_versions" ("id") ON DELETE CASCADE ON UPDATE NO ACTION, PRIMARY KEY ("versionId", "imageId"))',
    );
    await queryRunner.query('CREATE INDEX "idx_project_version_files_sha" ON "project_version_files" ("sha256") ');
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "project_version_files"');
    await queryRunner.query('DROP TABLE "project_versions"');
    await queryRunner.query('ALTER TABLE "projects" DROP COLUMN "deletedAt"');
  }
}
