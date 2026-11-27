import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import { UsageService } from '../common/usage.service';
import { MediaAsset, Project, Scene, Subtitle, VideoGeneration, VoiceGeneration, WorkflowExecution } from '../entities';
import { StockService } from '../providers/stock.service';
import { TtsService } from '../providers/tts.service';
import { YoutubePublishingService } from '../youtube/publishing';
import { WorkerClient } from '../render/worker.client';
import { ClearanceService } from './clearance.service';
import { PipelineProcessor, QUEUE, type PipelineJob } from './pipeline.processor';
import { ProgressGateway } from './progress.gateway';
import { ScriptService } from './script.service';

it('retries a failed stage without rerunning completed generation stages', async () => {
  const project = { id: 'project', workspaceId: 'workspace', activeJobId: 'job', language: 'English', config: {} };
  const scene = { id: 'scene', narration: 'One sentence' };
  const runner = { query: jest.fn().mockResolvedValue([]), release: jest.fn() };
  const projects = { manager: { connection: { createQueryRunner: () => runner } }, findOne: jest.fn().mockResolvedValue(project), findOneBy: jest.fn().mockResolvedValue(project),
    findOneByOrFail: jest.fn().mockResolvedValue(project), update: jest.fn().mockResolvedValue({ affected: 1 }) };
  const executions = { findOneByOrFail: jest.fn().mockResolvedValue({ log: [{}] }), update: jest.fn().mockResolvedValue({ affected: 1 }) };
  const generate = jest.fn().mockResolvedValue(undefined);
  const synthesize = jest.fn().mockRejectedValueOnce(new Error('Temporary voice provider error')).mockResolvedValue({ id: 'voice' });
  const module = await Test.createTestingModule({ providers: [
    PipelineProcessor,
    { provide: getQueueToken(QUEUE), useValue: {} },
    { provide: getRepositoryToken(Project), useValue: projects },
    { provide: getRepositoryToken(WorkflowExecution), useValue: executions },
    { provide: getRepositoryToken(Scene), useValue: { find: jest.fn().mockResolvedValue([scene]), save: jest.fn() } },
    ...[MediaAsset, Subtitle, VideoGeneration, VoiceGeneration].map((entity) => ({ provide: getRepositoryToken(entity), useValue: {} })),
    ...[StockService, WorkerClient, ClearanceService, YoutubePublishingService].map((provider) => ({ provide: provider, useValue: {} })),
    { provide: ScriptService, useValue: { generate } },
    { provide: TtsService, useValue: { synthesize } },
    { provide: ProgressGateway, useValue: { emit: jest.fn() } },
    { provide: UsageService, useValue: { notify: jest.fn() } },
  ] }).compile();
  try {
    const processor = module.get(PipelineProcessor);
    // BullMQ persists updateData across attempts and also updates the live job object.
    const job = { id: 'job', attemptsMade: 0, opts: { attempts: 2 },
      data: { projectId: project.id, workspaceId: project.workspaceId, steps: ['script', 'voice'], preview: true, executionId: 'execution', projectOptions: { language: 'Hindi', ttsProvider: 'elevenlabs', voiceId: 'TestVoice123' } } as PipelineJob,
      async updateData(data: PipelineJob) { this.data = data; },
    };
    await expect(processor.process(job as unknown as Job<PipelineJob>)).rejects.toThrow('Temporary voice provider error');
    expect(job.data.completedSteps).toEqual(['script']);
    expect(executions.update).toHaveBeenLastCalledWith('execution', expect.objectContaining({ status: 'retrying' }));

    job.attemptsMade = 1;
    await expect(processor.process(job as unknown as Job<PipelineJob>)).resolves.toEqual({ ok: true });
    expect(job.data.completedSteps).toEqual(['script', 'voice']);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ language: 'Hindi' }));
    expect(project.language).toBe('English');
    expect(synthesize).toHaveBeenCalledWith(project.workspaceId, project.id, scene.id, 'elevenlabs', 'TestVoice123', scene.narration, undefined, 'Hindi');
    expect(synthesize).toHaveBeenCalledTimes(2);
    expect(executions.update).toHaveBeenLastCalledWith('execution', expect.objectContaining({ status: 'completed', error: null }));
  } finally {
    await module.close();
  }
});

it('marks the render as failed when the media worker rejects submission', async () => {
  const projects = { findOne: jest.fn().mockResolvedValue({ cancelRequested: false }), update: jest.fn() };
  const scenes = { find: jest.fn().mockResolvedValue([{ duration: 3, transition: 'none' }]) };
  const mediaRows = { findBy: jest.fn().mockResolvedValue([]) };
  const videos = { create: jest.fn(), save: jest.fn().mockResolvedValue({ id: 'render' }), update: jest.fn() };
  const worker = { startRender: jest.fn().mockRejectedValue(new Error('Worker rejected the render')) };
  const clearance = { evaluate: jest.fn().mockResolvedValue({ cleared: true, issues: [] }) };
  const processor = new PipelineProcessor(
    {} as never, projects as never, scenes as never, mediaRows as never, {} as never,
    videos as never, mediaRows as never, {} as never, {} as never, {} as never, {} as never,
    worker as never, clearance as never, { emit: jest.fn() } as never, {} as never, {} as never,
  );
  const project = { id: 'project', workspaceId: 'workspace', activeJobId: 'job', config: {}, aspect: '16:9', resolution: '720p' };

  await expect(processor['stepRender'](project as Project, true)).rejects.toThrow('Worker rejected the render');
  expect(videos.update).toHaveBeenCalledWith('render', { state: 'failed', error: 'Worker rejected the render' });
});
