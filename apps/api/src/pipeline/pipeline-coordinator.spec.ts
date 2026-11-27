import { PipelineCoordinator } from './pipeline-coordinator';
import type { Project } from '../entities';

const ctx = { workspaceId: 'workspace' } as Parameters<PipelineCoordinator['run']>[0];

function setup() {
  const project = {
    id: 'project', workspaceId: 'workspace', status: 'pending',
    activeJobId: 'old-job', updatedAt: new Date(Date.now() - 120_000),
  } as Project;
  const update = jest.fn().mockResolvedValue({ affected: 1 });
  const manager = { findOneOrFail: jest.fn().mockResolvedValue({ settings: {} }), update, query: jest.fn().mockResolvedValueOnce([{ acquired: true }]).mockResolvedValue([]) };
  const projects = { update, manager: { transaction: async (run: (m: typeof manager) => Promise<void>) => run(manager) } };
  const queue = { getJob: jest.fn().mockResolvedValue(undefined), add: jest.fn().mockResolvedValue({}) };
  const worker = { status: jest.fn() };
  return { project, queue, update, manager, worker, coordinator: new PipelineCoordinator(projects as never, queue as never, worker as never) };
}

it('releases a stale missing claim and admits only the requested replacement', async () => {
  const { project, queue, update, coordinator } = setup();
  const result = await coordinator.run(ctx, project, { steps: ['render'], preview: true });
  expect(update).toHaveBeenNthCalledWith(1, expect.any(Function), expect.objectContaining({
    id: 'project', workspaceId: 'workspace', status: 'pending', activeJobId: 'old-job',
  }), expect.objectContaining({ activeJobId: null, status: 'failed' }));
  expect(queue.add).toHaveBeenCalledTimes(1);
  expect(queue.add).toHaveBeenCalledWith('run', expect.objectContaining({ steps: ['render'] }), expect.objectContaining({ jobId: result.jobId }));
  expect(result.jobId).not.toBe('old-job');
});

it.each(['found', 'unreachable', 'changed', 'recent', 'owned', 'rendering'])('preserves the claim when the job is %s', async (state) => {
  const { project, queue, update, manager, coordinator } = setup();
  if (state === 'found') queue.getJob.mockResolvedValue({ id: 'old-job' });
  if (state === 'unreachable') queue.getJob.mockRejectedValue(new Error('Redis unavailable'));
  if (state === 'changed') update.mockResolvedValue({ affected: 0 });
  if (state === 'recent') project.updatedAt = new Date();
  if (state === 'owned' || state === 'rendering') project.status = 'generating_voiceover';
  if (state === 'owned') manager.query.mockReset().mockResolvedValueOnce([{ acquired: false }]);
  if (state === 'rendering') manager.query.mockResolvedValueOnce([{ rendering: 1 }]);
  await expect(coordinator.run(ctx, project, {})).rejects.toThrow('A job is already running');
  expect(queue.add).not.toHaveBeenCalled();
  if (state !== 'changed') expect(update).not.toHaveBeenCalled();
});

it('releases abandoned active work when no worker or FFmpeg render owns it', async () => {
  const { project, queue, coordinator } = setup();
  project.status = 'generating_voiceover';
  await expect(coordinator.releaseMissingJob(project)).resolves.toBe(true);
  expect(queue.add).not.toHaveBeenCalled();
});

it.each(['failed', 'cancelled', 'running', 'unknown'])('only releases a tracked render with confirmed terminal status: %s', async (state) => {
  const { project, queue, update, manager, worker, coordinator } = setup();
  project.status = 'rendering_video';
  manager.query.mockResolvedValueOnce([{ id: 'render', worker_job_id: 'worker-job' }]);
  if (state === 'unknown') worker.status.mockRejectedValue(new Error('unreachable'));
  else worker.status.mockResolvedValue({ state });
  const terminal = state === 'failed' || state === 'cancelled';
  await expect(coordinator.releaseMissingJob(project)).resolves.toBe(terminal);
  expect(queue.add).not.toHaveBeenCalled();
  if (terminal) expect(update).toHaveBeenCalledWith(expect.any(Function), 'render', expect.objectContaining({ state }));
  else expect(update).not.toHaveBeenCalled();
});

it('recovers the existing MP4 instead of queueing another render', async () => {
  const { project, queue, update, manager, worker, coordinator } = setup();
  project.status = 'rendering_video';
  manager.query.mockResolvedValueOnce([{ id: 'render', worker_job_id: 'worker-job' }]);
  worker.status.mockResolvedValue({ state: 'completed', result: {
    output: 'renders/project/render.mp4', thumbnail: null, width: 1280, height: 720, duration: 5, size_bytes: 42,
  } });
  const stat = jest.spyOn(require('node:fs/promises'), 'stat').mockResolvedValue({ isFile: () => true, size: 42 });
  const persist = jest.spyOn(require('../common/storage'), 'persistExistingFile').mockResolvedValue(undefined);
  try {
    await expect(coordinator.releaseMissingJob(project)).resolves.toBe(true);
    expect(persist).toHaveBeenCalledWith('renders/project/render.mp4');
    expect(update).toHaveBeenCalledWith(expect.any(Function), 'render', expect.objectContaining({ state: 'completed', sizeBytes: '42' }));
    expect(queue.add).not.toHaveBeenCalled();
  } finally {
    stat.mockRestore();
    persist.mockRestore();
  }
});
