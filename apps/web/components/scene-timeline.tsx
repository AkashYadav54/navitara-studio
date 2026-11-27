'use client';

import { useState } from 'react';

type TimelineScene = { id: string; title: string; duration: number; narration: string; mediaAssetId: string | null; voiceGenerationId: string | null; sourceAudio?: boolean; onScreenText: string };
const tracks = [
  { label: 'Visuals', value: (scene: TimelineScene) => scene.title },
  { label: 'Voiceover', value: (scene: TimelineScene) => scene.voiceGenerationId ? 'Narration' : '' },
  { label: 'Source audio', value: (scene: TimelineScene) => scene.sourceAudio ? 'Original audio' : '' },
  { label: 'Captions', value: (scene: TimelineScene) => scene.narration ? 'Caption source' : '' },
  { label: 'On-screen text', value: (scene: TimelineScene) => scene.onScreenText },
];

export function SceneTimeline({ scenes, editable, focused, playhead, onSeek, onFocus, onReorder }: {
  playhead?: { current: number; duration: number }; onSeek: (time: number) => void;
  scenes: TimelineScene[]; editable: boolean; focused?: string; onFocus: (id: string) => void; onReorder: (ids: string[]) => void;
}) {
  const [zoom, setZoom] = useState(2);
  const [dragging, setDragging] = useState('');
  const total = scenes.reduce((sum, scene) => sum + scene.duration, 0);
  let elapsed = 0;
  const starts = scenes.map((scene) => { const start = elapsed; elapsed += scene.duration; return start; });
  const columns = '120px ' + scenes.map((scene) => Math.max(66, Math.round(scene.duration * 9 * zoom)) + 'px').join(' ');

  return <section className="panel">
    <div className="section-title"><h2>Scene timeline</h2><label>Timeline zoom<input type="range" min={1} max={5} value={zoom} onChange={(event) => setZoom(Number(event.target.value))} /></label></div>
    {playhead && playhead.duration > 0 && <label className="timeline-playhead">
      Rendered video playhead · {playhead.current.toFixed(1)}s of {playhead.duration.toFixed(1)}s
      <input aria-label="Rendered video playhead" type="range" min={0} max={playhead.duration} step={0.01} value={Math.min(playhead.current, playhead.duration)} onChange={(event) => onSeek(Number(event.target.value))} />
    </label>}
    <div className="timeline-scroll">
      <div className="timeline-grid" style={{ gridTemplateColumns: columns }}>
        <span>Scene time</span>{starts.map((start, index) => <time key={scenes[index].id}>{Math.round(start * 10) / 10}s</time>)}
        {tracks.map((track, trackIndex) => <div className="timeline-row" key={track.label}>
          <strong>{track.label}</strong>
          {scenes.map((scene, index) => {
            const label = track.value(scene);
            if (!label) return <span key={scene.id} className="timeline-empty" />;
            return <button key={scene.id} aria-label={track.label + ' · ' + scene.title} aria-pressed={focused === scene.id} draggable={editable && trackIndex === 0}
              onDragStart={(event) => { setDragging(scene.id); event.dataTransfer.setData('application/x-navitara-scene', scene.id); }}
              onDragEnd={() => setDragging('')}
              onDragOver={(event) => { if (editable && trackIndex === 0 && dragging && dragging !== scene.id) event.preventDefault(); }}
              onDrop={(event) => {
                event.preventDefault();
                const id = event.dataTransfer.getData('application/x-navitara-scene');
                setDragging('');
                if (!editable || !scenes.some((item) => item.id === id) || id === scene.id) return;
                const order = scenes.map((item) => item.id).filter((value) => value !== id);
                order.splice(order.indexOf(scene.id), 0, id);
                onReorder(order);
              }}
              onClick={() => onFocus(scene.id)} title={label}>{trackIndex === 0 ? (index + 1) + ' · ' : ''}{label}</button>;
          })}
        </div>)}
      </div>
    </div>
    <p className="small">{Math.round(total * 10) / 10}s before transitions</p>
  </section>;
}
