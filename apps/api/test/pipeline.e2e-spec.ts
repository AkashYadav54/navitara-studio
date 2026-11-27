/**
 * End-to-end tests against a RUNNING stack (API :4100, media-worker :8100, Postgres, Redis).
 *   npm run infra:up && npm run dev:api  (+ media worker)   then   npm run test:e2e
 * No third-party API keys are needed: it uses a custom script, so no LLM/TTS/stock calls are made.
 */
const BASE = process.env.E2E_URL ?? 'http://localhost:4100';

async function api(path: string, opts: { method?: string; token?: string; ws?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(BASE + path, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.ws ? { 'x-workspace-id': opts.ws } : {}), ...opts.headers },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, headers: res.headers, text };
}

const uid = () => Math.random().toString(36).slice(2, 10);
async function signup() {
  const r = await api('/auth/register', { body: { email: `e2e_${uid()}@test.dev`, password: 'Passw0rd!long', name: 'E2E' } });
  expect(r.status).toBe(201);
  return { token: r.json.accessToken as string, refresh: r.json.refreshToken as string, ws: r.json.workspaces[0].id as string };
}
async function waitFor(token: string, ws: string, id: string, until: string[], ms = 120_000) {
  const t0 = Date.now();
  for (;;) {
    const r = await api(`/projects/${id}`, { token, ws });
    if (until.includes(r.json.project.status)) return r.json;
    if (Date.now() - t0 > ms) throw new Error(`timeout, last status ${r.json.project.status}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

describe('auth & isolation', () => {
  it('rejects anonymous access', async () => {
    expect((await api('/projects')).status).toBe(401);
    expect((await api('/projects', { token: 'garbage' })).status).toBe(401);
  });

  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const u = await signup();
    const r1 = await api('/auth/refresh', { body: { refreshToken: u.refresh } });
    expect(r1.status).toBe(201);
    const replay = await api('/auth/refresh', { body: { refreshToken: u.refresh } });   // old token replayed
    expect(replay.status).toBe(401);
    const afterReuse = await api('/auth/refresh', { body: { refreshToken: r1.json.refreshToken } });   // family now dead
    expect(afterReuse.status).toBe(401);
  });

  it('enforces workspace isolation', async () => {
    const a = await signup(), b = await signup();
    const p = await api('/projects', { token: a.token, ws: a.ws, body: { title: 'Secret project', topic: 'private topic' } });
    expect(p.status).toBe(201);
    expect((await api(`/projects/${p.json.id}`, { token: b.token, ws: b.ws })).status).toBe(404);       // own workspace, not theirs
    expect((await api(`/projects/${p.json.id}`, { token: b.token, ws: a.ws })).status).toBe(403);       // someone else's workspace
    expect((await api('/projects', { token: b.token, ws: b.ws })).json.total).toBe(0);
  });

  it('validates input', async () => {
    const u = await signup();
    expect((await api('/projects', { token: u.token, ws: u.ws, body: { title: 'x', topic: 'y' } })).status).toBe(400);
    expect((await api('/projects', { token: u.token, ws: u.ws, body: { title: 'Valid title', topic: 'valid topic', aspect: '4:3' } })).status).toBe(400);
  });
});

describe('credentials', () => {
  it('stores keys encrypted and never returns them', async () => {
    const u = await signup();
    const key = 'gsk_TESTKEY1234567890abcdefXYZ9';
    expect((await api('/integrations/groq', { method: 'PUT', token: u.token, ws: u.ws, body: { key } })).status).toBe(200);
    const list = await api('/integrations', { token: u.token, ws: u.ws });
    expect(list.text).not.toContain(key);
    const groq = list.json.find((p: any) => p.id === 'groq');
    expect(groq.configured).toBe(true);
    expect(groq.credential.last4).toBe('XYZ9');
  });

  it('reports a not-configured provider as a typed, actionable error', async () => {
    const u = await signup();
    const r = await api('/integrations/pexels/test', { method: 'POST', token: u.token, ws: u.ws });
    expect(r.status).toBe(412);
    expect(r.json.code).toBe('pexels_not_configured');
  });
});

describe('video pipeline (real FFmpeg)', () => {
  const script = 'The ocean covers most of our planet and hides countless mysteries.\n\nDeep below the surface, strange creatures glow in total darkness.\n\nExploring it is one of humanity\'s greatest challenges.';

  it('renders a preview from a custom script, streams it with range support, and exposes subtitles', async () => {
    const u = await signup();
    const p = (await api('/projects', { token: u.token, ws: u.ws, body: { title: 'Ocean mysteries', topic: 'Ocean', customScript: script, targetDuration: 30, config: { captionStyle: 'karaoke' } } })).json;
    expect((await api(`/projects/${p.id}/run`, { token: u.token, ws: u.ws, body: { steps: ['script', 'render'], preview: true } })).status).toBe(201);
    const done = await waitFor(u.token, u.ws, p.id, ['completed', 'failed']);
    expect(done.project.error).toBeNull();
    expect(done.project.status).toBe('completed');
    expect(done.scenes).toHaveLength(3);
    const v = done.videos[0];
    expect(v.state).toBe('completed');
    expect(v.duration).toBeGreaterThan(5);

    const full = await fetch(`${BASE}/files/video/${v.id}`, { headers: { authorization: `Bearer ${u.token}`, 'x-workspace-id': u.ws } });
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toBe('video/mp4');
    const bytes = Buffer.from(await full.arrayBuffer());
    expect(bytes.subarray(4, 8).toString()).toBe('ftyp');                       // real MP4 container

    const part = await fetch(`${BASE}/files/video/${v.id}`, { headers: { authorization: `Bearer ${u.token}`, 'x-workspace-id': u.ws, range: 'bytes=0-99' } });
    expect(part.status).toBe(206);
    expect((await part.arrayBuffer()).byteLength).toBe(100);

    const other = await signup();   // another tenant cannot fetch this file
    const denied = await fetch(`${BASE}/files/video/${v.id}`, { headers: { authorization: `Bearer ${other.token}`, 'x-workspace-id': other.ws } });
    expect(denied.status).toBe(404);

    const srt = await api(`/projects/${p.id}/subtitles.srt`, { token: u.token, ws: u.ws });
    expect(srt.status).toBe(200);
    expect(srt.text).toContain('-->');

    // list view joins the latest completed video; dashboard summary aggregates it
    const list = await api('/projects', { token: u.token, ws: u.ws });
    expect(list.status).toBe(200);
    expect(list.json.items[0].latestVideo.id).toBe(v.id);
    const sum = await api('/workspace/summary', { token: u.token, ws: u.ws });
    expect(sum.status).toBe(200);
    expect(sum.json.stats.projects).toBe(1);
    expect(sum.json.week.reduce((n: number, d: any) => n + d.count, 0)).toBe(1);
    expect(sum.json.worker.status).toBe('ok');

    // same file is reachable via ?token= (needed by <video>/<img> tags that cannot set headers)
    const viaQuery = await fetch(`${BASE}/files/video/${v.id}/thumb?token=${u.token}&workspace=${u.ws}`);
    expect(viaQuery.status).toBe(200);
    expect(viaQuery.headers.get('content-type')).toBe('image/jpeg');
  }, 150_000);

  it('enforces the daily generation limit', async () => {
    const u = await signup();
    expect((await api('/workspace/settings', { method: 'PATCH', token: u.token, ws: u.ws, body: { dailyGenerationLimit: 1 } })).status).toBe(200);
    const p = (await api('/projects', { token: u.token, ws: u.ws, body: { title: 'Limit test', topic: 'Ocean', customScript: script.split('\n\n')[0] } })).json;
    // 1st full-quality render (not monetized, no voice => silent video) completes and uses the daily allowance
    expect((await api(`/projects/${p.id}/run`, { token: u.token, ws: u.ws, body: { steps: ['script', 'render'], preview: false } })).status).toBe(201);
    expect((await waitFor(u.token, u.ws, p.id, ['completed', 'failed'])).project.status).toBe('completed');
    const second = await api(`/projects/${p.id}/run`, { token: u.token, ws: u.ws, body: { steps: ['render'], preview: false } });
    expect(second.status).toBe(400);
    expect(second.json.message).toMatch(/Daily generation limit reached \(1\/1\)/);
    // previews and non-render steps are not limited
    expect((await api(`/projects/${p.id}/run`, { token: u.token, ws: u.ws, body: { steps: ['render'], preview: true } })).status).toBe(201);
  }, 120_000);

  it('blocks monetized full renders that lack commercially licensed narration', async () => {
    const u = await signup();
    const p = (await api('/projects', { token: u.token, ws: u.ws, body: { title: 'Monetized attempt', topic: 'Ocean', customScript: script, config: { monetized: true } } })).json;
    await api(`/projects/${p.id}/run`, { token: u.token, ws: u.ws, body: { steps: ['script', 'render'], preview: false } });
    const done = await waitFor(u.token, u.ws, p.id, ['completed', 'failed']);
    expect(done.project.status).toBe('failed');
    expect(done.project.error).toMatch(/Monetized render blocked/);
    expect(done.clearance.cleared).toBe(false);
  }, 60_000);

  it('supports scene edit, reorder and delete', async () => {
    const u = await signup();
    const p = (await api('/projects', { token: u.token, ws: u.ws, body: { title: 'Scene editing', topic: 'Ocean', customScript: script } })).json;
    await api(`/projects/${p.id}/run`, { token: u.token, ws: u.ws, body: { steps: ['script'] } });
    const { scenes } = await waitFor(u.token, u.ws, p.id, ['completed', 'failed']);
    expect(scenes).toHaveLength(3);
    const ids = scenes.map((s: any) => s.id);
    const re = await api(`/projects/${p.id}/scenes/order`, { method: 'PUT', token: u.token, ws: u.ws, body: { ids: [ids[2], ids[0], ids[1]] } });
    expect(re.json.map((s: any) => s.id)).toEqual([ids[2], ids[0], ids[1]]);
    const ed = await api(`/projects/${p.id}/scenes/${ids[0]}`, { method: 'PATCH', token: u.token, ws: u.ws, body: { narration: 'Edited narration', duration: 9 } });
    expect(ed.json.narration).toBe('Edited narration');
    expect((await api(`/projects/${p.id}/scenes/${ids[1]}`, { method: 'DELETE', token: u.token, ws: u.ws })).status).toBe(200);
    expect((await api(`/projects/${p.id}`, { token: u.token, ws: u.ws })).json.scenes).toHaveLength(2);
  }, 60_000);
});

describe('creator tools', () => {
  it('isolates planning drafts by workspace and supports rescheduling', async () => {
    const owner = await signup(), other = await signup();
    const options = { token: owner.token, ws: owner.ws };
    const project = (await api('/projects', { ...options, body: { title: 'Launch plan', topic: 'Creator lessons' } })).json;
    const first = '2030-07-10T12:00:00.000Z', second = '2030-07-12T12:00:00.000Z';
    const path = '/workspace/calendar?from=2030-07-01T00:00:00Z&to=2030-07-31T23:59:59Z';
    const draft = await api('/workspace/calendar', { ...options, body: { projectId: project.id, publishAt: first } });
    expect(draft.status).toBe(201);
    expect(draft.json.approved).toBe(false);
    expect((await api(path, { token: other.token, ws: other.ws })).json.entries).toEqual([]);
    expect((await api('/workspace/calendar/' + draft.json.id, {
      token: other.token, ws: other.ws, method: 'PATCH', body: { publishAt: second },
    })).status).toBe(404);
    expect((await api('/workspace/calendar/' + draft.json.id, { ...options, method: 'PATCH', body: { publishAt: second } })).status).toBe(200);
    expect((await api(path, options)).json.entries).toEqual([
      expect.objectContaining({ projectId: project.id, publishAt: second, title: 'Launch plan', status: 'draft' }),
    ]);
  });

  it('accepts one concurrent job and creates a portrait draft from selected scenes', async () => {
    const user = await signup();
    const options = { token: user.token, ws: user.ws };
    const project = (await api('/projects', { ...options, body: { title: 'Source video', topic: 'The ocean', customScript: 'A short opening hook.\n\nThe next scene explains the topic.' } })).json;
    const path = '/projects/' + project.id;
    const attempts = await Promise.all(Array.from({ length: 2 }, () => api(path + '/run', { ...options, body: { steps: ['script', 'render'], preview: true } })));
    expect(attempts.map((attempt) => attempt.status).sort()).toEqual([201, 400]);
    const source = await waitFor(user.token, user.ws, project.id, ['completed', 'failed']);
    expect(source.project.status).toBe('completed');
    const selected = source.scenes[1];
    const draft = await api(path + '/shorts', { ...options, body: { title: 'Ocean Short', sceneIds: [selected.id] } });
    expect(draft.status).toBe(201);
    expect(draft.json).toEqual(expect.objectContaining({ aspect: '9:16', format: 'youtube_shorts', config: expect.objectContaining({ captionStyle: 'karaoke' }) }));
    const derived = await api('/projects/' + draft.json.id, options);
    expect(derived.json.scenes).toHaveLength(1);
    expect(derived.json.scenes[0]).toEqual(expect.objectContaining({ narration: selected.narration, projectId: draft.json.id, position: 0 }));
    expect(derived.json.scenes[0].id).not.toBe(selected.id);
  });

  it('does not accept a progress ticket as a regular access token', async () => {
    const user = await signup();
    const ticket = await api('/workspace/progress-ticket', { method: 'POST', token: user.token, ws: user.ws });
    expect(ticket.status).toBe(201);
    expect((await api('/projects', { token: ticket.json.token, ws: user.ws })).status).toBe(401);
  });
});

describe('saved workflows', () => {
  it('runs a saved pipeline and retains workspace-scoped execution history', async () => {
    const user = await signup(), outsider = await signup();
    const options = { token: user.token, ws: user.ws };
    const project = (await api('/projects', { ...options, body: { title: 'Daily clip', topic: 'Deep sea', customScript: 'A scene about deep sea exploration.' } })).json;
    const workflow = await api('/automation', { ...options, body: { name: 'Preview pipeline', graph: { nodes: [{ stage: 'render', x: 260, y: 90 }, { stage: 'script', x: 40, y: 90 }], edges: [{ from: 'script', to: 'render' }] }, preview: true } });
    expect(workflow.status).toBe(201);
    const path = '/automation/' + workflow.json.id;
    expect((await api(path + '/executions', { token: outsider.token, ws: outsider.ws })).status).toBe(404);
    const job = await api(path + '/run', { ...options, body: { projectId: project.id } });
    expect(job.status).toBe(201);
    const done = await waitFor(user.token, user.ws, project.id, ['completed', 'failed']);
    expect(done.project.status).toBe('completed');
    let execution: any;
    for (let attempt = 0; attempt < 10; attempt++) {
      const history = await api(path + '/executions', options);
      execution = history.json.find((item: any) => item.id === job.json.executionId);
      if (execution?.status === 'completed') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(execution).toEqual(expect.objectContaining({ status: 'completed', log: [expect.objectContaining({ projectId: project.id })] }));
  }, 150_000);
});

describe('YouTube channel connection', () => {
  it('rejects missing workspace and invalid OAuth state before contacting Google', async () => {
    const user = await signup();
    expect((await api('/youtube/channels', { token: user.token })).status).toBe(403);
    const listing = await api('/youtube/channels', { token: user.token, ws: user.ws });
    expect(listing.status).toBe(200);
    expect(listing.json.channels).toEqual([]);
    const badState = await api('/youtube/oauth/finish', { token: user.token, ws: user.ws, body: { code: 'sample-code', state: 'invalid-test-state' } });
    expect(badState.status).toBe(400);
  });
});

describe('one-time workflow scheduling', () => {
  it('runs a saved workflow at its scheduled time and retains its trigger', async () => {
    const user = await signup();
    const options = { token: user.token, ws: user.ws };
    const project = (await api('/projects', { ...options, body: { title: 'Scheduled scenes', topic: 'The harbor', customScript: 'Light reaches the harbor.' } })).json;
    const workflow = (await api('/automation', { ...options, body: { name: 'Scheduled test', steps: ['script'], preview: true } })).json;
    const path = '/automation/' + workflow.id;
    const schedule = await api(path + '/schedule', { ...options, method: 'PUT', body: { projectId: project.id, runAt: new Date(Date.now() + 6500).toISOString() } });
    expect(schedule.status).toBe(200);
    expect(schedule.json.enabled).toBe(true);
    const done = await waitFor(user.token, user.ws, project.id, ['completed', 'failed'], 25_000);
    expect(done.project.status).toBe('completed');
    const history = await api(path + '/executions', options);
    expect(history.json).toEqual([expect.objectContaining({ log: [expect.objectContaining({ trigger: 'scheduled', projectId: project.id })] })]);
  }, 35_000);

  it('keeps canceled schedules from submitting projects', async () => {
    const user = await signup();
    const options = { token: user.token, ws: user.ws };
    const project = (await api('/projects', { ...options, body: { title: 'Canceled schedule', topic: 'Test schedule' } })).json;
    const workflow = (await api('/automation', { ...options, body: { name: 'Canceled test', steps: ['script'], preview: true } })).json;
    const path = '/automation/' + workflow.id;
    expect((await api(path + '/schedule', { ...options, method: 'PUT', body: { projectId: project.id, runAt: new Date(Date.now() + 6500).toISOString() } })).status).toBe(200);
    const canceled = await api(path + '/schedule', { ...options, method: 'DELETE' });
    expect(canceled.json.enabled).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 7500));
    expect((await api(path + '/executions', options)).json).toEqual([]);
  }, 20_000);
});

describe('timeline scene edits', () => {
  it('splits and reorders a scene without retaining stale narration', async () => {
    const user = await signup();
    const options = { token: user.token, ws: user.ws };
    const project = (await api('/projects', { ...options, body: { title: 'Timeline test', topic: 'Editing a scene' } })).json;
    const root = '/projects/' + project.id + '/scenes';
    const first = (await api(root, { ...options, body: { title: 'Opening', duration: 8, narration: 'one two three four', transition: 'fade' } })).json;
    const next = (await api(root, { ...options, body: { title: 'Closing' } })).json;
    const split = await api(root + '/' + first.id + '/split', { ...options, body: { at: 4 } });
    expect(split.status).toBe(201);
    const detail = await api('/projects/' + project.id, options);
    expect(detail.json.scenes).toEqual([
      expect.objectContaining({ id: first.id, duration: 4, narration: 'one two', transition: 'none', voiceGenerationId: null, mediaIn: 0 }),
      expect.objectContaining({ id: split.json.id, duration: 4, narration: 'three four', transition: 'fade', voiceGenerationId: null, mediaIn: 0 }),
      expect.objectContaining({ id: next.id, position: 2 }),
    ]);
    const mixed = await api(root + '/' + first.id, { ...options, method: 'PATCH', body: { narrationVolume: 0.35 } });
    expect(mixed.json.narrationVolume).toBe(0.35);
  });
});

describe('uploaded Shorts source', () => {
  it('suggests a range from uploaded media and creates a scoped trimmed portrait project', async () => {
    const user = await signup(), other = await signup();
    const options = { token: user.token, ws: user.ws };
    const source = (await api('/projects', { ...options, body: { title: 'Stock fixture', topic: 'Clip source', customScript: 'A longer source scene for clipping.' } })).json;
    await api('/projects/' + source.id + '/run', { ...options, body: { steps: ['script', 'render'], preview: true } });
    const rendered = await waitFor(user.token, user.ws, source.id, ['completed', 'failed']);
    expect(rendered.project.status).toBe('completed');
    const headers = { authorization: 'Bearer ' + user.token, 'x-workspace-id': user.ws };
    const stream = await fetch(BASE + '/files/video/' + rendered.videos[0].id, { headers });
    const form = new FormData();
    form.set('file', await stream.blob(), 'clip.mp4');
    const upload = await fetch(BASE + '/media/upload', { method: 'POST', headers, body: form });
    expect(upload.status).toBe(201);
    const asset = await upload.json();
    expect((await api('/media/' + asset.id + '/highlights', { token: other.token, ws: other.ws, method: 'POST' })).status).toBe(404);
    const suggestions = await api('/media/' + asset.id + '/highlights', { ...options, method: 'POST' });
    expect(suggestions.status).toBe(201);
    expect(suggestions.json.candidates[0].duration).toBeGreaterThanOrEqual(1);
    const clip = await api('/projects/clip', { ...options, body: { title: 'Portrait fixture', assetId: asset.id, start: 0.5, duration: 1.5, transcript: 'Precise timing', captionWords: [{ text: 'Precise', start: 0.2, end: 0.42 }, { text: 'timing', start: 0.55, end: 1.1 }] } });
    expect(clip.status).toBe(201);
    expect(clip.json.aspect).toBe('9:16');
    expect((await api('/projects/' + clip.json.id, options)).json.scenes[0]).toEqual(expect.objectContaining({
      mediaAssetId: asset.id, mediaIn: 0.5, duration: 1.5, sourceAudio: true,
      captionWords: [{ text: 'Precise', start: 0.2, end: 0.42 }, { text: 'timing', start: 0.55, end: 1.1 }],
    }));
    const root = '/projects/' + clip.json.id;
    expect((await api(root + '/run', { ...options, body: { steps: ['render'], preview: true } })).status).toBe(201);
    const final = await waitFor(user.token, user.ws, clip.json.id, ['completed', 'failed'], 45_000);
    expect(final.project.status).toBe('completed');
    const srt = await api(root + '/subtitles.srt', options);
    expect(srt.text).toContain('00:00:00,200 --> 00:00:01,100');
  }, 60_000);
});

describe('advanced project tracks', () => {
  it('persists overlay timing and rejects out-of-workspace audio references', async () => {
    const user = await signup();
    const options = { token: user.token, ws: user.ws };
    const project = (await api('/projects', { ...options, body: { title: 'Overlay test', topic: 'Timeline layer' } })).json;
    const root = '/projects/' + project.id;
    const timeline = { overlays: [{ start: 0.5, duration: 1, position: 'center', text: 'Title' }], audio: [], visuals: [] };
    const saved = await api(root + '/timeline', { ...options, method: 'PUT', body: timeline });
    expect(saved.status).toBe(200);
    expect((await api(root, options)).json.project.config.timeline).toEqual(timeline);
    const invalid = await api(root + '/timeline', { ...options, method: 'PUT', body: { ...timeline, audio: [{ assetId: '550e8400-e29b-41d4-a716-446655440000', start: 0, duration: 1, sourceIn: 0, volume: 0.25 }] } });
    expect(invalid.status).toBe(400);
  });
});

describe('recurring workflow scheduling', () => {
  it('advances a daily schedule and allows canceling the next occurrence', async () => {
    const user = await signup();
    const options = { token: user.token, ws: user.ws };
    const project = (await api('/projects', { ...options, body: { title: 'Daily fixture', topic: 'Repeat run', customScript: 'A single eligible scene.' } })).json;
    const workflow = (await api('/automation', { ...options, body: { name: 'Daily preview', steps: ['script'], preview: true } })).json;
    const path = '/automation/' + workflow.id;
    const first = new Date(Date.now() + 7000);
    const scheduled = await api(path + '/schedule', { ...options, method: 'PUT', body: { projectId: project.id, runAt: first.toISOString(), repeat: 'daily' } });
    expect(scheduled.status).toBe(200);
    try {
      const done = await waitFor(user.token, user.ws, project.id, ['completed', 'failed'], 25_000);
      expect(done.project.status).toBe('completed');
      const list = await api('/automation', options);
      const row = list.json.find((entry: any) => entry.id === workflow.id);
      expect(row.enabled).toBe(true);
      expect(row.settings.schedule.runAt).toBe(new Date(+first + 86_400_000).toISOString());
    } finally {
      const canceled = await api(path + '/schedule', { ...options, method: 'DELETE' });
      expect(canceled.json.enabled).toBe(false);
    }
  }, 35_000);
});

describe('scene chapter markers', () => {
  it('uses actual scene starts and rejects a foreign workspace', async () => {
    const user = await signup(), outsider = await signup();
    const options = { token: user.token, ws: user.ws };
    const p = (await api('/projects', { ...options, body: { title: 'Chapter fixture', topic: 'Story structure' } })).json;
    const root = '/projects/' + p.id;
    for (const title of ['Opening', 'Details', 'Conclusion']) {
      expect((await api(root + '/scenes', { ...options, body: { title, duration: 12, transition: 'none' } })).status).toBe(201);
    }
    const report = await api(root + '/chapters', options);
    expect(report.status).toBe(200);
    expect(report.json.chapters).toEqual([{ start: 0, title: 'Opening' }, { start: 12, title: 'Details' }, { start: 24, title: 'Conclusion' }]);
    expect((await api(root + '/chapters', { token: outsider.token, ws: outsider.ws })).status).toBe(404);
  });
});

describe('workspace settings validation', () => {
  it('persists explicit integer limits and rejects invalid values', async () => {
    const user = await signup();
    const options = { token: user.token, ws: user.ws };
    const changed = await api('/workspace/settings', { ...options, method: 'PATCH', body: { name: 'Research studio', monthlyBudgetCredits: 200, dailyGenerationLimit: 2 } });
    expect(changed.status).toBe(200);
    expect(changed.json).toEqual(expect.objectContaining({
      name: 'Research studio', settings: expect.objectContaining({ monthlyBudgetCredits: 200, dailyGenerationLimit: 2 }),
    }));
    expect((await api('/workspace/settings', { ...options, method: 'PATCH', body: { dailyGenerationLimit: -5 } })).status).toBe(400);
    expect((await api('/workspace/settings', { ...options, method: 'PATCH', body: { monthlyBudgetCredits: 'invalid' } })).status).toBe(400);
  });
});

describe('workflow graphs and thumbnail designs', () => {
  it('persists graph positions and validates dependencies before saving', async () => {
    const u = await signup();
    const options = { token: u.token, ws: u.ws };
    const nodes = ['render', 'script', 'voice', 'assets'].map((stage, index) => ({ stage, x: index * 200, y: 90 }));
    const edges = [{ from: 'script', to: 'assets' }, { from: 'assets', to: 'voice' }, { from: 'voice', to: 'render' }];
    const body = { name: 'Custom workflow order', graph: { nodes, edges }, preview: true };
    const saved = await api('/automation', { ...options, body });
    expect(saved.status).toBe(201);
    expect(saved.json.graph).toEqual({ nodes, edges, steps: ['script', 'assets', 'voice', 'render'] });
    const path = '/automation/' + saved.json.id;
    const cyclic = await api(path, { ...options, method: 'PUT', body: { ...body, graph: { nodes, edges: [...edges, { from: 'render', to: 'script' }] } } });
    expect(cyclic.status).toBe(400);
    expect(cyclic.json.message).toMatch(/circular dependency/i);
    const missing = await api(path, { ...options, method: 'PUT', body: { ...body, graph: { nodes, edges: edges.slice(0, -1) } } });
    expect(missing.status).toBe(400);
    const list = await api('/automation', options);
    expect(list.json.find((row: { id: string }) => row.id === saved.json.id).graph).toEqual(saved.json.graph);
  });

  it('round-trips editable thumbnail layers and scopes project designs', async () => {
    const u = await signup(), other = await signup();
    const options = { token: u.token, ws: u.ws };
    const project = await api('/projects', { ...options, body: { title: 'Thumbnail project', topic: 'Thumbnail design' } });
    expect(project.status).toBe(201);
    const path = '/projects/' + project.json.id + '/thumbnail-designs';
    const layers = [
      { text: 'Ocean mysteries', font: 'Impact', size: 100, color: '#ffffff', x: 80, y: 430 },
      { text: 'Deep below the surface', font: 'Georgia', size: 56, color: '#ffff00', x: 84, y: 540 },
    ];
    const body = { name: 'Ocean thumbnail', design: { theme: 'Night', backgroundAssetId: null, layers } };
    const saved = await api(path, { ...options, body });
    expect(saved.status).toBe(201);
    expect(saved.json.design).toEqual(body.design);
    const update = { ...body, name: 'Ocean thumbnail v2', design: { ...body.design, backgroundPlacement: { horizontal: 35, vertical: 60, zoom: 140 }, layers: [{ ...layers[0], x: 120 }, layers[1]] } };
    expect((await api(path + '/' + saved.json.id, { ...options, method: 'PUT', body: update })).status).toBe(200);
    const list = await api(path, options);
    expect(list.json).toEqual([expect.objectContaining(update)]);
    expect((await api(path, { token: other.token, ws: other.ws })).status).toBe(404);
    expect((await api(path, { ...options, body: { ...body, design: { ...body.design, backgroundAssetId: '00000000-0000-4000-8000-000000000001' } } })).status).toBe(400);
    expect((await api(path, { ...options, body: { ...body, design: { ...body.design, layers: [{ ...layers[0], color: 'invalid' }] } } })).status).toBe(400);
  });
});

const testLocalPublishing = process.env.RUN_LOCAL_PUBLISHING_E2E === '1' ? it : it.skip;

testLocalPublishing('schedules a final render for review and creates a private YouTube draft', async () => {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || !/^\/navitara_qa_[a-f0-9]+$/.test(url.pathname)) {
    throw new Error('Run this test only on a disposable local QA database.');
  }
  const { Client } = require('pg');
  const db = new Client({ connectionString: url.toString() });
  const user = await signup();
  const options = { token: user.token, ws: user.ws };
  await db.connect();
  try {
    const { rows: [channel] } = await db.query(
      'INSERT INTO youtube_channels (workspace_id, channel_id, title, stats) VALUES ($1,$2,$3,$4) RETURNING id',
      [user.ws, 'UC0000000000000000000000', 'Isolated channel fixture', { uploadAuthorized: true }],
    );
    const project = await api('/projects', { ...options, body: {
      title: 'Scheduled review clip', topic: 'Garden light', targetDuration: 10,
      customScript: 'Morning light reaches the garden.',
    } });
    expect(project.status).toBe(201);
    const workflow = await api('/automation', { ...options, body: {
      name: 'Scheduled review fixture', steps: ['script', 'render', 'review', 'publish'], preview: false,
      publication: { channelId: channel.id, madeForKids: false },
    } });
    expect(workflow.status).toBe(201);
    const route = '/automation/' + workflow.json.id;
    expect((await api(route + '/schedule', { ...options, method: 'PUT', body: {
      projectId: project.json.id, runAt: new Date(Date.now() + 6500).toISOString(),
    } })).status).toBe(200);
    const result = await waitFor(user.token, user.ws, project.json.id, ['completed', 'failed'], 120_000);
    expect(result.project.status).toBe('completed');
    let history: any;
    for (let attempt = 0; attempt < 30; attempt++) {
      history = (await api(route + '/executions', options)).json;
      if (history[0]?.status === 'awaiting_review') break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const execution = history[0];
    expect(execution).toMatchObject({ status: 'awaiting_review', log: [{ trigger: 'scheduled' }] });
    const { rows: [post] } = await db.query(
      'SELECT status, privacy, approved, metadata FROM scheduled_posts WHERE workspace_id=$1 AND project_id=$2',
      [user.ws, project.json.id],
    );
    expect(post).toMatchObject({ status: 'draft', privacy: 'private', approved: false,
      metadata: { workflowExecutionId: execution.id, videoId: expect.any(String) } });
    expect(post.metadata.youtubeVideoId).toBeUndefined();
  } finally {
    await db.end();
  }
}, 150_000);
