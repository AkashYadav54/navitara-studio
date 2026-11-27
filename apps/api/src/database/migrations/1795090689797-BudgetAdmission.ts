import { MigrationInterface, QueryRunner } from 'typeorm';

export class BudgetAdmission1795090689797 implements MigrationInterface {
  async up(query: QueryRunner) {
    await query.query('ALTER TABLE projects ADD COLUMN active_final_render boolean NOT NULL DEFAULT false');
    await query.query('ALTER TABLE video_generations ADD COLUMN pipeline_job_id uuid');
    await query.query('CREATE INDEX idx_projects_active_final_render ON projects (workspace_id) WHERE active_final_render AND active_job_id IS NOT NULL');
    await query.query('CREATE INDEX idx_final_exports_project_created ON video_generations (project_id, created_at) WHERE NOT preview');
    await query.query('CREATE INDEX idx_usage_workspace_month ON usage_records (workspace_id, created_at) WHERE NOT cached');
  }

  async down(query: QueryRunner) {
    await query.query('DROP INDEX idx_usage_workspace_month');
    await query.query('DROP INDEX idx_final_exports_project_created');
    await query.query('DROP INDEX idx_projects_active_final_render');
    await query.query('ALTER TABLE video_generations DROP COLUMN pipeline_job_id');
    await query.query('ALTER TABLE projects DROP COLUMN active_final_render');
  }
}
