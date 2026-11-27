import { randomUUID } from 'node:crypto';
import { AppDataSource } from './data-source';
import { UsageService } from '../common/usage.service';
import { ApiCredential, AuditLog, Notification, Project, ThumbnailDesign, UsageRecord, User, VideoGeneration, Workspace } from '../entities';
import { PipelineCoordinator } from '../pipeline/pipeline-coordinator';
import { ProviderError } from '../providers/errors';

const postgres = process.env.RUN_DATABASE_TESTS === '1' ? describe : describe.skip;
postgres('PostgreSQL release checks', () => {
  let owner: User;
  let workspace: Workspace;
  const users = () => AppDataSource.getRepository(User);
  const workspaces = () => AppDataSource.getRepository(Workspace);
  const projects = () => AppDataSource.getRepository(Project);
  const ledger = () => AppDataSource.getRepository(UsageRecord);
  const newProject = (title: string) => projects().save(projects().create({
    workspaceId: workspace.id, createdBy: owner.id, title, topic: 'Database verification',
  }));

  beforeAll(async () => { await AppDataSource.initialize(); });
  beforeEach(async () => {
    owner = await users().save(users().create({ name: 'Database QA', email: randomUUID() + '@test.dev', passwordHash: 'disabled-test-account' }));
    workspace = await workspaces().save(workspaces().create({
      name: 'Database QA', ownerId: owner.id, settings: { monthlyBudgetCredits: 10, dailyGenerationLimit: 1 },
    }));
  });
  afterEach(async () => {
    if (workspace?.id) {
      await ledger().delete({ workspaceId: workspace.id });
      await workspaces().delete(workspace.id);
    }
    if (owner?.id) await users().delete(owner.id);
  });
  afterAll(async () => { if (AppDataSource.isInitialized) await AppDataSource.destroy(); });

  it('verifies the required tables, indexes, credential uniqueness, and thumbnail cascade', async () => {
    expect(await AppDataSource.showMigrations()).toBe(false);
    const tables = [
      'users', 'workspaces', 'projects', 'video_scripts', 'scenes', 'media_assets', 'voice_generations',
      'video_generations', 'subtitles', 'thumbnails', 'youtube_channels', 'scheduled_posts',
      'automation_workflows', 'workflow_executions', 'api_credentials', 'usage_records', 'notifications', 'audit_logs',
    ];
    const columns: { table_name: string; column_name: string; data_type: string }[] = await AppDataSource.query(
      "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ANY($1) AND column_name IN ('id', 'created_at', 'updated_at')",
      [tables],
    );
    const types = new Map(columns.map(({ table_name, column_name, data_type }) => [table_name + '.' + column_name, data_type]));
    for (const table of tables) {
      expect(types.get(table + '.id')).toBe('uuid');
      expect(types.get(table + '.created_at')).toBe('timestamp with time zone');
      expect(types.get(table + '.updated_at')).toBe('timestamp with time zone');
    }
    const indexes: { indexname: string }[] = await AppDataSource.query(
      "SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ANY($1)",
      [['idx_projects_active_final_render', 'idx_final_exports_project_created', 'idx_usage_workspace_month']],
    );
    expect(indexes).toHaveLength(3);
    const credentials = AppDataSource.getRepository(ApiCredential);
    const key = { workspaceId: workspace.id, provider: 'gemini', encrypted: 'fixture', last4: 'test' };
    await credentials.insert(key);
    await expect(credentials.insert(key)).rejects.toMatchObject({ code: '23505' });
    const project = await newProject('Cascade fixture');
    const designs = AppDataSource.getRepository(ThumbnailDesign);
    const design = await designs.save(designs.create({
      projectId: project.id, name: 'Fixture', design: { theme: 'Night', backgroundAssetId: null, layers: [] },
    }));
    await projects().delete(project.id);
    await expect(designs.findOneBy({ id: design.id })).resolves.toBeNull();
  });

  it('reserves paid credits across concurrent requests and releases definite rejections', async () => {
    const usage = new UsageService(ledger(), AppDataSource.getRepository(AuditLog), AppDataSource.getRepository(Notification));
    const operation = jest.fn(async () => 'ok');
    const requests = await Promise.allSettled(Array.from({ length: 2 }, () =>
      usage.withCredits(workspace.id, 'elevenlabs', 'tts', 6, 'characters', 6, operation)));
    expect(requests.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(operation).toHaveBeenCalledTimes(1);

    await expect(usage.withCredits(workspace.id, 'elevenlabs', 'tts', 4, 'characters', 4, async () => {
      throw new ProviderError('elevenlabs', 'invalid_credentials', 'Fixture rejection');
    })).rejects.toBeInstanceOf(ProviderError);
    await expect(usage.withCredits(workspace.id, 'elevenlabs', 'tts', 4, 'characters', 4, operation)).resolves.toBe('ok');
    await expect(usage.monthlyCredits(workspace.id)).resolves.toEqual({ credits: 10, units: 10 });
  });

  it('keeps an estimated charge when a timed-out provider may have accepted the request', async () => {
    const usage = new UsageService(ledger(), AppDataSource.getRepository(AuditLog), AppDataSource.getRepository(Notification));
    await expect(usage.withCredits(workspace.id, 'elevenlabs', 'tts', 6, 'characters', 6, async () => {
      throw new ProviderError('elevenlabs', 'unavailable', 'Fixture timeout');
    })).rejects.toBeInstanceOf(ProviderError);
    const charge = await ledger().findOneByOrFail({ workspaceId: workspace.id });
    expect(charge.meta.charge).toBe('unconfirmed');
    const next = jest.fn();
    await expect(usage.withCredits(workspace.id, 'elevenlabs', 'tts', 5, 'characters', 5, next)).rejects.toThrow();
    expect(next).not.toHaveBeenCalled();
  });

  it('enforces a workflow budget independently and still applies the workspace cap', async () => {
    const usage = new UsageService(ledger(), AppDataSource.getRepository(AuditLog), AppDataSource.getRepository(Notification));
    const callback = jest.fn(async () => 'ok');
    const spend = (id: string, limit: number, credits: number) => usage.withWorkflowBudget({ id, limit }, () =>
      usage.withCredits(workspace.id, 'elevenlabs', 'tts', credits, 'characters', credits, callback));
    const sameWorkflow = await Promise.allSettled([spend('first', 5, 4), spend('first', 5, 4)]);
    expect(sameWorkflow.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(spend('second', 8, 6)).resolves.toBe('ok');
    await expect(spend('third', 8, 1)).rejects.toBeInstanceOf(ProviderError);
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it('admits only one concurrent final export and counts its active job and render row once', async () => {
    const candidates = await Promise.all([newProject('Project A'), newProject('Project B')]);
    const queue = { add: jest.fn().mockResolvedValue({}) };
    const coordinator = new PipelineCoordinator(projects(), queue as never, {} as never);
    const ctx = { workspaceId: workspace.id, role: 'owner' as const, user: { id: owner.id, email: owner.email } };
    const results = await Promise.allSettled(candidates.map((project) => coordinator.run(ctx, project, { steps: ['render'] })));
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(queue.add).toHaveBeenCalledTimes(1);
    const active = await projects().findOneByOrFail({ workspaceId: workspace.id, activeFinalRender: true });
    const videos = AppDataSource.getRepository(VideoGeneration);
    await videos.save(videos.create({ projectId: active.id, pipelineJobId: active.activeJobId, preview: false }));
    await workspaces().save({ ...workspace, settings: { dailyGenerationLimit: 2 } });
    const other = candidates.find(({ id }) => id !== active.id)!;
    await expect(coordinator.run(ctx, other, { steps: ['render'] })).resolves.toHaveProperty('jobId');
    const preview = await newProject('Preview fixture');
    await expect(coordinator.run(ctx, preview, { steps: ['render'], preview: true })).resolves.toHaveProperty('jobId');
  });
});
