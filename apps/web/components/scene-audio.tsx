'use client';

import { useEffect, useRef, useState } from 'react';

export default function SceneAudio({ src }: { src: string }) {
  const pending = useRef<AbortController | null>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [progress, setProgress] = useState(0);
  const [loading, setLoading] = useState(false);
  const [issue, setIssue] = useState(false);

  useEffect(() => () => pending.current?.abort(), []);

  async function loadWaveform() {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setLoading(true);
    setIssue(false);
    let context: AudioContext | undefined;
    try {
      const response = await fetch(src, { signal: request.signal });
      if (!response.ok) throw new Error('Audio unavailable');
      context = new AudioContext();
      const decoded = await context.decodeAudioData(await response.arrayBuffer());
      const samples = decoded.getChannelData(0);
      const bins = Array.from({ length: 96 }, (_, index) => {
        const start = Math.floor(index * samples.length / 96);
        const stop = Math.floor((index + 1) * samples.length / 96);
        let peak = 0;
        for (let position = start; position < stop; position++) peak = Math.max(peak, Math.abs(samples[position]));
        return peak;
      });
      if (!request.signal.aborted) setPeaks(bins);
    } catch {
      if (!request.signal.aborted) setIssue(true);
    } finally {
      if (context) void context.close().catch(() => undefined);
      if (!request.signal.aborted) setLoading(false);
    }
  }

  return <div className="form-fields">
    <audio controls preload="none" onTimeUpdate={(event) => {
      const { currentTime, duration } = event.currentTarget;
      setProgress(Number.isFinite(duration) && duration > 0 ? currentTime / duration : 0);
    }} aria-label="Current scene narration" src={src} />
    {peaks.length ? <svg role="img" aria-label="Scene narration waveform" viewBox="0 0 192 40" width="100%" height="40" preserveAspectRatio="none">
      {peaks.map((peak, index) => {
        const height = Math.max(1, Math.min(1, peak) * 38);
        return <rect key={index} x={index * 2} y={(40 - height) / 2} width={1} height={height} className="waveform-bar" fill={index / peaks.length < progress ? 'var(--accent)' : 'var(--muted)'} />;
      })}
    </svg> : <div><button type="button" disabled={loading} onClick={loadWaveform}>{loading ? 'Loading waveform…' : 'Show waveform'}</button></div>}
    {issue && <p role="alert">Could not load the narration waveform.</p>}
  </div>;
}
