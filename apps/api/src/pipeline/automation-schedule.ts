import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Job, Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { Repository } from 'typeorm';
import type { Ctx } from '../common/auth.guard';
import { AutomationWorkflow, Project, ROLE_RANK, WorkflowExecution, WorkspaceMember } from '../entities';
import { WorkflowRuns } from './workflow-runs';

export const SCHEDULE_QUEUE = 'automation-schedule';
export type Repeat = 'once' | 'daily' | 'weekly';
const intervals = { daily: 86_400_000, weekly: 604_800_000 };
type ScheduledJob = { workflowId: string; workspaceId: string; userId: string; projectId: string; runAt: string; repeat?: Repeat };

@Injectable()
export class AutomationSchedule {
  constructor(
    @InjectQueue(SCHEDULE_QUEUE) private queue: Queue<ScheduledJob>,
    @InjectRepository(AutomationWorkflow) private workflows: Repository<AutomationWorkflow>,
  ) {}

  async set(ctx: Ctx, id: string, projectId: string, runAt: Date, repeat: Repeat = 'once') {
    if (!(+runAt >= Date.now() + 5000) || +runAt > Date.now() + 366 * 86400_000) {
      throw new BadRequestException('Choose a time between five seconds and one year from now.');
    }
    return this.workflows.manager.transaction(async (manager) => {
      const workflow = await manager.findOne(AutomationWorkflow, { where: { id, workspaceId: ctx.workspaceId }, lock: { mode: 'pessimistic_write' } });
      if (!workflow) throw new NotFoundException('Workflow not found');
      const project = await manager.findOneBy(Project, { id: projectId, workspaceId: ctx.workspaceId });
      if (!project) throw new NotFoundException('Project not found');
      const jobId = randomUUID();
      const data = { workflowId: id, workspaceId: ctx.workspaceId, userId: ctx.user.id, projectId, runAt: runAt.toISOString(), repeat };
      await this.queue.add('run', data, { jobId, delay: Math.max(+runAt - Date.now(), 0), attempts: 3, backoff: { type: 'fixed', delay: 3000 }, removeOnComplete: 200, removeOnFail: 200 });
      workflow.settings = { ...workflow.settings, schedule: { jobId, projectId, runAt: data.runAt, repeat } };
      workflow.enabled = true;
      return manager.save(AutomationWorkflow, workflow);
    });
  }

  async cancel(ctx: Ctx, id: string) {
    return this.workflows.manager.transaction(async (manager) => {
      const workflow = await manager.findOne(AutomationWorkflow, { where: { id, workspaceId: ctx.workspaceId }, lock: { mode: 'pessimistic_write' } });
      if (!workflow) throw new NotFoundException('Workflow not found');
      workflow.enabled = false;
      workflow.settings = { ...workflow.settings, schedule: null };
      return manager.save(AutomationWorkflow, workflow);
    });
  }
}

@Processor(SCHEDULE_QUEUE, { concurrency: 1 })
export class ScheduleProcessor extends WorkerHost {
  constructor(
    @InjectQueue(SCHEDULE_QUEUE) private queue: Queue<ScheduledJob>,
    @InjectRepository(AutomationWorkflow) private workflows: Repository<AutomationWorkflow>,
    @InjectRepository(WorkspaceMember) private members: Repository<WorkspaceMember>,
    @InjectRepository(WorkflowExecution) private executions: Repository<WorkflowExecution>,
    private runs: WorkflowRuns,
  ) { super(); }

  async process(job: Job<ScheduledJob>) {
    const { workflowId, workspaceId, userId, projectId, runAt } = job.data;
    const claimed = await this.workflows.manager.transaction(async (manager) => {
      const workflow = await manager.findOne(AutomationWorkflow, { where: { id: workflowId, workspaceId }, lock: { mode: 'pessimistic_write' } });
      if (!workflow?.enabled || workflow.settings.schedule?.jobId !== job.id) return null;
      const repeat = job.data.repeat;
      let nextSchedule = null;
      if (repeat === 'daily' || repeat === 'weekly') {
        const step = intervals[repeat];
        const previous = Date.parse(runAt);
        const now = Date.now();
        const next = previous + Math.max(1, Math.floor((now - previous) / step) + 1) * step;
        const nextId = randomUUID();
        const nextRunAt = new Date(next).toISOString();
        await this.queue.add('run', { ...job.data, runAt: nextRunAt }, {
          jobId: nextId, delay: Math.max(0, next - Date.now()), attempts: 3,
          backoff: { type: 'fixed', delay: 3000 }, removeOnComplete: 200, removeOnFail: 200,
        });
        nextSchedule = { jobId: nextId, projectId, runAt: nextRunAt, repeat };
      }
      workflow.enabled = !!nextSchedule;
      workflow.settings = { ...workflow.settings, schedule: nextSchedule };
      return manager.save(AutomationWorkflow, workflow);
    });
    if (!claimed) return { skipped: true };
    const member = await this.members.findOneBy({ workspaceId, userId });
    if (!member || ROLE_RANK[member.role] < ROLE_RANK.editor) {
      await this.executions.save(this.executions.create({
        workflowId, status: 'failed', error: 'Scheduled actor no longer has permission to run this workflow.',
        log: [{ projectId, trigger: 'scheduled', runAt }],
      }));
      return { skipped: true };
    }
    const project = await this.workflows.manager.findOneBy(Project, { id: projectId, workspaceId });
    if (!project) {
      await this.executions.save(this.executions.create({
        workflowId, status: 'failed', error: 'Scheduled project no longer exists.', log: [{ projectId, trigger: 'scheduled', runAt }],
      }));
      return { skipped: true };
    }
    return this.runs.run({ workspaceId, role: member.role, user: { id: userId, email: '' } }, claimed, projectId, 'scheduled');
  }
}
