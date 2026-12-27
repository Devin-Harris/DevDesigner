import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Desktop mirrors written before image ids were kept hold their pictures under ids the
 * server doesn't know, so the editor could not load them. Mark every mirror with images
 * as behind the server: the next sync writes it again, with the server's ids (the files
 * themselves are here already and are not downloaded again). Mirrors with offline edits
 * are left alone, since "both sides changed" would be a conflict; sending those edits
 * brings the two copies in step anyway. No rows on a web server.
 */
export class RefreshSyncMirrors1798412400000 implements MigrationInterface {
  name = 'RefreshSyncMirrors1798412400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "sync_links" SET "mirroredRevision" = -1
       WHERE "localRevisionAtMirror" = (SELECT "revision" FROM "projects" WHERE "projects"."id" = "sync_links"."projectId")
         AND EXISTS (SELECT 1 FROM "project_images" WHERE "project_images"."projectId" = "sync_links"."projectId")`,
    );
  }

  public async down(): Promise<void> {
    // Nothing to undo: the next sync has already rewritten the mirrors.
  }
}
