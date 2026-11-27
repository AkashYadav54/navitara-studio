import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CaptionWords1795090689794 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query("ALTER TABLE scenes ADD COLUMN caption_words jsonb NOT NULL DEFAULT '[]'::jsonb");
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE "scenes" DROP COLUMN "caption_words"');
  }
}
