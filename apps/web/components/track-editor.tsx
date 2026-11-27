'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorMessage } from './error-message';
import { media, request } from './studio-api';
import TimelinePreview, { type PreviewAsset, type PreviewScene } from './timeline-preview';

type Overlay = { start: number; duration: number; text: string; position: 'top' | 'center' | 'bottom' };
type AudioClip = { assetId: string; start: number; duration: number; sourceIn: number; volume: number };
const cropSides = ['top', 'right', 'bottom', 'left'] as const;
type CropEdges = Partial<Record<(typeof cropSides)[number], number>>;
export type Visual = { cropEdges?: CropEdges; opacity?: number; monochrome?: boolean; cropZoom?: number; cropX?: number; cropY?: number; rotation?: number; position?: { x: number; y: number }; assetId: string; start: number; duration: number; sourceIn: number; width: number; corner: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center' };
export type Timeline = { overlays: Overlay[]; audio: AudioClip[]; visuals?: Visual[] };
type AudioAsset = { id: string; author?: string; provider: string; duration: number | null };
type VisualAsset = AudioAsset & PreviewAsset;

export default function TrackEditor({ workspace, projectId, timeline, editable, scenes, aspect, music, theme, renderVideos, renderBusy, renderError }: {
  workspace: string; projectId: string; timeline?: Timeline; editable: boolean; scenes: PreviewScene[]; aspect: string; theme?: string; music?: { assetId: string; volume: number };
  renderVideos: { id: string; state: string; pipelineJobId?: string | null; error?: string | null }[]; renderBusy: boolean; renderError?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'live' | 'exact' | 'rendered'>('live');
  const [rendered, setRendered] = useState<{ jobId: string; signature: string }>();
  const renderJob = rendered?.jobId;
  const [draft, setDraft] = useState<Timeline>(timeline ?? { overlays: [], audio: [] });
  const [savedTimeline, setSavedTimeline] = useState(draft);
  const [previous, setPrevious] = useState<Timeline[]>([]);
  const [next, setNext] = useState<Timeline[]>([]);
  const client = useQueryClient();
  const assets = useQuery({
    queryKey: [workspace, 'media', 'timeline-audio'],
    queryFn: () => request<{ items: AudioAsset[] }>('media/library?kind=music', workspace),
  });
  const visuals = useQuery({
    queryKey: [workspace, 'media', 'timeline-visuals'],
    queryFn: async () => {
      const pages = await Promise.all(['image', 'video'].map((kind) => request<{ items: VisualAsset[] }>('media/library?kind=' + kind, workspace)));
      return pages.flatMap((page) => page.items).filter((asset) => asset.kind === 'image' || (asset.duration ?? 0) >= 0.1);
    },
  });
  const save = useMutation({
    mutationFn: () => request<Timeline>('projects/' + projectId + '/timeline', workspace, 'PUT', draft),
    onSuccess: (saved) => { setDraft(saved); setSavedTimeline(saved); void client.invalidateQueries({ queryKey: [workspace, 'project', projectId] }); },
  });
  const dirty = JSON.stringify(draft) !== JSON.stringify(savedTimeline);
  const preview = useMutation({
    mutationFn: async () => {
      const tracks = dirty ? await save.mutateAsync() : draft;
      const signature = JSON.stringify([tracks.audio, scenes, music]);
      const result = await request<{ jobId: string }>('projects/' + projectId + '/run', workspace, 'POST', { steps: ['render'], preview: true });
      return { ...result, signature };
    },
    onSuccess: (result) => {
      setRendered(result);
      return client.invalidateQueries({ queryKey: [workspace] });
    },
  });
  const requested = renderVideos.find((video) => video.pipelineJobId === renderJob && !!renderJob);
  const displayed = renderJob ? requested : renderVideos.find((video) => video.state === 'completed');
  const disabled = !editable || save.isPending || preview.isPending;
  const exportAudio = requested?.state === 'completed' && rendered?.signature === JSON.stringify([draft.audio, scenes, music])
    ? media('files/video/' + requested.id, workspace) : undefined;

  function change(value: Timeline) {
    setPrevious((history) => [...history.slice(-39), draft]);
    setNext([]);
    setDraft(value);
  }

  function setOverlay(index: number, fields: Partial<Overlay>) {
    change({ ...draft, overlays: draft.overlays.map((item, i) => i === index ? { ...item, ...fields } : item) });
  }

  function setAudio(index: number, fields: Partial<AudioClip>) {
    change({ ...draft, audio: draft.audio.map((item, i) => i === index ? { ...item, ...fields } : item) });
  }

  const visualClips = draft.visuals ?? [];
  const visualAssets = visuals.data ?? [];
  function setVisual(index: number, fields: Partial<Visual>) {
    change({ ...draft, visuals: visualClips.map((item, i) => i === index ? { ...item, ...fields } : item) });
  }
  const audioAssets = assets.data?.items.filter((item) => (item.duration ?? 0) >= 0.1) ?? [];
  return <details className="panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Timed visual, audio and text tracks</summary>
    <p>Position picture-in-picture layers, text, and audio in export time. Save track changes before rendering.</p>
    {open && <>
      <div className="button-row" aria-label="Draft playback mode">
        <button type="button" aria-pressed={mode === 'live'} onClick={() => setMode('live')}>Live draft</button>
        <button type="button" aria-pressed={mode === 'exact'} onClick={() => setMode('exact')}>Live draft with exact audio</button>
        <button type="button" aria-pressed={mode === 'rendered'} onClick={() => setMode('rendered')}>FFmpeg preview</button>
      </div>
      {mode === 'exact' && !exportAudio ? <section className="timeline-preview form-fields">
        <h2>Exact draft audio</h2>
        <p role="status">{preview.isPending || renderBusy ? 'Preparing the FFmpeg mix…' : 'Render the current edit to play it with export loudness.'}</p>
        <div><button type="button" disabled={disabled || renderBusy || !scenes.length} onClick={() => preview.mutate()}>
          {dirty ? 'Save tracks and prepare exact audio' : 'Prepare exact audio'}
        </button></div>
        <ErrorMessage error={preview.error ?? requested?.error ?? (renderJob ? renderError : undefined)} />
      </section> : mode !== 'rendered' ? <TimelinePreview workspace={workspace} scenes={scenes} aspect={aspect} timeline={draft} assets={visualAssets} theme={theme} music={music} exportAudio={exportAudio} />
        : <section className="timeline-preview form-fields">
          <h2>FFmpeg preview</h2>
          <p>Review the transitions, audio ducking, and loudness processing used for MP4 export.</p>
          <div><button type="button" disabled={disabled || renderBusy || !scenes.length} onClick={() => preview.mutate()}>
            {dirty ? 'Save tracks and render preview' : 'Render current preview'}
          </button></div>
          <ErrorMessage error={preview.error ?? displayed?.error ?? (renderJob ? renderError : undefined)} />
          {(preview.isPending || (renderJob && renderBusy && displayed?.state !== 'completed')) && <p role="status">Preparing the FFmpeg preview…</p>}
          {!renderJob && displayed?.state === 'completed' && <p role="status">Last rendered preview. Render again to review the current edit.</p>}
          {dirty && displayed?.state === 'completed' && <p role="status">Unsaved track changes are pending.</p>}
          {displayed?.state === 'completed' && <video key={displayed.id} className="editor-rendered-preview" controls playsInline
            preload="metadata" aria-label="FFmpeg preview player" src={media('files/video/' + displayed.id, workspace)} />}
        </section>}
    </>}
    <form className="form-fields seo-fields" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      <fieldset disabled={disabled} className="form-fields">
        <h2>Picture-in-picture layers</h2>
        {!visualAssets.length && <p>Upload an image or video in Media library to add a visual layer.</p>}
        {visualClips.map((item, i) => {
          const source = visualAssets.find((asset) => asset.id === item.assetId);
          return <div className="panel form-fields" key={i}>
            <label>Visual source<select value={item.assetId} onChange={(event) => {
              const asset = visualAssets.find((row) => row.id === event.target.value);
              setVisual(i, { assetId: event.target.value, sourceIn: 0, duration: Math.min(item.duration, asset?.duration ?? item.duration) });
            }}>
              {!source && <option value={item.assetId}>Current asset</option>}
              {visualAssets.map((asset, index) => <option key={asset.id} value={asset.id}>{asset.author || asset.provider + ' ' + asset.kind + ' ' + (index + 1)}</option>)}
            </select></label>
            <div className="form-fields config-grid">
              <label>Timeline start (seconds)<input type="number" required min={0} max={7200} step="any" value={item.start} onChange={(event) => setVisual(i, { start: Number(event.target.value) })} /></label>
              <label>Duration (seconds)<input type="number" required min={0.1} max={7200} step="any" value={item.duration} onChange={(event) => setVisual(i, { duration: Number(event.target.value) })} /></label>
              {source?.kind === 'video' && <label>Video source start (seconds)<input type="number" required min={0} max={7200} step="any" value={item.sourceIn} onChange={(event) => setVisual(i, { sourceIn: Number(event.target.value) })} /></label>}
              <label>Width ({Math.round(item.width * 100)}%)<input type="range" min={0.15} max={0.8} step={0.01} value={item.width} onChange={(event) => setVisual(i, { width: Number(event.target.value) })} /></label>
              <label>Crop zoom ({Math.round((item.cropZoom ?? 1) * 100)}%)<input type="range" min={1} max={3} step={0.05} value={item.cropZoom ?? 1} onChange={(event) => setVisual(i, { cropZoom: Number(event.target.value) })} /></label>
              {(item.cropZoom ?? 1) > 1 && <>
                <label>Crop horizontal position<input type="range" min={0} max={1} step={0.01} value={item.cropX ?? 0.5} onChange={(event) => setVisual(i, { cropX: Number(event.target.value) })} /></label>
                <label>Crop vertical position<input type="range" min={0} max={1} step={0.01} value={item.cropY ?? 0.5} onChange={(event) => setVisual(i, { cropY: Number(event.target.value) })} /></label>
              </>}
              <details>
                <summary>Crop edges and effects</summary>
                <div className="form-fields">
                  {cropSides.map((side) => <label key={side}>Crop {side} (%)<input type="range" min={0} max={45} step={1}
                    value={Math.round((item.cropEdges?.[side] ?? 0) * 100)}
                    onChange={(event) => setVisual(i, { cropEdges: { ...item.cropEdges, [side]: Number(event.target.value) / 100 } })} /></label>)}
                  <label>Layer opacity (%)<input type="range" min={0} max={100} step={1} value={Math.round((item.opacity ?? 1) * 100)}
                    onChange={(event) => setVisual(i, { opacity: Number(event.target.value) / 100 })} /></label>
                  <label className="workflow-check"><input type="checkbox" checked={item.monochrome ?? false}
                    onChange={(event) => setVisual(i, { monochrome: event.target.checked })} /> Monochrome</label>
                </div>
              </details>
              <label>Rotation (degrees)<input type="number" min={0} max={359} step={1} required value={item.rotation ?? 0} onChange={(event) => setVisual(i, { rotation: Number(event.target.value) })} /></label>
              <label>Placement<select value={item.position ? 'custom' : item.corner} onChange={(event) => setVisual(i, event.target.value === 'custom' ? { position: { x: 0.5, y: 0.5 } } : { position: undefined, corner: event.target.value as Visual['corner'] })}>{['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center'].map((corner) => <option key={corner}>{corner}</option>)}<option value="custom">Custom position</option></select></label>
              {item.position && <>
                <label>Horizontal position<input aria-label="Horizontal layer position" type="range" min={0} max={1} step={0.01} value={item.position.x} onChange={(event) => setVisual(i, { position: { x: Number(event.target.value), y: item.position!.y } })} /></label>
                <label>Vertical position<input aria-label="Vertical layer position" type="range" min={0} max={1} step={0.01} value={item.position.y} onChange={(event) => setVisual(i, { position: { x: item.position!.x, y: Number(event.target.value) } })} /></label>
              </>}
            </div>
            <div><button type="button" onClick={() => change({ ...draft, visuals: visualClips.filter((_, index) => index !== i) })}>Remove visual layer</button></div>
          </div>;
        })}
        <div><button type="button" disabled={!visualAssets.length || visualClips.length >= 8} onClick={() => {
          const asset = visualAssets[0];
          if (asset) change({ ...draft, visuals: [...visualClips, { assetId: asset.id, start: 0, duration: Math.min(asset.duration ?? 3, 3), sourceIn: 0, width: 0.3, corner: 'bottom-right' }] });
        }}>Add visual layer</button></div>
        <h2>Text overlays</h2>
        {draft.overlays.map((item, i) => <div className="panel form-fields" key={i}>
          <label>Overlay text<input value={item.text} required maxLength={150} onChange={(event) => setOverlay(i, { text: event.target.value })} /></label>
          <div className="form-fields config-grid">
            <label>Start (seconds)<input type="number" required min={0} max={7200} step="any" value={item.start} onChange={(event) => setOverlay(i, { start: Number(event.target.value) })} /></label>
            <label>Duration (seconds)<input type="number" required min={0.1} max={7200} step="any" value={item.duration} onChange={(event) => setOverlay(i, { duration: Number(event.target.value) })} /></label>
            <label>Position<select value={item.position} onChange={(event) => setOverlay(i, { position: event.target.value as Overlay['position'] })}><option value="top">Top</option><option value="center">Center</option><option value="bottom">Bottom</option></select></label>
          </div>
          <div><button type="button" onClick={() => change({ ...draft, overlays: draft.overlays.filter((_, index) => index !== i) })}>Remove overlay</button></div>
        </div>)}
        <div><button type="button" disabled={draft.overlays.length >= 30} onClick={() => change({ ...draft, overlays: [...draft.overlays, { text: '', start: 0, duration: 3, position: 'top' }] })}>Add text overlay</button></div>
        <h2>Audio clips</h2>
        {!audioAssets.length && <p>Upload an audio file in Media library to add a timed clip.</p>}
        {draft.audio.map((item, i) => <div className="panel form-fields" key={i}>
          <label>Audio source<select required value={item.assetId} onChange={(event) => {
            const selected = audioAssets.find((asset) => asset.id === event.target.value);
            setAudio(i, { assetId: event.target.value, sourceIn: 0, duration: Math.min(item.duration, selected?.duration ?? item.duration) });
          }}>
            {!audioAssets.some((asset) => asset.id === item.assetId) && <option value={item.assetId}>Current asset</option>}
            {audioAssets.map((asset, index) => <option key={asset.id} value={asset.id}>{asset.author || asset.provider + ' audio ' + (index + 1)} · {asset.duration}s</option>)}
          </select></label>
          <div className="form-fields config-grid">
            <label>Timeline start (seconds)<input type="number" required min={0} max={7200} step="any" value={item.start} onChange={(event) => setAudio(i, { start: Number(event.target.value) })} /></label>
            <label>Source start (seconds)<input type="number" required min={0} max={7200} step="any" value={item.sourceIn} onChange={(event) => setAudio(i, { sourceIn: Number(event.target.value) })} /></label>
            <label>Duration (seconds)<input type="number" required min={0.1} max={7200} step="any" value={item.duration} onChange={(event) => setAudio(i, { duration: Number(event.target.value) })} /></label>
            <label>Volume (0–1)<input type="number" required min={0} max={1} step="any" value={item.volume} onChange={(event) => setAudio(i, { volume: Number(event.target.value) })} /></label>
          </div>
          <div><button type="button" onClick={() => change({ ...draft, audio: draft.audio.filter((_, index) => index !== i) })}>Remove audio clip</button></div>
        </div>)}
        <div><button type="button" disabled={!audioAssets.length || draft.audio.length >= 12} onClick={() => {
          const asset = audioAssets[0];
          if (asset?.duration) change({ ...draft, audio: [...draft.audio, { assetId: asset.id, start: 0, duration: Math.min(5, asset.duration), sourceIn: 0, volume: 0.25 }] });
        }}>Add audio clip</button></div>
      </fieldset>
      <ErrorMessage error={assets.error ?? visuals.error ?? save.error} />
      {editable && <div className="button-row">
        <button className="primary" disabled={disabled || !dirty}>Save tracks</button>
        <button type="button" disabled={disabled || !previous.length} onClick={() => {
          setNext([...next, draft]); setDraft(previous[previous.length - 1]); setPrevious(previous.slice(0, -1));
        }}>Undo</button>
        <button type="button" disabled={disabled || !next.length} onClick={() => {
          setPrevious([...previous, draft]); setDraft(next[next.length - 1]); setNext(next.slice(0, -1));
        }}>Redo</button>
      </div>}
    </form>
  </details>;
}
