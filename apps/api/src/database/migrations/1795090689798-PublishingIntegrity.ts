import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PublishingIntegrity1795090689798 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE projects ADD CONSTRAINT uq_projects_workspace_id UNIQUE (workspace_id, id)`);
    await runner.query(`ALTER TABLE youtube_channels ADD CONSTRAINT uq_youtube_channels_workspace_id UNIQUE (workspace_id, id)`);
    await runner.query(`CREATE INDEX idx_posts_workspace_project ON scheduled_posts (workspace_id, project_id)`);
    await runner.query(`CREATE INDEX idx_posts_workspace_channel ON scheduled_posts (workspace_id, channel_id) WHERE channel_id IS NOT NULL`);
    await runner.query(`ALTER TABLE scheduled_posts
      ADD CONSTRAINT fk_posts_workspace_project FOREIGN KEY (workspace_id, project_id)
        REFERENCES projects (workspace_id, id) ON DELETE CASCADE,
      ADD CONSTRAINT fk_posts_workspace_channel FOREIGN KEY (workspace_id, channel_id)
        REFERENCES youtube_channels (workspace_id, id) ON DELETE SET NULL (channel_id)`);
    await runner.query(`ALTER TABLE automation_workflows ADD CONSTRAINT fk_workflows_workspace
      FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE automation_workflows DROP CONSTRAINT fk_workflows_workspace`);
    await runner.query(`ALTER TABLE scheduled_posts DROP CONSTRAINT fk_posts_workspace_channel, DROP CONSTRAINT fk_posts_workspace_project`);
    await runner.query(`DROP INDEX idx_posts_workspace_channel, idx_posts_workspace_project`);
    await runner.query(`ALTER TABLE youtube_channels DROP CONSTRAINT uq_youtube_channels_workspace_id`);
    await runner.query(`ALTER TABLE projects DROP CONSTRAINT uq_projects_workspace_id`);
  }
}
