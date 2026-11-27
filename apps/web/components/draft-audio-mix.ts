export type DraftAudioMix = {
  attach: (element: HTMLMediaElement, soundtrack: boolean) => () => void;
  stop: () => void;
};

export async function createDraftAudioMix(): Promise<DraftAudioMix> {
  const context = new AudioContext();
  try { await context.resume(); }
  catch (error) { await context.close(); throw error; }
  const voice = context.createAnalyser();
  const music = context.createGain();
  const master = context.createDynamicsCompressor();
  voice.fftSize = 2048;
  master.threshold.value = -8;
  master.knee.value = 4;
  master.ratio.value = 4;
  master.attack.value = 0.01;
  master.release.value = 0.25;
  voice.connect(master);
  music.connect(master);
  master.connect(context.destination);

  const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
  const samples = new Float32Array(voice.fftSize);
  let frame = 0;
  function update() {
    voice.getFloatTimeDomainData(samples);
    const rms = Math.sqrt(samples.reduce((energy, sample) => energy + sample * sample, 0) / samples.length);
    const threshold = 0.03;
    const gain = rms > threshold ? (threshold / rms) ** (1 - 1 / 8) : 1;
    music.gain.setTargetAtTime(gain, context.currentTime, gain < music.gain.value ? 0.02 : 0.4);
    frame = requestAnimationFrame(update);
  }
  frame = requestAnimationFrame(update);
  return {
    attach(element, soundtrack) {
      let source = sources.get(element);
      if (!source) {
        source = context.createMediaElementSource(element);
        sources.set(element, source);
      }
      const destination = soundtrack ? music : voice;
      source.connect(destination);
      return () => { try { source.disconnect(destination); } catch { /* already disconnected */ } };
    },
    stop() {
      cancelAnimationFrame(frame);
      void context.close().catch(() => undefined);
    },
  };
}
