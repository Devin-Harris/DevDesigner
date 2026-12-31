import { MigrationInterface, QueryRunner } from 'typeorm';

const TABLES = [
  'projects',
  'tables',
  'columns',
  'indexes',
  'relationships',
  'elements',
  'sequence_diagrams',
  'lifelines',
  'sequence_messages',
  'project_themes',
];

/**
 * Edits made with something other than the app (HeidiSQL, psql) raise the project's revision,
 * so nobody is served an old copy, and tell the app, which shows them to whoever has the
 * project open (OutsideEdits). The app's own writes are left alone: it names its connections.
 */
export class NoticeOutsideEdits1798700001000 implements MigrationInterface {
  name = 'NoticeOutsideEdits1798700001000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION dd_outside_edit() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        changed jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
        project text;
      BEGIN
        project := CASE
          WHEN TG_TABLE_NAME = 'projects' THEN changed->>'id'
          WHEN TG_TABLE_NAME IN ('columns', 'indexes') THEN
            (SELECT t."projectId" FROM tables t WHERE t.id = changed->>'tableId')
          ELSE changed->>'projectId'
        END;
        IF project IS NOT NULL THEN
          UPDATE projects SET revision = revision + 1, "updatedAt" = now() WHERE id = project;
          PERFORM pg_notify('devdesigner_outside_edit', project);
        END IF;
        RETURN NULL;
      END $$`);
    for (const table of TABLES) {
      // The depth leaves out rows that go with a deleted parent, and the update above.
      await queryRunner.query(`
        CREATE TRIGGER dd_outside_edit AFTER INSERT OR UPDATE OR DELETE ON "${table}" FOR EACH ROW
        WHEN (current_setting('application_name') <> 'devdesigner' AND pg_trigger_depth() = 0)
        EXECUTE FUNCTION dd_outside_edit()`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP FUNCTION dd_outside_edit() CASCADE');
  }
}
