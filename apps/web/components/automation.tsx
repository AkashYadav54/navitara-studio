'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { CATEGORIES, LANGUAGES, RESOLUTIONS, linearWorkflow, planWorkflow, type WorkflowGraph, type WorkflowProjectOptions, type WorkflowStage } from '@navitara/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Play, Save } from 'lucide-react';
import { ErrorMessage } from './error-message';
import { narrationLanguageLabels, rankedVoices, useNarrationVoices, voiceLabel } from './narration-voices';
import { media, request } from './studio-api';

const WorkflowCanvas = dynamic(() => import('./workflow-canvas'), { ssr: false, loading: () => <p role="status">Loading workflow graph…</p> });

const stages = [
  { key: 'script', label: 'Script', detail: 'Generate scenes from the brief and replace existing scenes' },
  { key: 'voice', label: 'Voiceover', detail: 'Generate narration with the selected voice' },
  { key: 'assets', label: 'Stock media', detail: 'Find footage for scenes without media' },
  { key: 'render', label: 'Render', detail: 'Assemble and export the video' },
  { key: 'thumbnail', label: 'Thumbnail', detail: 'Save the rendered frame to your media library' },
  { key: 'seo', label: 'SEO', detail: 'Generate title and description suggestions' },
  { key: 'review', label: 'Human review', detail: 'Hold the result for reviewer approval' },
  { key: 'publish', label: 'YouTube publishing', detail: 'Prepare a private upload draft for approval' },
] as const;
type Workflow = { id: string; name: string; graph: { steps: WorkflowStage[] } & Partial<WorkflowGraph>; enabled: boolean; settings: { preview: boolean; attempts?: number; dailyRunLimit?: number; monthlyBudget?: number; projectOptions?: WorkflowProjectOptions; publication?: { channelId: string; madeForKids: boolean } | null; schedule?: { projectId: string; runAt: string; repeat?: 'once' | 'daily' | 'weekly' } | null } };
const graphKey = ({ nodes, edges }: WorkflowGraph) => JSON.stringify([
  nodes.map(({ stage, x, y }) => [stage, x, y]),
  edges.map(({ from, to }) => [from, to]),
]);

type Execution = { id: string; status: string; createdAt: string; error?: string; log: { projectId: string; projectTitle: string; trigger?: string; artifacts?: { thumbnailId?: string; seo?: { titles: string[]; descriptions: string[] }; postId?: string } }[] };

export default function Automation({ workspace, editable, admin, projects }: {
  workspace: string; editable: boolean; admin: boolean; projects: { id: string; title: string }[];
}) {
  const workflows = useQuery({ queryKey: [workspace, 'automation'], queryFn: () => request<Workflow[]>('automation', workspace), refetchInterval: (query) => query.state.data?.some((workflow) => workflow.enabled) ? 2500 : false });
  const [selection, select] = useState('');
  const selected = workflows.data?.find((workflow) => workflow.id === selection);
  return <>
    <div className="heading"><h1>Automation</h1><p>Connect generation stages and run them on a workspace project.</p></div>
    <ErrorMessage error={workflows.error} />
    <label className="work-form">Workflow
      <select value={selection} onChange={(event) => select(event.target.value)}>
        <option value="">{editable ? 'New workflow' : 'Select workflow'}</option>
        {workflows.data?.map((workflow) => <option key={workflow.id} value={workflow.id}>{workflow.name}</option>)}
      </select>
    </label>
    {workflows.isPending && <p role="status">Loading workflows…</p>}
    {(selected || editable) && <WorkflowEditor key={selected?.id ?? 'new'} workspace={workspace} editable={editable} admin={admin} projects={projects} workflow={selected} onSave={select} />}
  </>;
}

function WorkflowEditor({ workspace, editable, admin, projects, workflow, onSave }: {
  workspace: string; editable: boolean; admin: boolean; projects: { id: string; title: string }[]; workflow?: Workflow; onSave: (id: string) => void;
}) {
  const [name, setName] = useState(workflow?.name ?? '');
  const savedGraph = workflow?.graph.nodes && workflow.graph.edges
    ? { nodes: workflow.graph.nodes, edges: workflow.graph.edges }
    : linearWorkflow(workflow?.graph.steps ?? ['script', 'render']);
  const [graph, setGraph] = useState<WorkflowGraph>(savedGraph);
  const plan = planWorkflow(graph);
  const [preview, setPreview] = useState(workflow?.settings.preview ?? true);
  const [dailyRunLimit, setDailyRunLimit] = useState(workflow?.settings.dailyRunLimit ?? 0);
  const [monthlyBudget, setMonthlyBudget] = useState(workflow?.settings.monthlyBudget ?? 0);
  const [projectOptions, setProjectOptions] = useState<WorkflowProjectOptions>(workflow?.settings.projectOptions ?? {});
  const voices = useNarrationVoices(workspace, projectOptions.ttsProvider === 'elevenlabs');
  const language = LANGUAGES.find((value) => value === projectOptions.language) ?? 'English';
  const voiceOptions = rankedVoices(voices.data, language).filter((voice) => voice.provider === 'elevenlabs');
  const [attempts, setAttempts] = useState(workflow?.settings.attempts ?? 3);
  const [channelId, setChannel] = useState(workflow?.settings.publication?.channelId ?? '');
  const [audience, setAudience] = useState(workflow?.settings.publication ? String(workflow.settings.publication.madeForKids) : '');
  const publishing = graph.nodes.some(({ stage }) => stage === 'publish');
  const publication = publishing && channelId && audience ? { channelId, madeForKids: audience === 'true' } : undefined;
  const policyIssue = publishing && (preview || !publication) ? 'Select a channel and audience and turn off preview rendering.' : '';
  const channels = useQuery({
    queryKey: [workspace, 'youtube'], enabled: publishing,
    queryFn: () => request<{ channels: { id: string; title: string; stats: { uploadAuthorized?: boolean } }[] }>('youtube/channels', workspace),
  });

  const client = useQueryClient();
  const workflowId = workflow?.id ?? '';
  const historyKey = [workspace, 'automation-history', workflowId];
  const settingChanged = Object.keys({ ...workflow?.settings.projectOptions, ...projectOptions }).some((key) =>
    projectOptions[key as keyof WorkflowProjectOptions] !== workflow?.settings.projectOptions?.[key as keyof WorkflowProjectOptions]);
  const changed = workflow && (settingChanged || monthlyBudget !== (workflow.settings.monthlyBudget ?? 0) || name !== workflow.name || preview !== workflow.settings.preview || attempts !== (workflow.settings.attempts ?? 3) || dailyRunLimit !== (workflow.settings.dailyRunLimit ?? 0) || (publication?.channelId ?? '') !== (workflow.settings.publication?.channelId ?? '') || publication?.madeForKids !== workflow.settings.publication?.madeForKids || graphKey(graph) !== graphKey(savedGraph));

  const save = useMutation({
    mutationFn: () => request<Workflow>('automation' + (workflowId ? '/' + workflowId : ''), workspace, workflowId ? 'PUT' : 'POST', { name: name.trim(), graph, preview, attempts, publication, dailyRunLimit, projectOptions, monthlyBudget }),
    onSuccess: async ({ id }) => { await client.invalidateQueries({ queryKey: [workspace, 'automation'] }); onSave(id); },
  });
  const history = useQuery({
    queryKey: historyKey, enabled: !!workflowId, queryFn: () => request<Execution[]>('automation/' + workflowId + '/executions', workspace),
    refetchInterval: (query) => workflow?.enabled || query.state.data?.some((row) => ['pending', 'running', 'retrying'].includes(row.status)) ? 2500 : false,
  });
  const review = useMutation({
    mutationFn: (executionId: string) => request('automation/' + workflowId + '/executions/' + executionId + '/review', workspace, 'POST'),
    onSuccess: () => client.invalidateQueries({ queryKey: historyKey }),
  });
  const schedule = useMutation({
    mutationFn: (data: { projectId: string; runAt: string; repeat?: 'once' | 'daily' | 'weekly' } | null) => request('automation/' + workflowId + '/schedule', workspace, data ? 'PUT' : 'DELETE', data ?? undefined),
    onSuccess: () => client.invalidateQueries({ queryKey: [workspace, 'automation'] }),
  });
  const execute = useMutation({
    mutationFn: (projectId: string) => request('automation/' + workflowId + '/run', workspace, 'POST', { projectId }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: [workspace, 'projects'] });
      void client.invalidateQueries({ queryKey: [workspace, 'summary'] });
      return client.invalidateQueries({ queryKey: historyKey });
    },
  });

  function toggle(stage: WorkflowStage, enabled: boolean) {
    setGraph((current) => {
      const nextStages = stages.map(({ key }) => key).filter((key) => key === stage ? enabled : current.nodes.some((node) => node.stage === key));
      const layout = linearWorkflow(nextStages);
      const defaultGraph = linearWorkflow(current.nodes.map((node) => node.stage));
      if (graphKey(current) === graphKey(defaultGraph)) return layout;
      const isLinear = current.edges.length === defaultGraph.edges.length && current.edges.every(({ from, to }, index) => from === defaultGraph.edges[index].from && to === defaultGraph.edges[index].to);
      const right = Math.max(0, ...current.nodes.map((node) => node.x));
      return {
        nodes: layout.nodes.map((node) => current.nodes.find((existing) => existing.stage === node.stage) ?? (right <= 3780 ? { ...node, x: right + 220 } : node)),
        edges: isLinear ? layout.edges : current.edges.filter(({ from, to }) => nextStages.includes(from) && nextStages.includes(to)),
      };
    });
  }

  return <>
    <section className="panel">
      <h2>Workflow stages</h2>
      <form className="form-fields seo-fields" onSubmit={(event) => { event.preventDefault(); if (!plan.error && !policyIssue) save.mutate(); }}>
        <fieldset className="form-fields" disabled={!editable || save.isPending}>
          <label>Workflow name<input value={name} onChange={(event) => setName(event.target.value)} required minLength={3} maxLength={100} /></label>
          <div className="workflow-stage-grid">{stages.map((stage) => <label className="workflow-stage" key={stage.key}>
            <span><input type="checkbox" checked={graph.nodes.some(({ stage: key }) => key === stage.key)} onChange={(event) => toggle(stage.key, event.target.checked)} /> {stage.label}</span>
            <small>{stage.detail}</small>
          </label>)}</div>
          <div className="workflow-chain" aria-label="Execution order">{plan.steps.map((step, index) => <span key={step}>{index > 0 && <ArrowRight size={14} />}{stages.find(({ key }) => key === step)?.label}</span>)}</div>
          {plan.error && <p role="status" className="error">{plan.error}</p>}
          <label className="workflow-check"><input type="checkbox" checked={preview} onChange={(event) => setPreview(event.target.checked)} /> Render as a preview</label>
          <label>Daily run limit (0 for unlimited)<input type="number" min={0} max={100} step={1} required value={dailyRunLimit} onChange={(event) => setDailyRunLimit(Number(event.target.value))} /></label>
          <details>
            <summary>Project settings for this workflow</summary>
            <div className="form-fields">
              {([['category', 'Content category', CATEGORIES], ['language', 'Language', LANGUAGES],
                ['resolution', 'Export resolution', RESOLUTIONS]] as const).map(([field, label, values]) => <label key={field}>{label}
                <select value={projectOptions[field] ?? ''} onChange={(event) => setProjectOptions({ ...projectOptions, [field]: event.target.value || undefined })}>
                  <option value="">Use project setting</option>
                  {values.map((value) => <option key={value} value={value}>{LANGUAGES.find((language) => language === value)
                    ? narrationLanguageLabels[value as (typeof LANGUAGES)[number]] : value}</option>)}
                </select>
              </label>)}
              <label>Target duration in seconds<input type="number" min={10} max={900} step={1} placeholder="Use project setting"
                value={projectOptions.targetDuration ?? ''} onChange={(event) => setProjectOptions({ ...projectOptions, targetDuration: event.target.value ? Number(event.target.value) : undefined })} /></label>
              <label>Narration provider<select value={projectOptions.ttsProvider ?? ''} onChange={(event) => {
                const value = event.target.value;
                setProjectOptions({ ...projectOptions, ttsProvider: value === 'piper' || value === 'elevenlabs' ? value : undefined, voiceId: undefined });
              }}>
                <option value="">Use project setting</option><option value="piper">Piper</option><option value="elevenlabs">ElevenLabs</option>
              </select></label>
              {projectOptions.ttsProvider === 'elevenlabs' && <>
                {voiceOptions.length ? <label>ElevenLabs voice<select required value={projectOptions.voiceId ?? ''}
                  onChange={(event) => setProjectOptions({ ...projectOptions, voiceId: event.target.value })}>
                  <option value="">Choose a voice</option>
                  {projectOptions.voiceId && !voiceOptions.some((voice) => voice.id === projectOptions.voiceId) &&
                    <option value={projectOptions.voiceId}>Saved ElevenLabs voice</option>}
                  {voiceOptions.map((voice) => <option key={voice.id} value={voice.id}>{voiceLabel(voice)}</option>)}
                </select></label> : <label>ElevenLabs voice ID<input required pattern="[A-Za-z0-9]{10,40}"
                  value={projectOptions.voiceId ?? ''} onChange={(event) => setProjectOptions({ ...projectOptions, voiceId: event.target.value })} /></label>}
                <ErrorMessage error={voices.error} />
              </>}
            </div>
          </details>
          <label>Estimated monthly credits (0 for workspace limit only)<input type="number" min={0} max={1000000000} step={1} required value={monthlyBudget} onChange={(event) => setMonthlyBudget(Number(event.target.value))} /></label>
          <label>Attempts per run<select value={attempts} onChange={(event) => setAttempts(Number(event.target.value))}>
            <option value={1}>1</option><option value={2}>2</option><option value={3}>3</option>
          </select></label>
          {publishing && <>
            <label>Destination channel<select value={channelId} onChange={(event) => setChannel(event.target.value)}>
              <option value="">Select connected channel</option>
              {channels.data?.channels.filter((channel) => channel.stats.uploadAuthorized).map((channel) => <option key={channel.id} value={channel.id}>{channel.title}</option>)}
            </select></label>
            <label>Audience<select value={audience} onChange={(event) => setAudience(event.target.value)}>
              <option value="">Choose the audience</option><option value="false">Not made for kids</option><option value="true">Made for kids</option>
            </select></label>
            <p>Runs prepare private drafts. An admin must review and approve each upload.</p>
            <ErrorMessage error={channels.error} />
            {policyIssue && <p className="error" role="status">{policyIssue}</p>}
          </>}

        </fieldset>
        <ErrorMessage error={save.error} />
        {editable && <div><button className="primary" disabled={!!plan.error || !!policyIssue || name.trim().length < 3 || save.isPending}><Save size={16} /> Save workflow</button></div>}
      </form>
      {!!graph.nodes.length && <WorkflowCanvas graph={graph} editable={editable && !save.isPending} onChange={setGraph} />}
    </section>
    {workflow && <section className="panel">
      <h2>Scheduled run</h2>
      {workflow.enabled && workflow.settings.schedule && <p>Next run · {new Date(workflow.settings.schedule.runAt).toLocaleString()}</p>}
      <p>Runs use the workflow settings saved at execution time. Daily and weekly repeats use fixed UTC intervals.</p>
      {editable && <form className="tool-form" onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        schedule.mutate({ projectId: String(values.get('projectId')), runAt: new Date(String(values.get('runAt'))).toISOString(), repeat: values.get('repeat') as 'once' | 'daily' | 'weekly' });
      }}>
        <label>Scheduled project<select name="projectId" required defaultValue={workflow.settings.schedule?.projectId ?? ''}>
          <option value="" disabled>Choose a project</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
        </select></label>
        <label>Repeat<select name="repeat" defaultValue={workflow.settings.schedule?.repeat ?? "once"}><option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></label>
        <label>Run at (local time)<input type="datetime-local" name="runAt" required /></label>
        <button className="primary" disabled={!!changed || !projects.length || schedule.isPending}>{workflow.enabled ? 'Replace schedule' : 'Schedule run'}</button>
        {workflow.enabled && <button type="button" disabled={schedule.isPending} onClick={() => schedule.mutate(null)}>Cancel schedule</button>}
      </form>}
      <ErrorMessage error={schedule.error} />
    </section>}
    {workflow && <section className="panel">
      <h2>Run history</h2>
      {editable && <form className="tool-form" onSubmit={(event) => {
        event.preventDefault();
        execute.mutate(String(new FormData(event.currentTarget).get('project')));
      }}>
        <label>Project<select name="project" required defaultValue=""><option value="" disabled>Choose a project</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}</select></label>
        <button className="primary" disabled={!!changed || !projects.length || execute.isPending}><Play size={16} /> Run workflow</button>
      </form>}
      {changed && <p>Save changes before running the workflow.</p>}
      <ErrorMessage error={history.error ?? execute.error ?? review.error} />
      {history.isSuccess && history.data.length === 0 && <p>This workflow has no runs.</p>}
      {history.data?.map((row) => <article className="notice" key={row.id}>
        <div className="section-title"><strong>{row.log[0]?.projectTitle ?? 'Workflow run'}</strong><span className="tag">{row.status}</span></div>
        <p>{new Date(row.createdAt).toLocaleString()}{row.log[0]?.trigger === 'scheduled' ? ' · Scheduled run' : ''}</p>
        {row.error && <ErrorMessage error={row.error} />}
        {row.log[0]?.artifacts?.thumbnailId && <a href={media('files/asset/' + row.log[0].artifacts.thumbnailId, workspace)} target="_blank" rel="noreferrer">View prepared thumbnail</a>}
        {row.log[0]?.artifacts?.seo && <details><summary>SEO suggestions</summary>
          {row.log[0].artifacts.seo.titles.map((title, index) => <p key={index}>{title}</p>)}
          {row.log[0].artifacts.seo.descriptions.map((description, index) => <p key={index}>{description}</p>)}
        </details>}
        {row.status === 'awaiting_review' && admin && !row.log[0]?.artifacts?.postId &&
          <button type="button" disabled={review.isPending} onClick={() => review.mutate(row.id)}>Mark reviewed</button>}
        {row.log[0]?.projectId && <Link href={'/projects/' + row.log[0].projectId}>{row.status === 'awaiting_review' && row.log[0]?.artifacts?.postId ? 'Review private draft in project' : 'Open project'}</Link>}
      </article>)}
    </section>}
  </>;
}
