import { Logger } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { In, Repository } from 'typeorm';
import { JobState, sceneStarts, WORKFLOW_STAGES, videoThemeBackground, type WorkflowStage, type WorkflowProjectOptions } from '@navitara/shared';
import { ensureFile, getFile, persistExistingFile, usesObjectStorage } from '../common/storage';
import { redact } from '../common/crypto';
import { UsageService } from '../common/usage.service';
import { MediaAsset, Project, Scene, Subtitle, VideoGeneration, VoiceGeneration, WorkflowExecution } from '../entities';
import { ProviderError } from '../providers/errors';
import { StockService } from '../providers/stock.service';
import { TtsService } from '../providers/tts.service';
import { WorkerClient } from '../render/worker.client';
import { readTimeline } from './timeline';
import { ClearanceService } from './clearance.service';
import { ProgressGateway } from './progress.gateway';
import { ScriptService } from './script.service';
import { YoutubePublishingService } from '../youtube/publishing';

type Deliverables = { videoId?: string; thumbnailId?: string; seo?: Awaited<ReturnType<ScriptService['generateSeo']>>; review?: boolean; postId?: string };
export interface PipelineJob {
  projectId: string; workspaceId: string; steps: WorkflowStage[]; preview: boolean; executionId?: string;
  publication?: { channelId: string; madeForKids: boolean }; projectOptions?: WorkflowProjectOptions; workflowBudget?: { id: string; limit: number }; completedSteps?: WorkflowStage[]; artifacts?: Deliverables;
}
export const QUEUE = 'pipeline';
class Cancelled extends Error {}

const srtTime = (s: number) => { const ms = Math.round(s * 1000); const p = (n: number, l = 2) => String(n).padStart(l, '0'); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };

/** Persistent pipeline: script -> voiceover -> assets -> subtitles -> render. Every step is idempotent (caches), so retries/restarts are cheap. */
@Processor(QUEUE, { concurrency: 1 })
export class PipelineProcessor extends WorkerHost {
  private log = new Logger('Pipeline');
  constructor(
    @InjectQueue(QUEUE) private queue: Queue,
    @InjectRepository(Project) private projects: Repository<Project>,
    @InjectRepository(Scene) private scenes: Repository<Scene>,
    @InjectRepository(MediaAsset) private assets: Repository<MediaAsset>,
    @InjectRepository(Subtitle) private subs: Repository<Subtitle>,
    @InjectRepository(VideoGeneration) private videos: Repository<VideoGeneration>,
    @InjectRepository(VoiceGeneration) private voiceRepo: Repository<VoiceGeneration>,
    @InjectRepository(WorkflowExecution) private executions: Repository<WorkflowExecution>,
    private scriptSvc: ScriptService, private tts: TtsService, private stock: StockService, private media: WorkerClient,
    private clearance: ClearanceService, private gateway: ProgressGateway, private usage: UsageService, private publishing: YoutubePublishingService,
  ) { super(); }

  async process(job: Job<PipelineJob>) {
    const runner = this.projects.manager.connection.createQueryRunner();
    const jobId = String(job.id);
    let locked = false;
    try {
      await runner.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [jobId]);
      locked = true;
      return await (job.data.executionId && job.data.workflowBudget
        ? this.usage.withWorkflowBudget(job.data.workflowBudget, () => this.runJob(job))
        : this.runJob(job));
    } finally {
      try {
        if (locked) {
          await runner.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [jobId]);
        }
      } finally {
        await runner.release();
      }
    }
  }

  private async runJob(job: Job<PipelineJob>) {
    const { projectId, steps, preview, executionId } = job.data;
    let p = await this.projects.findOneBy({ id: projectId, workspaceId: job.data.workspaceId });
    if (!p || p.activeJobId !== String(job.id)) {
      if (executionId) await this.executions.update({ id: executionId, status: 'pending' }, { status: 'cancelled' });
      return { obsolete: true };
    }
    if (executionId) await this.executions.update(executionId, { status: 'running', error: null });
    if (executionId && job.data.projectOptions) {
      const { ttsProvider, voiceId, ...fields } = job.data.projectOptions;
      p = Object.assign(new Project(), p, fields, {
        config: {
          ...p.config, ...(fields.language && { voiceLanguage: fields.language }),
          ...(ttsProvider && { ttsProvider, voiceId: voiceId ?? 'piper-default' }),
        },
      });
    }
    try {
      await this.checkCancel(p.id);
      const order = executionId ? steps : WORKFLOW_STAGES.filter((step) => steps.includes(step));
      const completed = new Set(job.data.completedSteps);
      const artifacts: Deliverables = { ...job.data.artifacts };
      for (const step of order) {
        if (completed.has(step)) continue;
        await this.checkCancel(p.id);
        switch (step) {
          case 'script':
            await this.set(p, 'generating_script', 0.02, 'Writing the script');
            await this.stepScript(p);
            break;
          case 'voice':
            await this.stepVoice(p);
            break;
          case 'assets':
            await this.stepAssets(p);
            break;
          case 'render':
            await this.stepSubtitles(p);
            artifacts.videoId = await this.stepRender(p, preview);
            break;
          case 'thumbnail':
            artifacts.thumbnailId = await this.prepareThumbnail(p, artifacts.videoId);
            break;
          case 'seo':
            artifacts.seo = await this.scriptSvc.generateSeo(p);
            break;
          case 'review':
            artifacts.review = true;
            break;
          case 'publish':
            if (!executionId || !artifacts.review || !artifacts.videoId || !job.data.publication) {
              throw new UnrecoverableError('Publishing requires a reviewed final export and a configured destination.');
            }
            const draft = await this.publishing.draft({ workspaceId: p.workspaceId }, {
              ...job.data.publication, projectId: p.id, videoId: artifacts.videoId, privacy: 'private', monetized: false,
              title: (artifacts.seo?.titles[0] || p.title).replace(/[<>]/g, '').trim().slice(0, 100) || 'Video draft',
              description: (artifacts.seo?.descriptions[0] ?? '').replace(/[<>]/g, '').slice(0, 1200),
            }, executionId);
            artifacts.postId = draft.id;
            break;
        }
        completed.add(step);
        await job.updateData({ ...job.data, completedSteps: [...completed], artifacts });
      }
      p = await this.projects.findOneByOrFail({ id: projectId });
      await this.set(p, 'completed', 1, steps.includes('render') ? 'Video ready' : 'Done');
      if (executionId) {
        const execution = await this.executions.findOneByOrFail({ id: executionId });
        const log = [{ ...execution.log[0], ...(steps.some((step) => ['thumbnail', 'seo', 'review', 'publish'].includes(step)) && { artifacts }) }, ...execution.log.slice(1)];
        await this.executions.update(executionId, { status: artifacts.review ? 'awaiting_review' : 'completed', error: null, log });
      }
      await this.usage.notify(p.workspaceId, 'success', `"${p.title}" is ready`, steps.includes('render') ? 'Your video finished rendering.' : 'Step completed.', `/projects/${p.id}`);
      return { ok: true };
    } catch (e) {
      if (e instanceof Cancelled) {
        await this.set(p, 'cancelled', p.progress, 'Cancelled by you');
        if (executionId) await this.executions.update(executionId, { status: 'cancelled' });
        return { cancelled: true };
      }
      const msg = redact((e as Error).message ?? String(e));
      const permanent = e instanceof UnrecoverableError || e instanceof ProviderError && ['invalid_credentials', 'account_restricted', 'payment_required', 'not_configured', 'bad_request'].includes(e.kind);
      const final = permanent || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (executionId) await this.executions.update(executionId, { status: final ? 'failed' : 'retrying', error: msg });
      if (final) {
        await this.projects.update(p.id, { status: 'failed', error: msg, statusMessage: 'Failed', activeJobId: null, activeFinalRender: false });
        this.gateway.emit(p.workspaceId, 'project.progress', { projectId: p.id, status: 'failed', progress: p.progress, message: msg });
        await this.usage.notify(p.workspaceId, 'error', `"${p.title}" failed`, msg, `/projects/${p.id}`);
      } else {
        await this.projects.update(p.id, { statusMessage: `Retrying after error: ${msg.slice(0, 120)}` });
      }
      this.log.warn(`job ${job.id} ${final ? 'failed' : 'will retry'}: ${msg}`);
      throw permanent ? new UnrecoverableError(msg) : new Error(msg);
    }
  }

  private async set(p: Project, status: JobState, progress: number, message: string) {
    if (status !== 'cancelled') await this.checkCancel(p.id);
    p.status = status; p.progress = progress;
    await this.projects.update(p.id, { status, progress, statusMessage: message, error: null, ...(status === 'completed' || status === 'cancelled' ? { activeJobId: null, activeFinalRender: false, cancelRequested: false } : {}) });
    this.gateway.emit(p.workspaceId, 'project.progress', { projectId: p.id, status, progress, message });
  }

  private async checkCancel(id: string) {
    const r = await this.projects.findOne({ where: { id }, select: { id: true, cancelRequested: true } });
    if (r?.cancelRequested) throw new Cancelled();
  }

  private async prepareThumbnail(project: Project, videoId: string | undefined) {
    if (!videoId) throw new UnrecoverableError('A completed render is required for the thumbnail.');
    const video = await this.videos.findOneBy({ id: videoId, projectId: project.id, state: 'completed' });
    if (!video?.thumbPath) throw new UnrecoverableError('The media worker did not return a thumbnail.');
    const buffer = await getFile(video.thumbPath);
    return (await this.stock.upload(project.workspaceId, { buffer, originalname: 'workflow-thumbnail.jpg', size: buffer.length })).id;
  }

  private async stepScript(p: Project) {
    if (p.customScript?.trim() && !p.config?.aiRewriteCustomScript) await this.scriptSvc.splitCustom(p);
    else await this.scriptSvc.generate(p);
  }

  private async stepVoice(p: Project) {
    const scenes = await this.scenes.find({ where: { projectId: p.id }, order: { position: 'ASC' } });
    const provider = p.config?.ttsProvider ?? 'piper';
    const voiceId = p.config?.voiceId ?? 'piper-default';
    const language = p.config?.voiceLanguage ?? p.language;
    for (const [i, s] of scenes.entries()) {
      if (s.sourceAudio || !s.narration.trim()) continue;
      await this.set(p, 'generating_voiceover', 0.1 + 0.25 * (i / scenes.length), `Voiceover ${i + 1}/${scenes.length}`);
      const v = await this.tts.synthesize(p.workspaceId, p.id, s.id, provider, voiceId, s.narration, p.config?.voiceSettings, language);
      s.voiceGenerationId = v.id;
      if (v.duration) s.duration = Math.max(3, Math.round((v.duration + 0.4) * 10) / 10);   // video always covers the narration
      await this.scenes.save(s);
    }
  }

  private async stepAssets(p: Project) {
    const scenes = await this.scenes.find({ where: { projectId: p.id }, order: { position: 'ASC' } });
    const orientation = p.aspect === '9:16' ? 'portrait' : p.aspect === '1:1' ? 'square' : 'landscape';
    const used = new Set<string>(scenes.map((s) => s.mediaAssetId).filter(Boolean) as string[]);
    const motion = p.config?.stockMotion === true;
    let missing = 0;
    for (const [i, s] of scenes.entries()) {
      await this.set(p, 'downloading_assets', 0.35 + 0.2 * (i / scenes.length), `Finding footage ${i + 1}/${scenes.length}`);
      if (s.mediaAssetId) continue;
      const q = (s.keywords.length ? s.keywords.slice(0, 3).join(' ') : s.visual).slice(0, 80);
      if (!q) continue;
      if (motion) {
        for (const query of s.keywords) {
          const { hits } = await this.stock.search(p.workspaceId, query, 'video', orientation === 'square' ? undefined : orientation);
          for (const hit of hits.slice(0, 4)) {
            const asset = await this.stock.ingest(p.workspaceId, hit);
            if (used.has(asset.id)) continue;
            s.mediaAssetId = asset.id;
            used.add(asset.id);
            await this.scenes.save(s);
            break;
          }
          if (s.mediaAssetId) break;
        }
        if (!s.mediaAssetId) missing++;
        continue;
      }
      let { hits } = await this.stock.search(p.workspaceId, q, 'video', orientation === 'square' ? undefined : orientation);
      if (!hits.length) ({ hits } = await this.stock.search(p.workspaceId, q, 'image', orientation === 'square' ? undefined : orientation));
      const pick = hits.find((h) => h.orientation === orientation) ?? hits[0];
      if (!pick) { missing++; continue; }
      const asset = await this.stock.ingest(p.workspaceId, pick);
      if (used.has(asset.id)) { const alt = hits.find((h) => h.externalId !== pick.externalId); if (alt) s.mediaAssetId = (await this.stock.ingest(p.workspaceId, alt)).id; else s.mediaAssetId = asset.id; }
      else s.mediaAssetId = asset.id;
      used.add(s.mediaAssetId!);
      await this.scenes.save(s);
    }
    if (motion && missing) throw new ProviderError('stock', 'bad_request',
      `${missing} shot(s) have no unique moving footage. Add video clips to the unfilled scenes or retry the footage search.`);
    if (missing) await this.usage.notify(p.workspaceId, 'info', 'Some scenes have no footage', `${missing} scene(s) will use a plain background. Add Pexels/Pixabay keys or pick media manually.`, `/projects/${p.id}`);
  }

  private async stepSubtitles(p: Project) {
    await this.set(p, 'processing_subtitles', 0.56, 'Building subtitles');
    const scenes = await this.scenes.find({ where: { projectId: p.id }, order: { position: 'ASC' } });
    let n = 1, out = '', measured = 0, estimated = 0;
    const starts = sceneStarts(scenes);
    for (const [index, s] of scenes.entries()) {
      const t = starts[index];
      const words = s.narration.split(/\s+/).filter(Boolean);
      const precise = s.sourceAudio ? s.captionWords : [];
      if (words.length) { if (precise.length) measured++; else estimated++; }
      for (let i = 0; i < words.length; i += 7) {
        const end = Math.min(words.length, i + 7);
        const chunk = words.slice(i, end);
        const a = t + (precise[i]?.start ?? (s.duration * i) / words.length);
        const b = t + (precise[end - 1]?.end ?? (s.duration * end) / words.length);
        out += n++ + '\n' + srtTime(a) + ' --> ' + srtTime(b) + '\n' + chunk.join(' ') + '\n\n';
      }

    }
    await this.subs.delete({ projectId: p.id });
    await this.subs.save(this.subs.create({ projectId: p.id, format: 'srt', language: p.language === 'Hindi' ? 'hi' : 'en', content: out, timing: measured ? (estimated ? 'mixed' : 'asr') : 'estimated' }));
  }

  private async stepRender(p: Project, preview: boolean) {
    const scenes = await this.scenes.find({ where: { projectId: p.id }, order: { position: 'ASC' } });
    if (p.config?.stockMotion) {
      const ids = scenes.flatMap((scene) => scene.mediaAssetId ? [scene.mediaAssetId] : []);
      const moving = new Set((await this.assets.findBy({ workspaceId: p.workspaceId, kind: 'video', id: In(ids) })).map((asset) => asset.id));
      if (scenes.some((scene) => !scene.mediaAssetId || !moving.has(scene.mediaAssetId))) {
        throw new ProviderError('stock', 'bad_request', 'Each shot needs a moving video clip. Find footage or assign a clip to each unfilled scene.');
      }
    }
    const cl = await this.clearance.evaluate(p);
    if (p.config?.monetized && !preview && !cl.cleared) {
      throw new ProviderError('licensing', 'bad_request', `Monetized render blocked: ${cl.issues.join(' | ')}. Use a commercially licensed voice (e.g. ElevenLabs paid plan) or turn off "monetized".`);
    }
    const timeline = readTimeline(p.config?.timeline);
    const assetIds = [...scenes.map((s) => s.mediaAssetId), p.config?.musicAssetId, ...[...timeline.audio, ...timeline.visuals].map((clip) => clip.assetId)].filter(Boolean) as string[];
    const assets = new Map((await this.assets.findBy({ id: In(assetIds), workspaceId: p.workspaceId })).map((a) => [a.id, a]));
    const voices = await this.voiceRepo.findBy({ id: In(scenes.map((s) => s.voiceGenerationId).filter(Boolean) as string[]), workspaceId: p.workspaceId });

    if (usesObjectStorage) await Promise.all([...assets.values(), ...voices].map(({ path }) => ensureFile(path)));

    const gen = await this.videos.save(this.videos.create({ projectId: p.id, pipelineJobId: p.activeJobId, preview, state: 'rendering', commercialCleared: cl.cleared, clearanceIssues: cl.issues }));
    try {
      await this.set(p, 'rendering_video', 0.58, preview ? 'Rendering preview' : 'Rendering video');
      const music = p.config?.musicAssetId ? assets.get(p.config.musicAssetId) : undefined;
      const outRel = `renders/${p.id}/${gen.id}.mp4`;
      const { id: wid } = await this.media.startRender({
        output: outRel, aspect: p.aspect, resolution: p.resolution, preview,
        caption_style: p.config?.captionStyle ?? 'karaoke', watermark: p.config?.watermark ?? '',
        narration: scenes.flatMap((s, i) => {
          const tracks: { path: string; scene: number; volume: number; source_in?: number; source_duration?: number }[] = [];
          const v = voices.find((x) => x.id === s.voiceGenerationId);
          if (v) tracks.push({ path: v.path, scene: i, volume: s.narrationVolume });
          const clip = s.mediaAssetId ? assets.get(s.mediaAssetId) : undefined;
          if (clip?.kind === 'video' && s.sourceAudio) tracks.push({ path: clip.path, scene: i, volume: s.narrationVolume, source_in: s.mediaIn, source_duration: s.duration });
          return tracks;
        }),
        overlays: timeline.overlays,
        timed_visuals: timeline.visuals.map((clip) => {
          const asset = assets.get(clip.assetId);
          if (!asset || !['image', 'video'].includes(asset.kind) ||
              (asset.kind === 'video' && (!asset.duration || clip.sourceIn + clip.duration > asset.duration + 0.01))) {
            throw new ProviderError('media-worker', 'bad_request', 'A visual layer is missing or exceeds its source.');
          }
          return { path: asset.path, kind: asset.kind, start: clip.start, duration: clip.duration, source_in: clip.sourceIn, width: clip.width, corner: clip.corner, position: clip.position, rotation: clip.rotation, crop_zoom: clip.cropZoom, crop_x: clip.cropX, crop_y: clip.cropY, crop_edges: clip.cropEdges, opacity: clip.opacity, monochrome: clip.monochrome };
        }),
        timed_audio: timeline.audio.map((clip) => {
          const asset = assets.get(clip.assetId);
          if (!asset?.duration || asset.kind !== 'music' || clip.sourceIn + clip.duration > asset.duration + 0.01) {
            throw new ProviderError('media-worker', 'bad_request', 'A timeline audio clip is missing or exceeds its source.');
          }
          return { path: asset.path, start: clip.start, source_in: clip.sourceIn, source_duration: clip.duration, volume: clip.volume };
        }),
        music: music ? { path: music.path, volume: p.config?.musicVolume ?? 0.18 } : null,
        scenes: scenes.map((s, i) => {
          const m = s.mediaAssetId ? assets.get(s.mediaAssetId) : undefined;
          return { duration: s.duration, cinematic_phase: p.config?.stockMotion ? i / Math.max(1, scenes.length - 1) : null, color: videoThemeBackground(p.config?.theme).replace('#', '0x'), media: m && m.kind !== 'music' ? { path: m.path, kind: m.kind, in_point: s.mediaIn } : null, on_screen_text: s.onScreenText || null, narration_text: s.narration, caption_words: s.sourceAudio ? s.captionWords : [], transition: s.transition };
        }),
      });
      await this.videos.update(gen.id, { workerJobId: wid });
      for (;;) {
        await new Promise((r) => setTimeout(r, 1000));
        const cancelled = (await this.projects.findOne({ where: { id: p.id }, select: { id: true, cancelRequested: true } }))?.cancelRequested;
        if (cancelled) { await this.media.cancel(wid).catch(() => undefined); throw new Cancelled(); }
        const st = await this.media.status(wid);
        const prog = 0.58 + 0.4 * st.progress;
        this.gateway.emit(p.workspaceId, 'project.progress', { projectId: p.id, status: 'rendering_video', progress: prog, message: `Rendering ${Math.round(st.progress * 100)}%` });
        await this.projects.update(p.id, { progress: prog });
        if (st.state === 'completed') {
          const r = st.result;
          await Promise.all([r.output, r.thumbnail].filter((path): path is string => !!path).map(persistExistingFile));
          await this.videos.update(gen.id, { state: 'completed', path: r.output, thumbPath: r.thumbnail, duration: r.duration, sizeBytes: String(r.size_bytes), resolution: `${r.width}x${r.height}` });
          return gen.id;
        }
        if (st.state === 'failed') throw new Error(st.error ?? 'render failed');
        if (st.state === 'cancelled') throw new Cancelled();
      }
    } catch (e) {
      await this.videos.update(gen.id, e instanceof Cancelled
        ? { state: 'cancelled' }
        : { state: 'failed', error: redact((e as Error).message) });
      throw e;
    }
  }
}
