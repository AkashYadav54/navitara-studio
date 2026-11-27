export const WORKFLOW_STAGES = ['script', 'voice', 'assets', 'render', 'thumbnail', 'seo', 'review', 'publish'] as const;
export const WORKFLOW_LABELS = { script: 'Script', voice: 'Voiceover', assets: 'Stock media', render: 'Render', thumbnail: 'Thumbnail', seo: 'SEO', review: 'Human review', publish: 'YouTube publishing' } as const;
export type WorkflowStage = (typeof WORKFLOW_STAGES)[number];
export type WorkflowNode = { stage: WorkflowStage; x: number; y: number };
export type WorkflowEdge = { from: WorkflowStage; to: WorkflowStage };
export type WorkflowGraph = { nodes: WorkflowNode[]; edges: WorkflowEdge[] };

export function linearWorkflow(steps: readonly WorkflowStage[]): WorkflowGraph {
  const ordered = WORKFLOW_STAGES.filter((stage) => steps.includes(stage));
  return {
    nodes: ordered.map((stage, index) => ({ stage, x: 40 + index * 220, y: 90 })),
    edges: ordered.slice(1).map((to, index) => ({ from: ordered[index], to })),
  };
}

export function planWorkflow(graph: WorkflowGraph): { steps: WorkflowStage[]; error?: string } {
  const stages = new Set(graph.nodes.map(({ stage }) => stage));
  const invalid = (error: string) => ({ steps: [] as WorkflowStage[], error });
  if (stages.size === 0) return invalid('Add at least one stage.');
  if (stages.size !== graph.nodes.length) return invalid('Each stage can appear once.');

  const connections = new Map<WorkflowStage, Set<WorkflowStage>>([...stages].map((stage) => [stage, new Set()]));
  for (const { from, to } of graph.edges) {
    if (from === to || !stages.has(from) || !stages.has(to)) return invalid('Connect two different stages in this workflow.');
    const dependencies = connections.get(to)!;
    if (dependencies.has(from)) return invalid('Each connection can appear once.');
    dependencies.add(from);
  }

  const ordered: WorkflowStage[] = [];
  const available = new Set<WorkflowStage>();
  while (ordered.length < stages.size) {
    const stage = WORKFLOW_STAGES.find((candidate) => stages.has(candidate) && !available.has(candidate) &&
      [...connections.get(candidate)!].every((dependency) => available.has(dependency)));
    if (!stage) return invalid('Remove the circular dependency.');
    available.add(stage);
    ordered.push(stage);
  }

  // Verify prerequisite paths, so rearranging or adding nodes cannot silently change what a render consumes.
  const dependsOn = (stage: WorkflowStage, prerequisite: WorkflowStage): boolean =>
    [...connections.get(stage)!].some((dependency) => dependency === prerequisite || dependsOn(dependency, prerequisite));

  if (stages.has('script')) {
    for (const stage of ['voice', 'assets', 'render', 'seo'] as const) {
      if (stages.has(stage) && !dependsOn(stage, 'script')) return invalid('Connect Script upstream of each stage that uses the generated scenes.');
    }
  }
  if (stages.has('render')) {
    for (const stage of ['voice', 'assets'] as const) {
      if (stages.has(stage) && !dependsOn('render', stage)) return invalid('Connect Voiceover and Stock media upstream of Render when they are enabled.');
    }
  }
  if (stages.has('thumbnail') && (!stages.has('render') || !dependsOn('thumbnail', 'render'))) {
    return invalid('Connect Render upstream of Thumbnail.');
  }
  if (stages.has('review')) {
    for (const stage of ['render', 'thumbnail', 'seo'] as const) {
      if (stages.has(stage) && !dependsOn('review', stage)) return invalid('Connect enabled deliverables upstream of Human review.');
    }
  }
  if (stages.has('publish') && (!stages.has('render') || !stages.has('review') ||
      !dependsOn('publish', 'render') || !dependsOn('publish', 'review'))) {
    return invalid('YouTube publishing requires Render and Human review upstream.');
  }
  return { steps: ordered };
}

export type WorkflowProjectOptions = {
  category?: string;
  language?: string;
  targetDuration?: number;
  resolution?: string;
  ttsProvider?: 'piper' | 'elevenlabs';
  voiceId?: string;
};
