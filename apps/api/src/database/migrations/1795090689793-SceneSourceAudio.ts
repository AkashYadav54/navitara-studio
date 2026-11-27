import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SceneSourceAudio1795090689793 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE "scenes" ADD COLUMN "source_audio" boolean NOT NULL DEFAULT false');
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE "scenes" DROP COLUMN "source_audio"');
  }
}
