module.exports = async function runEditorControls(page, origin) {
  const id = '11111111-1111-4111-8111-111111111111';
  const image = '22222222-2222-4222-8222-222222222222';
  const variant = '33333333-3333-4333-8333-333333333333';
  const soundtrack = '44444444-4444-4444-8444-444444444444';
  const sampleRate = 8000, samples = sampleRate * 7;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.sin(i * 2 * Math.PI * 440 / sampleRate) * 12000, 44 + i * 2);
  await page.addInitScript(() => {
    const original = AudioParam.prototype.setTargetAtTime;
    AudioParam.prototype.setTargetAtTime = function (value, time, constant) {
      if (value < 0.8 && constant === 0.02) window.__draftMusicDucked = true;
      return original.call(this, value, time, constant);
    };
  });
  const timeline = { audio: [], overlays: [], visuals: [{ assetId: image, start: 0, duration: 5, sourceIn: 0, width: 0.4, corner: 'center' }] };
  const project = { id, title: 'Local editor fixture', topic: 'Editing', status: 'draft', progress: 0, aspect: '16:9', resolution: '720p', config: { timeline, musicAssetId: soundtrack, musicVolume: 0.3 } };
  const details = { project, scenes: [{ id: 'scene-1', title: 'Opening', narration: 'Test narration', visual: '', duration: 7, transition: 'none', onScreenText: '', needsVerification: false, voiceGenerationId: soundtrack, mediaAssetId: null, sources: [] }], videos: [{ id: 'old-preview', pipelineJobId: 'old-job', state: 'completed', preview: true }] };
  let saved = [{ id: 'design-1', name: 'Starter design', design: { theme: 'Night', backgroundAssetId: null, layers: [{ text: 'Starter', font: 'Arial', size: 90, color: '#ffffff', x: 90, y: 520 }] } }];
  let payload;
  await page.route('**/api/studio/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (p.endsWith(soundtrack)) return route.fulfill({ body: wav, contentType: 'audio/wav' });
    if (p.endsWith('/timeline') && req.method() === 'PUT') {
      payload = req.postDataJSON();
      return route.fulfill({ json: payload });
    }
    if (p.endsWith('/run') && req.method() === 'POST') {
      const options = req.postDataJSON();
      if (payload?.visuals[0].opacity !== 0.55 || options.steps?.join(',') !== 'render' || options.preview !== true) {
        return route.fulfill({ status: 400, json: { message: 'The edit must be saved before requesting a preview' } });
      }
      details.videos.push({ id: 'current-preview', pipelineJobId: 'current-job', state: 'completed', preview: true });
      return route.fulfill({ json: { jobId: 'current-job' } });
    }
    if (p.endsWith('/thumbnail-designs') && req.method() === 'POST') {
      const item = { id: 'design-2', ...req.postDataJSON() };
      saved = [...saved, item];
      return route.fulfill({ json: item });
    }
    const value = p.endsWith('/auth/refresh') ? { user: { name: 'QA' }, workspaces: [{ id, name: 'Test studio', role: 'owner' }] }
      : p.endsWith('/workspace/summary') ? { stats: { projects: 1, videosGenerated: 0, queued: 0, published: 0 }, credits: { used: 0, budget: 100 }, week: [], worker: { status: 'ok' } }
      : p.endsWith('/projects') ? { items: [project], total: 1 }
      : p.endsWith('/projects/' + id) ? details
      : p.endsWith('/thumbnail-designs') ? saved
      : p.endsWith('/short-variants') ? [{ id: variant, title: 'Automatic variant', duration: 7 }]
      : p.endsWith('/media/library') ? { items: url.searchParams.get('kind') === 'image' ? [{ id: image, kind: 'image', duration: null, width: 800, height: 600, author: 'Fixture', title: 'Fixture image' }] : url.searchParams.get('kind') === 'music' ? [{ id: soundtrack, duration: 7 }] : [] }
      : p.endsWith('/chapters') ? { chapters: [] }
      : p.endsWith('/workspace/calendar') ? { entries: [] }
      : p.endsWith('/youtube/channels') ? { configured: false, channels: [] }
      : [];
    return route.fulfill({ json: value });
  });
  await page.goto(new URL('/projects/' + id, origin).toString());
  await page.getByRole('heading', { name: 'Local editor fixture', exact: true }).waitFor();
  await page.getByText('Timed visual, audio and text tracks', { exact: true }).click();
  await page.getByRole('button', { name: 'Play draft', exact: true }).click();
  await page.waitForFunction(() => window.__draftMusicDucked === true);
  await page.getByRole('button', { name: 'Pause draft', exact: true }).click();
  await page.getByText('Crop edges and effects', { exact: true }).click();
  await page.getByRole('slider', { name: 'Crop right (%)', exact: true }).fill('20');
  await page.getByRole('slider', { name: 'Layer opacity (%)', exact: true }).fill('65');
  await page.getByRole('checkbox', { name: 'Monochrome', exact: true }).check();
  await Promise.all([page.waitForResponse((response) => response.url().endsWith('/timeline')), page.getByRole('button', { name: 'Save tracks' }).click()]);
  if (payload?.visuals[0].cropEdges.right !== 0.2 || payload.visuals[0].opacity !== 0.65 || !payload.visuals[0].monochrome) throw Error('Layer settings were not sent');
  await page.getByRole('slider', { name: 'Layer opacity (%)', exact: true }).fill('55');
  await page.getByRole('button', { name: 'FFmpeg preview', exact: true }).click();
  await page.getByRole('button', { name: 'Save tracks and render preview', exact: true }).click();
  const player = page.getByLabel('FFmpeg preview player');
  await player.waitFor();
  await page.waitForFunction(() => document.querySelector('video[aria-label="FFmpeg preview player"]')?.src.includes('/current-preview'));
  await page.getByRole('button', { name: 'Live draft', exact: true }).click();
  const exportAudio = page.locator('audio[src*="/current-preview"]');
  await exportAudio.waitFor({ state: 'attached' });
  await page.getByRole('slider', { name: 'Layer opacity (%)', exact: true }).fill('50');
  if (!await exportAudio.count()) throw Error('A visual-only edit discarded the matching FFmpeg mix');
  await page.getByRole('button', { name: 'Add audio clip' }).click();
  await exportAudio.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Live draft with exact audio', exact: true }).click();
  await page.getByRole('button', { name: 'Save tracks and prepare exact audio' }).waitFor();
  if (await page.getByRole('button', { name: 'Play draft', exact: true }).count()) {
    throw Error('Exact mode allowed playback without a matching FFmpeg mix');
  }
  await page.getByRole('button', { name: 'Live draft', exact: true }).click();
  const shorts = page.getByText('Build a Short from these scenes', { exact: true });
  if (await shorts.count() !== 1) throw Error('Saving tracks duplicated the Shorts panel');
  await shorts.click();
  await page.getByRole('button', { name: 'Create automatic variants' }).click();
  await page.getByRole('link', { name: 'Automatic variant' }).waitFor();
  await page.getByRole('link', { name: 'Thumbnail studio', exact: true }).click();
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption({ label: 'Local editor fixture' });
  await page.getByRole('combobox', { name: 'Saved design' }).selectOption({ label: 'Starter design' });
  await page.getByRole('button', { name: 'Duplicate design' }).click();
  await page.getByRole('button', { name: 'Save design' }).click();
  await page.getByText('Design saved.', { exact: true }).waitFor();
  if (saved.length !== 2 || saved[1].name !== 'Starter design copy' || saved[1].design.layers[0].text !== 'Starter') throw Error('Thumbnail duplication changed the source or lost layers');
  return 'Draft audio ducking, saved FFmpeg preview, Shorts variants, and thumbnail duplication passed with fixtures.';
};
