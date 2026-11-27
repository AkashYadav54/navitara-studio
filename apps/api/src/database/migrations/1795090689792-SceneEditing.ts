import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SceneEditing1795090689792 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE "scenes" ADD COLUMN "media_in" double precision NOT NULL DEFAULT 0, ADD COLUMN "narration_volume" double precision NOT NULL DEFAULT 1');
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE "scenes" DROP COLUMN "narration_volume", DROP COLUMN "media_in"');
  }
}
