import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { In, LessThan, Not, Repository } from 'typeorm';
import type { Ctx } from '../common/auth.guard';
import { Project, VideoGeneration, Workspace } from '../entities';
import { WorkerClient } from '../render/worker.client';
import { persistExistingFile, storagePath } from '../common/storage';
import { type PipelineJob, QUEUE } from './pipeline.processor';

export const ACTIVE = ['pending', 'generating_script', 'generating_voiceover', 'downloading_assets', 'processing_subtitles', 'rendering_video'];

@Injectable()
export class PipelineCoordinator {
  constructor(
    @InjectRepository(Project) private projects: Repository<Project>,
    @InjectQueue(QUEUE) private queue: Queue<PipelineJob>,
    private worker: WorkerClient,
  ) {}

  async run(ctx: Ctx, p: Project, dto: { steps?: PipelineJob['steps']; preview?: boolean; attempts?: number; publication?: PipelineJob['publication']; projectOptions?: PipelineJob['projectOptions']; workflowBudget?: PipelineJob['workflowBudget'] }, executionId?: string) {
    const id = p.id;
    if (ACTIVE.includes(p.status)) {
      const recovered = await this.releaseMissingJob(p);
      if (!recovered) throw new BadRequestException('A job is already running for this project.');
    }
    const steps = dto.steps?.length ? dto.steps : (['script', 'voice', 'assets', 'render'] as const).slice();
    const jobId = randomUUID();
    const activeFinalRender = !dto.preview && steps.includes('render');
    await this.projects.manager.transaction(async (manager) => {
      const workspace = await manager.findOneOrFail(Workspace, {
        where: { id: ctx.workspaceId }, lock: { mode: 'pessimistic_write' },
      });
      const daily = Number(workspace.settings?.dailyGenerationLimit ?? 0);
      if (daily > 0 && activeFinalRender) {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        // A single snapshot counts queued jobs and render rows once, even during their handoff.
        const [{ used }] = await manager.query<{ used: number }[]>(`
          SELECT COUNT(*)::int AS used FROM (
            SELECT COALESCE(video.pipeline_job_id, video.id)::text AS job
            FROM video_generations video JOIN projects project ON project.id = video.project_id
            WHERE project.workspace_id = $1 AND NOT video.preview AND video.created_at >= $2
            UNION
            SELECT project.active_job_id FROM projects project
            WHERE project.workspace_id = $1 AND project.active_final_render AND project.active_job_id IS NOT NULL
          ) AS admissions
        `, [ctx.workspaceId, start]);
        if (used >= daily) throw new BadRequestException(`Daily generation limit reached (${used}/${daily}). Raise it in Settings.`);
      }
      const claim = await manager.update(Project,
        { id, workspaceId: ctx.workspaceId, status: Not(In(ACTIVE)) },
        { status: 'pending', progress: 0, statusMessage: 'Queued', error: null, activeJobId: jobId, activeFinalRender, cancelRequested: false },
      );
      if (!claim.affected) throw new BadRequestException('A job is already running for this project.');
      if (executionId) {
        await manager.query(
          "UPDATE workflow_executions SET log = jsonb_set(log, '{0,jobId}', to_jsonb($2::text)) WHERE id = $1 AND status = 'pending'",
          [executionId, jobId],
        );
      }
    });
    try {
      await this.queue.add('run', { projectId: id, workspaceId: ctx.workspaceId, steps, preview: !!dto.preview, executionId, publication: dto.publication, projectOptions: dto.projectOptions, workflowBudget: dto.workflowBudget }, {
        jobId, attempts: dto.attempts ?? 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: 200, removeOnFail: 200,
      });
    } catch (error) {
      const queued = await this.queue.getJob(jobId).catch(() => null);
      if (queued) return { jobId };
      if (queued === undefined) {
        await this.projects.update({ id, activeJobId: jobId, status: 'pending' }, {
          status: 'failed', activeJobId: null, activeFinalRender: false, error: 'Could not queue this job.', statusMessage: 'Queue unavailable', cancelRequested: false,
        });
      }
      throw error;
    }
    return { jobId };
  }

  async releaseMissingJob(project: Project): Promise<boolean> {
    const cutoff = new Date(Date.now() - 60_000);
    if (!ACTIVE.includes(project.status) || !project.activeJobId || project.updatedAt >= cutoff) return false;

    // A Redis error is ambiguous. Only a successful lookup returning no job can release the claim.
    const job = await this.queue.getJob(project.activeJobId).catch(() => null);
    if (job !== undefined) return false;

    return this.projects.manager.transaction(async (manager) => {
      const [{ acquired }] = await manager.query(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', [project.activeJobId],
      );
      if (!acquired) return false;
      const renders: { id: string; worker_job_id: string | null }[] = await manager.query(
        "SELECT id, worker_job_id FROM video_generations WHERE project_id = $1 AND pipeline_job_id = $2 AND state = 'rendering' LIMIT 2",
        [project.id, project.activeJobId],
      );
      if (renders.length > 1) return false;
      const [render] = renders;
      let recoveredVideo: string | undefined;
      let terminal: 'failed' | 'cancelled' | undefined;
      let output: { path: string; thumbPath: string | null; duration: number; sizeBytes: string; resolution: string } | undefined;
      if (render) {
        if (!render.worker_job_id) return false;
        const state = await this.worker.status(render.worker_job_id).catch(() => undefined);
        if (state?.state === 'failed' || state?.state === 'cancelled') terminal = state.state;
        else if (state?.state === 'completed') {
          const result = state.result;
          const prefix = `renders/${project.id}/${render.id}`;
          if (result?.output !== prefix + '.mp4' || (result.thumbnail && result.thumbnail !== prefix + '.jpg') ||
              ![result.duration, result.width, result.height, result.size_bytes].every((n) => Number.isFinite(n) && n > 0)) return false;
          const local = await stat(storagePath(result.output)).catch(() => undefined);
          if (!local?.isFile() || local.size !== result.size_bytes) return false;
          if (result.thumbnail && !(await stat(storagePath(result.thumbnail)).catch(() => undefined))?.isFile()) return false;
          await persistExistingFile(result.output);
          if (result.thumbnail) await persistExistingFile(result.thumbnail);
          recoveredVideo = render.id;
          output = { path: result.output, thumbPath: result.thumbnail ?? null, duration: result.duration,
            sizeBytes: String(result.size_bytes), resolution: `${result.width}x${result.height}` };
        } else return false;
      }
      const result = await manager.update(Project, {
        id: project.id, workspaceId: project.workspaceId, activeJobId: project.activeJobId,
        status: project.status, updatedAt: LessThan(cutoff),
      }, {
        status: recoveredVideo ? 'completed' : terminal ?? 'failed',
        ...(recoveredVideo ? { progress: 1 } : {}),
        activeJobId: null, activeFinalRender: false, cancelRequested: false,
        statusMessage: recoveredVideo ? 'Recovered render' : 'Queue entry missing',
        error: recoveredVideo ? null : 'The previous job was missing from Redis. Review existing outputs before retrying.',
      });
      if (!result.affected) return false;
      if (render) {
        await manager.update(VideoGeneration, render.id, output ? { ...output, state: 'completed', error: null }
          : { state: terminal, error: terminal === 'failed' ? 'The media worker reported a failed render.' : null });
      }
      await manager.query(`
        UPDATE workflow_executions e
        SET status = 'failed',
            error = CASE WHEN $4::text IS NULL THEN 'The previous job was missing from Redis.'
              ELSE 'The render was recovered. The remaining workflow stages did not resume.' END,
            log = CASE WHEN $4::text IS NULL THEN e.log
              ELSE jsonb_set(e.log, '{0,artifacts}', coalesce(e.log #> '{0,artifacts}', '{}'::jsonb) || jsonb_build_object('videoId', $4::text)) END,
            updated_at = now()
        FROM automation_workflows w
        WHERE e.workflow_id = w.id AND w.workspace_id = $1 AND e.status IN ('pending', 'running', 'retrying')
          AND e.log #>> '{0,projectId}' = $2 AND e.log #>> '{0,jobId}' = $3
      `, [project.workspaceId, project.id, project.activeJobId, recoveredVideo ?? null]);
      return true;
    });
  }

}
