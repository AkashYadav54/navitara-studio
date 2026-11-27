import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ThumbnailDesigns1795090689795 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query("CREATE TABLE thumbnail_designs (id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name varchar(80) NOT NULL, design jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())");
    await runner.query('CREATE INDEX idx_thumbnail_designs_project ON thumbnail_designs (project_id)');
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE thumbnail_designs');
  }
}
