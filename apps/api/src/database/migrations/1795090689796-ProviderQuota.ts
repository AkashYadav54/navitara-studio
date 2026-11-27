import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProviderQuota1795090689796 implements MigrationInterface {
  async up(query: QueryRunner) {
    await query.query('ALTER TABLE api_credentials ADD COLUMN quota jsonb');
  }

  async down(query: QueryRunner) {
    await query.query('ALTER TABLE api_credentials DROP COLUMN quota');
  }
}
