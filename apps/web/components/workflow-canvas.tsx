'use client';

import { useMemo, useState } from 'react';
import {
  Background, Controls, MarkerType, Position, ReactFlow,
  type Connection, type Edge, type Node, type OnNodesChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { WORKFLOW_LABELS as labels, planWorkflow, type WorkflowEdge, type WorkflowGraph, type WorkflowStage } from '@navitara/shared';

const edgeId = (edge: WorkflowEdge) => edge.from + ':' + edge.to;
const bound = (position: number) => Math.max(-4000, Math.min(4000, Math.round(position)));

export default function WorkflowCanvas({ graph, editable, onChange }: {
  graph: WorkflowGraph; editable: boolean; onChange: (graph: WorkflowGraph) => void;
}) {
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [issue, setIssue] = useState('');
  const nodes = useMemo<Node[]>(() => graph.nodes.map(({ stage, x, y }) => ({
    id: stage, data: { label: labels[stage] }, position: { x, y },
    sourcePosition: Position.Right, targetPosition: Position.Left, ariaLabel: labels[stage] + ' stage',
  })), [graph.nodes]);
  const edges = useMemo<Edge[]>(() => graph.edges.map((edge) => ({
    id: edgeId(edge), source: edge.from, target: edge.to,
    markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--accent)' },
    style: { stroke: 'var(--accent)', strokeWidth: 2 },
  })), [graph.edges]);

  function connect(connection: Pick<Connection, 'source' | 'target'>) {
    if (!editable) return;
    const from = graph.nodes.find(({ stage }) => stage === connection.source)?.stage;
    const to = graph.nodes.find(({ stage }) => stage === connection.target)?.stage;
    if (!from || !to || from === to) { setIssue('Select two different stages.'); return; }
    if (graph.edges.some((edge) => edge.from === from && edge.to === to)) { setIssue('That connection already exists.'); return; }
    const next = { ...graph, edges: [...graph.edges, { from, to }] };
    const plan = planWorkflow(next);
    if (plan.error === 'Remove the circular dependency.') { setIssue(plan.error); return; }
    setIssue('');
    onChange(next);
  }

  const move: OnNodesChange = (changes) => {
    if (!editable) return;
    const positions = new Map(changes.getByType('position').flatMap(({ id, position }) => position ? [[id, position] as const] : []));
    if (!positions.size) return;
    onChange({ ...graph, nodes: graph.nodes.map((node) => {
      const position = positions.get(node.stage);
      return position ? { ...node, x: bound(position.x), y: bound(position.y) } : node;
    }) });
  };

  return <div className="workflow-graph form-fields">
    <div className="workflow-canvas" aria-label="Workflow graph">
      <ReactFlow nodes={nodes} edges={edges} nodesDraggable={editable} nodesConnectable={editable}
        elementsSelectable={false} deleteKeyCode={null} onNodesChange={move} onConnect={connect}
        translateExtent={[[-4000, -4000], [4000, 4000]]} fitView fitViewOptions={{ padding: 0.2 }} minZoom={0.25}>
        <Background color="var(--accent-line)" gap={24} size={1} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
    {editable && graph.nodes.length > 1 && <div className="tool-form">
      <label>Prerequisite stage<select value={source} onChange={(event) => setSource(event.target.value)}>
        <option value="">Choose a stage</option>
        {graph.nodes.map(({ stage }) => <option key={stage} value={stage}>{labels[stage]}</option>)}
      </select></label>
      <label>Dependent stage<select value={target} onChange={(event) => setTarget(event.target.value)}>
        <option value="">Choose a stage</option>
        {graph.nodes.map(({ stage }) => <option key={stage} value={stage}>{labels[stage]}</option>)}
      </select></label>
      <button type="button" disabled={!source || !target} onClick={() => connect({ source, target })}>Connect stages</button>
    </div>}
    {issue && <p className="error" role="alert">{issue}</p>}
    {graph.edges.length > 0 && <ul className="workflow-dependencies" aria-label="Stage dependencies">
      {graph.edges.map((edge) => <li key={edgeId(edge)}>
        <span>{labels[edge.from]} → {labels[edge.to]}</span>
        {editable && <button type="button" aria-label={'Remove dependency from ' + labels[edge.from] + ' to ' + labels[edge.to]} onClick={() => {
          setIssue('');
          onChange({ ...graph, edges: graph.edges.filter((item) => edgeId(item) !== edgeId(edge)) });
        }}>Remove</button>}
      </li>)}
    </ul>}
  </div>;
}
