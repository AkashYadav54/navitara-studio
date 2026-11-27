'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { sceneStarts, videoThemeBackground } from '@navitara/shared';
import type { CSSProperties } from 'react';
import type { Timeline, Visual } from './track-editor';
import { media } from './studio-api';
import { createDraftAudioMix, type DraftAudioMix } from './draft-audio-mix';

export type PreviewScene = {
  id: string; duration: number; transition: string; mediaAssetId: string | null;
  mediaIn?: number; sourceAudio?: boolean; narrationVolume?: number;
  voiceGenerationId: string | null;
};
export type PreviewAsset = { id: string; kind: 'video' | 'image'; duration: number | null; width?: number; height?: number };

const bounds: Record<Visual['corner'], [number, number]> = {
  'top-left': [0, 0], 'top-right': [1, 0], 'bottom-left': [0, 1], 'bottom-right': [1, 1], center: [0.5, 0.5],
};
const activeAt = (item: { start: number; duration: number }, time: number) => time >= item.start && time < item.start + item.duration;

const dissolveMasks = new Map<number, string>();

function dissolveMask(progress: number) {
  const frame = Math.round(progress * 30);
  const cached = dissolveMasks.get(frame);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 54;
  const context = canvas.getContext('2d');
  if (!context) return undefined;
  const pixels = context.createImageData(canvas.width, canvas.height);
  let seed = 76543;
  for (let index = 3; index < pixels.data.length; index += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels.data[index] = seed / 0x100000000 < frame / 30 ? 255 : 0;
  }
  context.putImageData(pixels, 0, 0);
  const mask = 'url(' + canvas.toDataURL() + ')';
  dissolveMasks.set(frame, mask);
  return mask;
}

function smoothstep(start: number, end: number, value: number) {
  const t = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

function transitionLayer(kind: string, progress: number, incoming: boolean): CSSProperties {
  const percent = progress * 100;
  switch (kind) {
    case 'fadeblack': {
      const outgoing = 1 - progress;
      const incomingWeight = progress * (1 - smoothstep(0.2, 1, outgoing));
      const outgoingWeight = outgoing * smoothstep(0.8, 1, outgoing);
      return { opacity: incoming ? incomingWeight : outgoingWeight / Math.max(0.001, 1 - incomingWeight) };
    }
    case 'wipeleft': return incoming ? { clipPath: 'inset(0 0 0 ' + (100 - percent) + '%)' } : {};
    case 'slideleft': return { transform: 'translateX(' + (incoming ? 100 - percent : -percent) + '%)' };
    case 'circleopen': {
      if (!incoming) return {};
      const edge = 300 * progress - 150;
      return { maskImage: 'radial-gradient(circle farthest-corner, black ' + edge + '%, rgba(0,0,0,.844) ' + (edge + 25) +
        '%, rgba(0,0,0,.156) ' + (edge + 75) + '%, transparent ' + (edge + 100) + '%)' };
    }
    case 'dissolve': {
      if (!incoming) return {};
      const maskImage = typeof document === 'undefined' ? undefined : dissolveMask(progress);
      return maskImage ? { maskImage, maskSize: '100% 100%' } : { opacity: progress };
    }
    default: return incoming ? { opacity: progress } : {};
  }
}

function TimedMedia({ src, time, playing, audio, loop = false, volume = 1, style, mix }: {
  src: string; time: number; playing: boolean; audio?: boolean; loop?: boolean; volume?: number; style?: CSSProperties; mix?: DraftAudioMix;
}) {
  const node = useRef<HTMLMediaElement>(null);
  function sync(element: HTMLMediaElement | null) {
    if (!element || element.readyState < 1) return;
    const target = Number.isFinite(element.duration) ? (loop && element.duration > 0 ? time % element.duration : Math.min(time, Math.max(0, element.duration - 0.04))) : time;
    if (Math.abs(element.currentTime - target) > (playing ? 0.2 : 0.02)) element.currentTime = target;
  }

  useEffect(() => {
    if (audio && mix && node.current) return mix.attach(node.current, loop);
  }, [audio, mix, loop]);

  useEffect(() => { sync(node.current); }, [time, playing, src, loop]);
  useEffect(() => {
    const element = node.current;
    if (!element) return;
    element.volume = volume;
    if (playing) void element.play().catch(() => undefined);
    else element.pause();
  }, [src, playing, volume]);

  return audio
    ? <audio loop={loop} ref={node as React.Ref<HTMLAudioElement>} src={src} preload="metadata" onLoadedMetadata={(event) => sync(event.currentTarget)} />
    : <video ref={node as React.Ref<HTMLVideoElement>} src={src} preload="metadata" onLoadedMetadata={(event) => sync(event.currentTarget)} muted={volume === 0} playsInline style={style} />;
}

export default function TimelinePreview({ workspace, aspect, timeline, scenes, assets, music, theme, exportAudio }: {
  exportAudio?: string;
  workspace: string; aspect: string; timeline: Timeline; scenes: PreviewScene[]; assets: PreviewAsset[]; theme?: string; music?: { assetId: string; volume: number };
}) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [mix, setMix] = useState<DraftAudioMix>();
  const mixer = useRef<Promise<DraftAudioMix> | undefined>(undefined);
  useEffect(() => () => { void mixer.current?.then((value) => value.stop()).catch(() => undefined); }, []);
  const sceneTimes = useMemo(() => sceneStarts(scenes).map((start, index) => ({ ...scenes[index], start })), [scenes]);
  const assetMap = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const last = sceneTimes.at(-1);
  const duration = last ? last.start + last.duration : Math.max(0, ...[...timeline.overlays, ...timeline.audio, ...(timeline.visuals ?? [])].map((item) => item.start + item.duration));
  const now = Math.min(time, duration);

  useEffect(() => {
    if (!playing || duration <= 0) return;
    let previous = performance.now();
    let frame = 0;
    function update(timestamp: number) {
      if (timestamp - previous >= 30) {
        const elapsed = (timestamp - previous) / 1000;
        previous = timestamp;
        setTime((current) => Math.min(current + elapsed, duration));
      }
      frame = requestAnimationFrame(update);
    }
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [duration, playing]);
  useEffect(() => { if (playing && now >= duration) setPlaying(false); }, [duration, now, playing]);

  const scene = sceneTimes.findLast((item) => activeAt(item, Math.min(now, Math.max(0, duration - 0.001))));
  const sceneIndex = scene ? sceneTimes.indexOf(scene) : -1;
  const previousScene = sceneIndex > 0 ? sceneTimes[sceneIndex - 1] : undefined;
  const overlap = previousScene && scene ? previousScene.start + previousScene.duration - scene.start : 0;
  const transitioning = !!scene && !!previousScene && overlap > 0.001 && now < scene.start + overlap;

  const ratio = aspect === '9:16' ? 9 / 16 : aspect === '1:1' ? 1 : 16 / 9;
  const mediaPath = (id: string) => media('files/asset/' + id, workspace);
  return <section className="timeline-preview">
    <h2>Live draft preview</h2>
    <div className="draft-monitor" style={{ backgroundColor: '#000', aspectRatio: ratio, width: 'min(100%, 490px, ' + 55 * ratio + 'vh)' }}>
      {(transitioning ? [previousScene, scene] : [scene]).map((item, index) => {
        if (!item) return null;
        const asset = item.mediaAssetId ? assetMap.get(item.mediaAssetId) : undefined;
        const style = transitioning ? transitionLayer(previousScene!.transition, Math.max(0, (now - scene!.start) / overlap), index === 1) : undefined;
        const elapsed = (item.mediaIn ?? 0) + Math.max(0, now - item.start);
        return <div key={item.id} style={{ position: 'absolute', inset: 0, background: videoThemeBackground(theme), ...style }}>
          {asset?.kind === 'image' && <img className="draft-background" src={mediaPath(asset.id)} alt="" />}
          {asset?.kind === 'video' && <TimedMedia key={asset.id} src={mediaPath(asset.id)}
            time={asset.duration ? elapsed % asset.duration : elapsed} playing={playing}
            volume={0}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />}
        </div>;
      })}
      {(timeline.visuals ?? []).map((layer, index) => {
        const asset = assetMap.get(layer.assetId);
        if (!asset || !activeAt(layer, now)) return null;
        const [x, y] = layer.position ? [layer.position.x, layer.position.y] : bounds[layer.corner];
        const rotation = layer.rotation ?? 0;
        const { left = 0, right = 0, top = 0, bottom = 0 } = layer.cropEdges ?? {};
        const zoom = layer.cropZoom ?? 1;
        const visibleWidth = (1 - left - right) / zoom;
        const visibleHeight = (1 - top - bottom) / zoom;
        const cropLeft = (1 - 1 / zoom) * (layer.cropX ?? 0.5) + left / zoom;
        const cropTop = (1 - 1 / zoom) * (layer.cropY ?? 0.5) + top / zoom;
        const originalShape = asset.width && asset.height ? asset.width / asset.height : ratio;
        const sourceShape = originalShape * visibleWidth / visibleHeight;
        const radians = rotation * Math.PI / 180;
        const sin = Math.abs(Math.sin(radians)), cos = Math.abs(Math.cos(radians));
        const rotatedWidth = sourceShape * cos + sin;
        const rotatedHeight = sourceShape * sin + cos;
        const shape = rotatedWidth / rotatedHeight;
        const width = Math.min(layer.width, 0.8 * shape / ratio);
        const margin = layer.position || layer.corner === 'center' ? 0 : 3;
        const style: CSSProperties = {
          position: 'absolute', width: width * 100 + '%', left: (x * 100 + (1 - 2 * x) * margin) + '%',
          top: (y * 100 + (1 - 2 * y) * margin * ratio) + '%',
          opacity: layer.opacity ?? 1, filter: layer.monochrome ? 'grayscale(1)' : undefined,
          transform: 'translate(' + -x * 100 + '%, ' + -y * 100 + '%)',
        };
        if (!rotation && visibleWidth === 1 && visibleHeight === 1) return asset.kind === 'image'
          ? <img key={index + ':' + asset.id} src={mediaPath(asset.id)} style={style} alt="" />
          : <TimedMedia key={index + ':' + asset.id} src={mediaPath(asset.id)} time={layer.sourceIn + now - layer.start} playing={playing} volume={0} style={style} />;
        const inner: CSSProperties = {
          position: 'absolute', top: '50%', left: '50%', objectFit: 'contain',
          width: 100 * sourceShape / rotatedWidth + '%',
          height: 100 / rotatedHeight + '%',
          transform: 'translate(-50%, -50%) rotate(' + rotation + 'deg)', overflow: 'hidden',
        };
        const cropStyle: CSSProperties = {
          position: 'absolute', width: 100 / visibleWidth + '%', height: 100 / visibleHeight + '%', maxWidth: 'none', maxHeight: 'none',
          left: -cropLeft / visibleWidth * 100 + '%',
          top: -cropTop / visibleHeight * 100 + '%',
        };
        return <div key={index + ':' + asset.id} style={{ ...style, aspectRatio: shape, overflow: 'hidden' }}>
          <div style={inner}>
            {asset.kind === 'image'
              ? <img src={mediaPath(asset.id)} style={cropStyle} alt="" />
              : <TimedMedia src={mediaPath(asset.id)} time={layer.sourceIn + now - layer.start} playing={playing} volume={0} style={cropStyle} />}
          </div>
        </div>;
      })}
      {timeline.overlays.map((overlay, index) => activeAt(overlay, now) && <span className={'draft-text ' + overlay.position} key={index}>{overlay.text}</span>)}
    </div>
    {exportAudio ? <TimedMedia key={exportAudio} audio src={exportAudio} time={now} playing={playing} /> : <>
    {sceneTimes.filter((item) => activeAt(item, now)).map((item) => {
      const elapsed = now - item.start;
      const volume = item.narrationVolume ?? 1;
      const source = item.mediaAssetId && assetMap.get(item.mediaAssetId);
      return <div key={item.id}>
        {item.voiceGenerationId && <TimedMedia audio mix={mix} src={media('files/voice/' + item.voiceGenerationId, workspace)}
          time={elapsed} playing={playing} volume={volume} />}
        {item.sourceAudio && source && source.kind === 'video' && <TimedMedia audio mix={mix} src={mediaPath(source.id)}
          time={(item.mediaIn ?? 0) + elapsed} playing={playing} volume={volume} />}
      </div>;
    })}
    {music && <TimedMedia audio mix={mix} loop src={mediaPath(music.assetId)} time={now} playing={playing} volume={music.volume} />}
    {timeline.audio.map((clip, index) => activeAt(clip, now) && <TimedMedia key={index + ':' + clip.assetId} audio mix={mix} src={mediaPath(clip.assetId)} time={clip.sourceIn + now - clip.start} playing={playing} volume={clip.volume} />)}
    </>}
    <div className="draft-controls">
      <button type="button" disabled={duration <= 0} onClick={() => {
        if (!playing && now >= duration) setTime(0);
        if (!playing && !exportAudio && music && !mixer.current && typeof AudioContext !== 'undefined') {
          mixer.current = createDraftAudioMix();
          void mixer.current.then(setMix).catch(() => { mixer.current = undefined; });
        }
        setPlaying(!playing);
      }}>{playing ? 'Pause draft' : 'Play draft'}</button>
      <input aria-label="Draft preview playhead" type="range" min={0} max={duration || 1} step={0.01} value={now} disabled={duration <= 0} onChange={(event) => setTime(Number(event.target.value))} />
      <output>{now.toFixed(1)}s / {duration.toFixed(1)}s</output>
    </div>
    <p className="small">{exportAudio ? 'Playing the FFmpeg audio mix for this edit.' : 'Playing the browser audio mix. Render an FFmpeg preview to match export loudness in the live draft.'}</p>
  </section>;
}
