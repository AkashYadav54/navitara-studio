import { Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsISO8601, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { In, Repository } from 'typeorm';
import { Ctx, MinRole } from '../common/auth.guard';
import { AutomationWorkflow, ScheduledPost, WorkflowExecution } from '../entities';
import { AutomationSchedule, type Repeat } from './automation-schedule';
import { WorkflowRuns } from './workflow-runs';
import { WORKFLOW_STAGES, type WorkflowStage } from '@navitara/shared';
import { readWorkflowGraph, readWorkflowProjectOptions, workflowPolicy } from './workflow-graph';



class WorkflowDto {
  @IsString() @MinLength(3) @MaxLength(100) name: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(WORKFLOW_STAGES.length) @ArrayUnique() @IsIn(WORKFLOW_STAGES, { each: true }) steps?: WorkflowStage[];
  @IsOptional() @IsObject() graph?: object;
  @IsBoolean() preview: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(3) attempts?: number;
  @IsOptional() @IsObject() publication?: object;
  @IsOptional() @IsObject() projectOptions?: object;
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) monthlyBudget?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) dailyRunLimit?: number;
}
class ExecuteDto {
  @IsUUID() projectId: string;
}

class ScheduleDto extends ExecuteDto {
  @IsISO8601({ strict: true }) runAt: string;
  @IsOptional() @IsIn(['once', 'daily', 'weekly']) repeat?: Repeat;
}

@Controller('automation')
export class AutomationController {
  constructor(
    @InjectRepository(AutomationWorkflow) private workflows: Repository<AutomationWorkflow>,
    @InjectRepository(WorkflowExecution) private executions: Repository<WorkflowExecution>,
    @InjectRepository(ScheduledPost) private posts: Repository<ScheduledPost>,
    private runs: WorkflowRuns,
    private schedule: AutomationSchedule,
  ) {}

  private async own(ctx: Ctx, id: string) {
    const workflow = await this.workflows.findOneBy({ id, workspaceId: ctx.workspaceId });
    if (!workflow) throw new NotFoundException('Workflow not found');
    return workflow;
  }

  @Get()
  list(@Ctx() ctx: Ctx) {
    return this.workflows.find({ where: { workspaceId: ctx.workspaceId }, order: { updatedAt: 'DESC' }, take: 50 });
  }

  @Post() @MinRole('editor')
  create(@Ctx() ctx: Ctx, @Body() dto: WorkflowDto) {
    const graph = readWorkflowGraph(dto.graph, dto.steps);
    return this.workflows.save(this.workflows.create({
      workspaceId: ctx.workspaceId,
      name: dto.name,
      graph,
      settings: { ...workflowPolicy(graph.steps, dto.preview, dto.publication, dto.attempts, dto.dailyRunLimit), projectOptions: readWorkflowProjectOptions(graph.steps, dto.projectOptions), monthlyBudget: dto.monthlyBudget ?? 0 },
    }));
  }

  @Put(':id') @MinRole('editor')
  async update(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: WorkflowDto) {
    return this.workflows.manager.transaction(async (manager) => {
      const workflow = await manager.findOne(AutomationWorkflow, { where: { id, workspaceId: ctx.workspaceId }, lock: { mode: 'pessimistic_write' } });
      if (!workflow) throw new NotFoundException('Workflow not found');
      workflow.name = dto.name;
      const graph = readWorkflowGraph(dto.graph, dto.steps);
      workflow.graph = graph;
      workflow.settings = { ...workflow.settings, ...workflowPolicy(graph.steps, dto.preview, dto.publication, dto.attempts, dto.dailyRunLimit), projectOptions: readWorkflowProjectOptions(graph.steps, dto.projectOptions) };
      return manager.save(AutomationWorkflow, workflow);
    });
  }

  @Get(':id/executions')
  async history(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    await this.own(ctx, id);
    const runs = await this.executions.find({ where: { workflowId: id }, order: { createdAt: 'DESC' }, take: 30 });
    const postIds = runs.flatMap((run) => {
      const id = run.log[0]?.artifacts?.postId;
      return run.status === 'awaiting_review' && typeof id === 'string' ? [id] : [];
    });
    const posts = new Map((postIds.length ? await this.posts.findBy({ workspaceId: ctx.workspaceId, id: In(postIds) }) : [])
      .map((post) => [post.id, post.status]));
    return runs.map((run) => {
      const state = posts.get(run.log[0]?.artifacts?.postId);
      return state === 'uploaded' ? { ...run, status: 'completed' }
        : state === 'upload_needs_review' ? { ...run, status: 'publication_needs_review' } : run;
    });
  }

  @Post(':id/executions/:executionId/review') @MinRole('admin')
  async review(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Param('executionId', ParseUUIDPipe) executionId: string) {
    await this.own(ctx, id);
    const execution = await this.executions.findOneBy({ id: executionId, workflowId: id, status: 'awaiting_review' });
    if (!execution || execution.log[0]?.artifacts?.postId) throw new NotFoundException('Review the publication draft in the project.');
    await this.executions.update({ id: executionId, workflowId: id, status: 'awaiting_review' }, { status: 'completed' });
    return { ok: true };
  }

  @Post(':id/run') @MinRole('editor')
  async run(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ExecuteDto) {
    const workflow = await this.own(ctx, id);
    return this.runs.run(ctx, workflow, dto.projectId);
  }

  @Put(':id/schedule') @MinRole('editor')
  scheduleRun(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ScheduleDto) {
    return this.schedule.set(ctx, id, dto.projectId, new Date(dto.runAt), dto.repeat);
  }

  @Delete(':id/schedule') @MinRole('editor')
  cancelSchedule(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.schedule.cancel(ctx, id);
  }
}