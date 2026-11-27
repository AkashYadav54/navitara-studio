import { BadRequestException } from '@nestjs/common';
import { CATEGORIES, LANGUAGES, RESOLUTIONS, WORKFLOW_STAGES, linearWorkflow, planWorkflow, type WorkflowStage } from '@navitara/shared';
import { z } from 'zod';

const stage = z.enum(WORKFLOW_STAGES);
const coordinate = z.number().finite().min(-4000).max(4000);
const workflowSchema = z.object({
  nodes: z.array(z.object({ stage, x: coordinate, y: coordinate })).max(WORKFLOW_STAGES.length),
  edges: z.array(z.object({ from: stage, to: stage })).max(WORKFLOW_STAGES.length * (WORKFLOW_STAGES.length - 1)),
});

export function readWorkflowGraph(input: unknown, legacySteps?: readonly WorkflowStage[]) {
  const parsed = workflowSchema.safeParse(input ?? linearWorkflow(legacySteps ?? []));
  if (!parsed.success) throw new BadRequestException('Invalid workflow graph.');
  const { steps, error } = planWorkflow(parsed.data);
  if (error) throw new BadRequestException(error);
  return { ...parsed.data, steps };
}

export function readSavedWorkflow(graph: Record<string, unknown>) {
  const legacySteps = z.array(stage).optional().safeParse(graph.steps);
  return readWorkflowGraph(graph.nodes === undefined ? undefined : graph, legacySteps.success ? legacySteps.data : undefined);
}

const publication = z.object({ channelId: z.string().uuid(), madeForKids: z.boolean() });
export function workflowPolicy(steps: WorkflowStage[], preview: boolean, destination: unknown, attempts: number | undefined, dailyRunLimit?: number) {
  const parsed = publication.safeParse(destination);
  if (steps.includes('publish') && (preview || !parsed.success)) {
    throw new BadRequestException('Publishing requires a final render, a channel, and an explicit audience choice.');
  }
  return { preview, attempts: attempts ?? 3, dailyRunLimit: dailyRunLimit ?? 0, publication: steps.includes('publish') && parsed.success ? parsed.data : null };
}

const projectOptions = z.object({
  category: z.enum(CATEGORIES).optional(),
  language: z.enum(LANGUAGES).optional(),
  targetDuration: z.number().int().min(10).max(900).optional(),
  resolution: z.enum(RESOLUTIONS).optional(),
  ttsProvider: z.enum(['piper', 'elevenlabs']).optional(),
  voiceId: z.string().regex(/^[A-Za-z0-9]{10,40}$/).optional(),
}).strict();

export function readWorkflowProjectOptions(steps: WorkflowStage[], input: unknown) {
  const parsed = projectOptions.safeParse(input ?? {});
  if (!parsed.success) throw new BadRequestException('Invalid project overrides.');
  const options = parsed.data;
  if ((options.category || options.targetDuration) && !steps.includes('script')) {
    throw new BadRequestException('Include Script to override category or duration.');
  }
  if (options.language && !steps.includes('script') && !steps.includes('voice')) {
    throw new BadRequestException('Include Script or Voiceover to override language.');
  }
  if (options.resolution && !steps.includes('render')) throw new BadRequestException('Include Render to override resolution.');
  if ((options.ttsProvider || options.voiceId) && !steps.includes('voice')) throw new BadRequestException('Include Voiceover to override the narration provider.');
  if ((options.ttsProvider === 'elevenlabs') !== !!options.voiceId) throw new BadRequestException('Select an ElevenLabs voice ID with the ElevenLabs provider.');
  return options;
}
