import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * users.emailVerifiedAt (security round 2, AZ-1 / AZ-2). Accounts created or linked
 * through Google / GitHub only ever stored a provider-verified email, so they start
 * verified.
 */
export class AddEmailVerifiedAt1797178507315 implements MigrationInterface {
  name = 'AddEmailVerifiedAt1797178507315';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "users" ADD COLUMN "emailVerifiedAt" datetime');
    await queryRunner.query(
      `UPDATE "users" SET "emailVerifiedAt" = "createdAt" WHERE "provider" IN ('google', 'github') AND "email" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "users" DROP COLUMN "emailVerifiedAt"');
  }
}
