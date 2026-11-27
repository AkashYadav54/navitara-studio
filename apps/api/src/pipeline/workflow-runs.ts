import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import type { Ctx } from '../common/auth.guard';
import { redact } from '../common/crypto';
import { AutomationWorkflow, Project, WorkflowExecution, YoutubeChannel } from '../entities';
import { PipelineCoordinator } from './pipeline-coordinator';
import { readSavedWorkflow, readWorkflowProjectOptions, workflowPolicy } from './workflow-graph';

@Injectable()
export class WorkflowRuns {
  constructor(
    @InjectRepository(Project) private projects: Repository<Project>,
    @InjectRepository(WorkflowExecution) private executions: Repository<WorkflowExecution>,
    @InjectRepository(YoutubeChannel) private channels: Repository<YoutubeChannel>,
    private pipeline: PipelineCoordinator,
  ) {}

  async run(ctx: Ctx, workflow: AutomationWorkflow, projectId: string, trigger = 'manual') {
    const project = await this.projects.findOneBy({ id: projectId, workspaceId: ctx.workspaceId });
    if (!project) throw new NotFoundException('Project not found');
    const { steps } = readSavedWorkflow(workflow.graph);
    const policy = workflowPolicy(steps, workflow.settings.preview === true, workflow.settings.publication, workflow.settings.attempts, workflow.settings.dailyRunLimit);
    const { preview } = policy;
    const projectOptions = readWorkflowProjectOptions(steps, workflow.settings.projectOptions);
    if (policy.publication) {
      const channel = await this.channels.findOneBy({ id: policy.publication.channelId, workspaceId: ctx.workspaceId });
      if (channel?.stats.uploadAuthorized !== true) throw new BadRequestException('Choose a channel connected with upload access.');
    }
    const execution = await this.executions.manager.transaction(async (manager) => {
      const current = await manager.findOne(AutomationWorkflow, {
        where: { id: workflow.id, workspaceId: ctx.workspaceId }, lock: { mode: 'pessimistic_write' },
      });
      if (!current) throw new NotFoundException('Workflow not found');
      const limit = Number(current.settings.dailyRunLimit ?? 0);
      if (limit > 0) {
        const start = new Date();
        start.setUTCHours(0, 0, 0, 0);
        const runs = await manager.countBy(WorkflowExecution, { workflowId: workflow.id, createdAt: MoreThanOrEqual(start) });
        if (runs >= limit) throw new BadRequestException('This workflow reached its daily run limit (UTC).');
      }
      return manager.save(WorkflowExecution, manager.create(WorkflowExecution, {
        workflowId: workflow.id,
        log: [{ projectId, projectTitle: project.title, steps, preview, trigger, projectOptions }],
      }));
    });
    try {
      return { executionId: execution.id, ...(await this.pipeline.run(ctx, project, { steps, preview, publication: policy.publication ?? undefined, attempts: policy.attempts, projectOptions, workflowBudget: { id: workflow.id, limit: Number(workflow.settings.monthlyBudget ?? 0) } }, execution.id)) };
    } catch (error) {
      await this.executions.update({ id: execution.id, status: 'pending' }, { status: 'failed', error: redact(error instanceof Error ? error.message : String(error)).slice(0, 1000) });
      throw error;
    }
  }
}
