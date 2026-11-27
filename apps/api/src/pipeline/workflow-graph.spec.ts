import { linearWorkflow, planWorkflow } from '@navitara/shared';
import { readWorkflowGraph, readWorkflowProjectOptions, workflowPolicy } from './workflow-graph';

describe('workflow delivery stages', () => {
  it('accepts legacy steps and plans the complete delivery chain', () => {
    expect(readWorkflowGraph(undefined, ['script', 'render']).steps).toEqual(['script', 'render']);
    const steps = ['script', 'render', 'thumbnail', 'seo', 'review', 'publish'] as const;
    expect(planWorkflow(linearWorkflow(steps))).toEqual({ steps });
  });

  it('requires human review and a final export before preparing publication', () => {
    const missingReview = linearWorkflow(['render', 'publish']);
    expect(planWorkflow(missingReview).error).toMatch(/Human review/);
    const graph = linearWorkflow(['render', 'review', 'publish']);
    const publication = { channelId: 'f7c7bc1b-f401-4c1b-a209-5f4d26bf206b', madeForKids: false };
    expect(() => workflowPolicy(readWorkflowGraph(graph).steps, true, publication, 2)).toThrow(/final render/);
    expect(() => workflowPolicy(readWorkflowGraph(graph).steps, false, { channelId: publication.channelId }, 2)).toThrow(/explicit audience/);
    expect(workflowPolicy(readWorkflowGraph(graph).steps, false, publication, 2)).toEqual({ preview: false, publication, attempts: 2, dailyRunLimit: 0 });
  });
});

it('validates workflow project overrides against the stages that use them', () => {
  expect(readWorkflowProjectOptions(['script', 'voice', 'render'], { language: 'Hindi', ttsProvider: 'piper', resolution: '1080p' }))
    .toEqual({ language: 'Hindi', ttsProvider: 'piper', resolution: '1080p' });
  expect(readWorkflowProjectOptions(['voice'], { language: 'Hinglish' })).toEqual({ language: 'Hinglish' });
  expect(() => readWorkflowProjectOptions(['render'], { targetDuration: 30 })).toThrow(/Include Script/);
  expect(() => readWorkflowProjectOptions(['render'], { language: 'Hindi' })).toThrow(/Include Script or Voiceover/);
  expect(() => readWorkflowProjectOptions(['voice'], { ttsProvider: 'elevenlabs' })).toThrow(/voice ID/);
  expect(() => readWorkflowProjectOptions(['script'], { language: 'invalid' })).toThrow(/Invalid project overrides/);
});
