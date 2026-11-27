import { sceneStarts } from '@navitara/shared';
import {
  BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiHeader, ApiTags, PartialType } from '@nestjs/swagger';
import { JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import { config } from '../config';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsISO8601, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { Response } from 'express';
import { planShortVariants } from './short-variants';
import { captionWords } from './caption-words';
import { readTimeline } from './timeline';
import { PipelineCoordinator, ACTIVE } from './pipeline-coordinator';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { Between, EntityManager, In, IsNull, Repository } from 'typeorm';
import { ASPECTS, CATEGORIES, FORMATS, LANGUAGES, PROVIDERS, RESOLUTIONS, TRANSITIONS, VIDEO_THEMES } from '@navitara/shared';
import { Ctx, MinRole } from '../common/auth.guard';
import { ensureFile } from '../common/storage';
import { UsageService } from '../common/usage.service';
import { MediaAsset, Notification, Project, Scene, ScheduledPost, Subtitle, VideoGeneration, VoiceGeneration, WorkflowExecution, Workspace, WorkspaceMember } from '../entities';
import { characterQuota, requestQuota } from '../providers/quota';
import { CredentialsService } from '../providers/credentials.service';
import { GeminiProvider, GroqProvider } from '../providers/llm.providers';
import { ProviderError } from '../providers/errors';
import { StockService } from '../providers/stock.service';
import { TtsService } from '../providers/tts.service';
import { WorkerClient } from '../render/worker.client';
import { ClearanceService } from './clearance.service';
import { PipelineJob, QUEUE } from './pipeline.processor';
import { ScriptService } from './script.service';

export class ProjectDto {
  @IsString() @MinLength(3) @MaxLength(200) title: string;
  @IsString() @MinLength(3) @MaxLength(2000) topic: string;
  @IsOptional() @IsString() @MaxLength(20000) referenceArticle?: string;
  @IsOptional() @IsString() @MaxLength(30000) customScript?: string;
  @IsOptional() @IsString() @MaxLength(200) audience?: string;
  @IsOptional() @IsIn([...CATEGORIES]) category?: string;
  @IsOptional() @IsIn([...LANGUAGES]) language?: string;
  @IsOptional() @IsIn([...FORMATS]) format?: string;
  @IsOptional() @IsIn([...ASPECTS]) aspect?: string;
  @IsOptional() @IsIn([...RESOLUTIONS]) resolution?: string;
  @IsOptional() @IsInt() @Min(10) @Max(900) targetDuration?: number;
  @IsOptional() @IsObject() config?: Record<string, any>;
}
export class UpdateProjectDto extends PartialType(ProjectDto) {}
export class SceneDto {
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsString() @MaxLength(5000) narration?: string;
  @IsOptional() @IsString() @MaxLength(600) visual?: string;
  @IsOptional() @IsArray() keywords?: string[];
  @IsOptional() @IsNumber() @Min(1) @Max(120) duration?: number;
  @IsOptional() @IsIn([...TRANSITIONS]) transition?: string;
  @IsOptional() @IsString() @MaxLength(80) onScreenText?: string;
  @IsOptional() @IsString() @MaxLength(300) audioNote?: string;
  @IsOptional() @IsBoolean() needsVerification?: boolean;
  @IsOptional() @IsUUID() mediaAssetId?: string | null;
  @IsOptional() @IsNumber() @Min(0) @Max(14400) mediaIn?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1) narrationVolume?: number;
  @IsOptional() @IsBoolean() sourceAudio?: boolean;
}
export class SplitSceneDto {
  @IsNumber() @Min(1) @Max(119) at: number;
}
export class ReorderDto { @IsArray() ids: string[] }
export class RunDto {
  @IsOptional() @IsBoolean() preview?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(4) @ArrayUnique() @IsIn(['script', 'voice', 'assets', 'render'], { each: true }) steps?: ('script' | 'voice' | 'assets' | 'render')[];
}
export class RegenDto { @IsOptional() @IsString() @MaxLength(300) instruction?: string }
export class VoiceDto {
  @IsString() provider: string;
  @IsString() voiceId: string;
  @IsString() @MaxLength(5000) text: string;
  @IsOptional() @IsIn([...LANGUAGES]) language?: string;
  @IsOptional() @IsObject() settings?: Record<string, number>;
}
export class WorkspaceSettingsDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsInt() @Min(0) @Max(10000) dailyGenerationLimit?: number;
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) monthlyBudgetCredits?: number;
}

export class CalendarDateDto {
  @IsISO8601({ strict: true }) publishAt: string;
}
export class CalendarDraftDto extends CalendarDateDto {
  @IsOptional() @IsIn(['planning', 'deadline']) kind?: 'planning' | 'deadline';
  @IsUUID() projectId: string;
}
export class AudioDraftDto {
  @IsUUID() assetId: string;
  @IsString() @MinLength(3) @MaxLength(200) title: string;
  @IsIn([...ASPECTS]) aspect: string;
  @IsOptional() @IsString() @MaxLength(80) keywords?: string;
  @IsOptional() @IsString() @MaxLength(12000) brief?: string;
  @IsOptional() @IsIn(['720p', '1080p', '4k']) resolution?: string;
}

export class ClipDraftDto {
  @IsString() @MinLength(3) @MaxLength(200) title: string;
  @IsUUID() assetId: string;
  @IsNumber() @Min(0) @Max(14400) start: number;
  @IsNumber() @Min(1) @Max(120) duration: number;
  @IsOptional() @IsString() @MaxLength(5000) transcript?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(1000) captionWords?: unknown[];
}
export class ShortDraftDto {
  @IsString() @MinLength(3) @MaxLength(200) title: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @ArrayUnique() @IsUUID('all', { each: true }) sceneIds: string[];
}
export class StockImportDto {
  @IsString() @MinLength(2) @MaxLength(100) query: string;
  @IsIn(['image', 'video']) kind: 'image' | 'video';
  @IsIn(['pexels', 'pixabay']) provider: 'pexels' | 'pixabay';
  @IsOptional() @IsIn(['landscape', 'portrait', 'square']) orientation?: string;
  @IsString() @MaxLength(100) externalId: string;
}
export class CredDto { @IsString() @MinLength(8) @MaxLength(400) key: string; @IsOptional() @IsIn(['free', 'paid']) plan?: string }


@ApiTags('projects') @ApiBearerAuth() @ApiHeader({ name: 'x-workspace-id', required: true })
@Controller('projects')
export class ProjectsController {
  constructor(
    @InjectRepository(Project) private projects: Repository<Project>,
    @InjectRepository(WorkflowExecution) private executions: Repository<WorkflowExecution>,
    @InjectRepository(Scene) private scenes: Repository<Scene>,
    @InjectRepository(MediaAsset) private assets: Repository<MediaAsset>,
    @InjectRepository(Subtitle) private subs: Repository<Subtitle>,
    @InjectRepository(VideoGeneration) private videos: Repository<VideoGeneration>,

    @InjectQueue(QUEUE) private queue: Queue<PipelineJob>,
    private scriptSvc: ScriptService, private clearance: ClearanceService, private usage: UsageService, private coordinator: PipelineCoordinator, private tts: TtsService,
    private worker: WorkerClient,
  ) {}

  private async own(ctx: Ctx, id: string) {
    const p = await this.projects.findOneBy({ id, workspaceId: ctx.workspaceId });   // tenant isolation
    if (!p) throw new NotFoundException('Project not found');
    return p;
  }

  @Get()
  async list(@Ctx() ctx: Ctx, @Query('page') page = '1', @Query('limit') limit = '20') {
    const take = Math.min(50, Math.max(1, Number(limit) || 20)), skip = (Math.max(1, Number(page) || 1) - 1) * take;
    const [items, total] = await this.projects.findAndCount({ where: { workspaceId: ctx.workspaceId }, order: { createdAt: 'DESC' }, take, skip });
    const latest = await this.videos.createQueryBuilder('v').distinctOn(['v.project_id']).where('v.project_id IN (:...ids)', { ids: items.length ? items.map((i) => i.id) : ['00000000-0000-0000-0000-000000000000'] }).andWhere("v.state = 'completed'").orderBy('v.project_id').addOrderBy('v.created_at', 'DESC').getMany();
    return { total, page: Number(page) || 1, items: items.map((p) => ({ ...p, latestVideo: latest.find((v) => v.projectId === p.id) ?? null })) };
  }

  private async validatePresentation(ctx: Ctx, input?: Record<string, unknown>) {
    if (input?.theme !== undefined && !(VIDEO_THEMES as readonly unknown[]).includes(input.theme)) throw new BadRequestException('Choose a supported visual theme.');
    if (input?.transition !== undefined && !(TRANSITIONS as readonly unknown[]).includes(input.transition)) throw new BadRequestException('Choose a supported scene transition.');
    if (input?.voiceLanguage != null && !(LANGUAGES as readonly unknown[]).includes(input.voiceLanguage)) {
      throw new BadRequestException('Choose a supported narration language.');
    }
    const musicId: unknown = input?.musicAssetId;
    const musicVolume: unknown = input?.musicVolume;
    if (musicId !== undefined && musicId !== null) {
      if (typeof musicId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(musicId) ||
        !await this.assets.existsBy({ id: musicId, workspaceId: ctx.workspaceId, kind: 'music' })) {
        throw new BadRequestException('Choose an audio asset from this workspace.');
      }
    }
    if (musicVolume !== undefined && (typeof musicVolume !== 'number' || !Number.isFinite(musicVolume) || musicVolume < 0 || musicVolume > 1)) {
      throw new BadRequestException('Set soundtrack volume between 0% and 100%.');
    }
  }

  @Post() @MinRole('editor')
  async create(@Ctx() ctx: Ctx, @Body() dto: ProjectDto) {
    if (dto.config?.timeline !== undefined) throw new BadRequestException('Use the timeline endpoint to save tracks.');
    await this.validatePresentation(ctx, dto.config);
    const p = await this.projects.save(this.projects.create({ ...dto, workspaceId: ctx.workspaceId, createdBy: ctx.user.id, config: dto.config ?? {} }));
    await this.usage.auditLog(ctx.workspaceId, ctx.user.id, 'project.create', 'project', p.id);
    return p;
  }

  @Post('audio-draft') @MinRole('editor')
  async audioDraft(@Ctx() ctx: Ctx, @Body() dto: AudioDraftDto) {
    const asset = await this.assets.findOneBy({ id: dto.assetId, workspaceId: ctx.workspaceId, kind: 'music' });
    const duration = Math.floor((asset?.duration ?? 0) * 1000) / 1000;
    if (!Number.isFinite(duration) || duration < 1 || duration > 7200) {
      throw new BadRequestException('Choose workspace audio between one second and two hours.');
    }
    const title = dto.title.trim();
    if (title.length < 3) throw new BadRequestException('Enter a project title with at least three characters.');
    const keywords = dto.keywords?.trim();
    const brief = dto.brief?.trim();
    const shots = brief
      ? await this.scriptSvc.planMotion(ctx.workspaceId, title, brief, Math.min(30, Math.ceil(duration / 4)))
      : undefined;
    const count = shots?.length ?? Math.min(120, Math.ceil(duration / 12));
    const boundaries = Array.from({ length: count + 1 }, (_, i) => i * duration / count);
    if (shots && count > 1) {
      await ensureFile(asset!.path);
      const timing = await this.worker.motionTiming(asset!.path, duration, count);
      timing.cuts.forEach((cut, i) => { boundaries[i + 1] = cut; });
    }
    return this.projects.manager.transaction(async (manager) => {
      const project = await manager.save(Project, manager.create(Project, {
        workspaceId: ctx.workspaceId, createdBy: ctx.user.id, title, topic: brief || keywords || title, resolution: dto.resolution ?? '720p',
        aspect: dto.aspect, format: dto.aspect === '9:16' && duration <= 180 ? 'youtube_shorts' : 'youtube_long',
        targetDuration: Math.max(10, Math.min(900, Math.ceil(duration))),
        config: { stockMotion: Boolean(brief), captionStyle: 'none', monetized: false, timeline: { overlays: [], audio: [{ assetId: dto.assetId, start: 0, sourceIn: 0, duration, volume: 1 }] } },
      }));
      await manager.save(Scene, Array.from({ length: count }, (_, position) => manager.create(Scene, {
        projectId: project.id, position, title: shots?.[position].title ?? 'Visual ' + (position + 1), narration: '',
        visual: shots?.[position].visual ?? keywords ?? '', keywords: shots?.[position].keywords ?? (keywords ? [keywords] : []),
        transition: 'none', duration: boundaries[position + 1] - boundaries[position],
      })));
      return project;
    });
  }

  @Post('clip') @MinRole('editor')
  async clipDraft(@Ctx() ctx: Ctx, @Body() dto: ClipDraftDto) {
    const asset = await this.assets.findOneBy({ id: dto.assetId, workspaceId: ctx.workspaceId, kind: 'video' });
    if (!asset?.duration) throw new BadRequestException('Choose a video with a known duration.');
    const words = captionWords(dto.captionWords, dto.transcript ?? '', dto.duration);
    if (dto.start + dto.duration > asset.duration + 0.0001) throw new BadRequestException('The clip extends past the end of the source.');
    return this.projects.manager.transaction(async (manager) => {
      const project = await manager.save(Project, manager.create(Project, {
        workspaceId: ctx.workspaceId, createdBy: ctx.user.id, title: dto.title.trim(), topic: dto.title.trim(),
        format: 'youtube_shorts', aspect: '9:16', resolution: '720p', targetDuration: Math.max(10, Math.ceil(dto.duration)),
      }));
      await manager.save(Scene, manager.create(Scene, {
        projectId: project.id, title: 'Source clip', narration: dto.transcript?.trim() ?? '', position: 0, duration: dto.duration, mediaAssetId: asset.id,
        mediaIn: dto.start, sourceAudio: true, captionWords: words, transition: 'none',
      }));
      return project;
    });
  }

  @Get(':id')
  async get(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    const p = await this.own(ctx, id);
    const [scenes, videos, clearance] = await Promise.all([
      this.scenes.find({ where: { projectId: id }, order: { position: 'ASC' } }),
      this.videos.find({ where: { projectId: id }, order: { createdAt: 'DESC' }, take: 10 }),
      this.clearance.evaluate(p),
    ]);
    return { project: p, scenes, videos, clearance };
  }

  @Patch(':id') @MinRole('editor')
  async update(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProjectDto) {
    if (dto.config?.timeline !== undefined) throw new BadRequestException('Use the timeline endpoint to save tracks.');
    const p = await this.own(ctx, id);
    if (ACTIVE.includes(p.status)) throw new BadRequestException('Project is busy; cancel or wait for the current job.');
    await this.validatePresentation(ctx, dto.config);
    Object.assign(p, { ...dto, config: dto.config ? { ...p.config, ...dto.config } : p.config });
    return this.projects.save(p);
  }

  @Delete(':id') @MinRole('editor')
  async remove(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    const p = await this.own(ctx, id);
    await this.projects.delete(p.id);
    await this.usage.auditLog(ctx.workspaceId, ctx.user.id, 'project.delete', 'project', id);
    return { ok: true };
  }

  /** Enqueue pipeline steps. `steps` lets the UI run script-only, voice-only, or the full chain. */
  @Post(':id/run') @MinRole('editor')
  async run(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RunDto) {
    const p = await this.own(ctx, id);
    return this.coordinator.run(ctx, p, dto);
  }

  @Post(':id/recover-queue') @MinRole('editor')
  async recoverQueue(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    const project = await this.own(ctx, id);
    if (!await this.coordinator.releaseMissingJob(project)) {
      throw new BadRequestException('The job may still be running or too recent to recover. Wait and check again.');
    }
    return { ok: true };
  }

  @Post(':id/cancel') @MinRole('editor')
  async cancel(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    const p = await this.own(ctx, id);
    if (!ACTIVE.includes(p.status)) throw new BadRequestException('Nothing is running.');
    if (!p.activeJobId) throw new BadRequestException('No active job was found.');
    const result = await this.projects.update({ id, activeJobId: p.activeJobId }, { cancelRequested: true, statusMessage: 'Cancelling...' });
    if (!result.affected) throw new BadRequestException('The job has already finished.');
    if (p.status === 'pending') {
      const job = await this.queue.getJob(p.activeJobId);
      if (job) {
        const removed = await job.remove().then(() => true, () => false);
        if (removed) {
          await this.projects.update({ id, activeJobId: p.activeJobId }, {
            status: 'cancelled', activeJobId: null, activeFinalRender: false, cancelRequested: false, statusMessage: 'Cancelled',
          });
          if (job.data.executionId) await this.executions.update(job.data.executionId, { status: 'cancelled' });
        }
      }
    }
    return { ok: true };
  }

  @Put(':id/timeline') @MinRole('editor')
  async updateTimeline(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    if (!body) throw new BadRequestException('Timeline data is required.');
    const timeline = readTimeline(body);
    return this.projects.manager.transaction(async (manager) => {
      const project = await manager.findOne(Project, { where: { id, workspaceId: ctx.workspaceId }, lock: { mode: 'pessimistic_write' } });
      if (!project) throw new NotFoundException('Project not found');
      if (ACTIVE.includes(project.status)) throw new BadRequestException('Wait for the current render before editing tracks.');
      const assets = await manager.findBy(MediaAsset, { workspaceId: ctx.workspaceId, id: In([...timeline.audio, ...timeline.visuals].map((track) => track.assetId)) });
      for (const clip of timeline.audio) {
        const asset = assets.find((row) => row.id === clip.assetId);
        if (asset?.kind !== 'music' || !asset.duration || clip.sourceIn + clip.duration > asset.duration + 0.01) {
          throw new BadRequestException('Each audio clip must fit within an audio asset in this workspace.');
        }
      }
      for (const clip of timeline.visuals) {
        const asset = assets.find((row) => row.id === clip.assetId);
        if (!asset || !['image', 'video'].includes(asset.kind) ||
            (asset.kind === 'image' && clip.sourceIn !== 0) ||
            (asset.kind === 'video' && (!asset.duration || clip.sourceIn + clip.duration > asset.duration + 0.01))) {
          throw new BadRequestException('Each visual layer must fit within an image or video in this workspace.');
        }
      }
      project.config = { ...project.config, timeline };
      await manager.save(Project, project);
      return timeline;
    });
  }

  @Post(':id/scenes/:sceneId/voice') @MinRole('editor')
  async regenerateVoice(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Param('sceneId', ParseUUIDPipe) sceneId: string) {
    const project = await this.own(ctx, id);
    if (ACTIVE.includes(project.status)) throw new BadRequestException('Wait for the project job to finish before generating narration.');
    const scene = await this.scenes.findOneBy({ id: sceneId, projectId: id });
    if (!scene) throw new NotFoundException('Scene not found');
    if (scene.sourceAudio || !scene.narration.trim()) throw new BadRequestException('Add narration and turn off source audio for this scene.');
    const voice = await this.tts.synthesize(ctx.workspaceId, id, sceneId, project.config?.ttsProvider ?? 'piper',
      project.config?.voiceId ?? 'piper-default', scene.narration, project.config?.voiceSettings, project.config?.voiceLanguage ?? project.language);

    return this.projects.manager.transaction(async (manager) => {
      const current = await manager.findOne(Project, {
        where: { id, workspaceId: ctx.workspaceId }, lock: { mode: 'pessimistic_write' },
      });
      if (!current || ACTIVE.includes(current.status) || +current.updatedAt !== +project.updatedAt) {
        throw new BadRequestException('The project changed. Generate narration again with the latest settings.');
      }
      const currentScene = await manager.findOne(Scene, {
        where: { id: sceneId, projectId: id }, lock: { mode: 'pessimistic_write' },
      });
      if (!currentScene || +currentScene.updatedAt !== +scene.updatedAt || currentScene.sourceAudio || currentScene.narration !== scene.narration) {
        throw new BadRequestException('The scene changed. Generate narration again with the latest text.');
      }
      currentScene.voiceGenerationId = voice.id;
      if (voice.duration) currentScene.duration = Math.max(3, Math.round((voice.duration + 0.4) * 10) / 10);
      await manager.save(Scene, currentScene);
      return { id: voice.id, duration: voice.duration };
    });
  }

  @Post(':id/scenes/:sceneId/regenerate') @MinRole('editor')
  async regen(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Param('sceneId', ParseUUIDPipe) sceneId: string, @Body() dto: RegenDto) {
    return this.scriptSvc.regenerateScene(await this.own(ctx, id), sceneId, dto.instruction);
  }

  @Post(':id/scenes') @MinRole('editor')
  async addScene(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SceneDto) {
    await this.own(ctx, id);
    const n = await this.scenes.count({ where: { projectId: id } });
    return this.scenes.save(this.scenes.create({ projectId: id, position: n, title: dto.title ?? `Scene ${n + 1}`, narration: dto.narration ?? '', visual: dto.visual ?? '', keywords: dto.keywords ?? [], duration: dto.duration ?? 6, transition: dto.transition ?? 'fade', onScreenText: dto.onScreenText ?? '' }));
  }

  @Put(':id/scenes/order') @MinRole('editor')
  async reorder(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReorderDto) {
    await this.own(ctx, id);
    const rows = await this.scenes.findBy({ projectId: id, id: In(dto.ids) });
    if (rows.length !== dto.ids.length) throw new BadRequestException('Unknown scene id in order list');
    await this.scenes.manager.transaction(async (m) => { for (const [i, sid] of dto.ids.entries()) await m.update(Scene, { id: sid, projectId: id }, { position: i }); });
    return this.scenes.find({ where: { projectId: id }, order: { position: 'ASC' } });
  }

  @Patch(':id/scenes/:sceneId') @MinRole('editor')
  async updateScene(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Param('sceneId', ParseUUIDPipe) sceneId: string, @Body() dto: SceneDto) {
    await this.own(ctx, id);
    const s = await this.scenes.findOneBy({ id: sceneId, projectId: id });
    if (!s) throw new NotFoundException('Scene not found');
    const mediaId = dto.mediaAssetId === undefined ? s.mediaAssetId : dto.mediaAssetId;
    const offset = dto.mediaIn ?? (mediaId === s.mediaAssetId ? s.mediaIn : 0);
    if (mediaId && (dto.mediaAssetId !== undefined || dto.mediaIn !== undefined || dto.sourceAudio !== undefined)) {
      const asset = await this.assets.findOneBy({ id: mediaId, workspaceId: ctx.workspaceId });
      if (!asset || !['image', 'video'].includes(asset.kind)) throw new BadRequestException('Choose an image or video from this workspace.');
      if (dto.sourceAudio && asset.kind !== 'video') throw new BadRequestException('Source audio requires a video asset.');
      if (offset > 0 && (asset.kind !== 'video' || !asset.duration || offset >= asset.duration)) {
        throw new BadRequestException('The source start must be earlier than the end of a video asset.');
      }
    }
    dto.mediaIn = mediaId ? offset : 0;
    dto.sourceAudio = !!mediaId && (dto.sourceAudio ?? (mediaId === s.mediaAssetId && s.sourceAudio));
    if (dto.narrationVolume === null) delete dto.narrationVolume;
    if (dto.narration !== undefined && dto.narration !== s.narration) s.voiceGenerationId = null;   // narration changed => stale audio
    if ((dto.narration !== undefined && s.narration !== dto.narration) ||
        (dto.mediaAssetId !== undefined && s.mediaAssetId !== dto.mediaAssetId) ||
        (dto.duration !== undefined && s.duration !== dto.duration) ||
        s.mediaIn !== dto.mediaIn || s.sourceAudio !== dto.sourceAudio) s.captionWords = [];
    Object.assign(s, dto);
    return this.scenes.save(s);
  }

  @Post(':id/scenes/:sceneId/split') @MinRole('editor')
  splitScene(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Param('sceneId', ParseUUIDPipe) sceneId: string, @Body() dto: SplitSceneDto) {
    return this.projects.manager.transaction(async (manager) => {
      const project = await manager.findOne(Project, { where: { id, workspaceId: ctx.workspaceId }, lock: { mode: 'pessimistic_write' } });
      if (!project) throw new NotFoundException('Project not found');
      if (ACTIVE.includes(project.status)) throw new BadRequestException('Wait for this project to finish rendering.');
      const scene = await manager.findOne(Scene, { where: { id: sceneId, projectId: id }, lock: { mode: 'pessimistic_write' } });
      if (!scene) throw new NotFoundException('Scene not found');
      const remainder = Math.round((scene.duration - dto.at) * 1000) / 1000;
      if (remainder < 1) throw new BadRequestException('Each half must be at least one second.');
      if (await manager.count(Scene, { where: { projectId: id } }) >= 200) throw new BadRequestException('This project already has 200 scenes.');
      const words = scene.narration.trim().split(/\s+/).filter(Boolean);
      const split = Math.round(words.length * dto.at / scene.duration);
      const asset = scene.mediaAssetId ? await manager.findOneBy(MediaAsset, { id: scene.mediaAssetId, workspaceId: ctx.workspaceId }) : null;
      const offset = asset?.kind === 'video' && asset.duration ? (scene.mediaIn + dto.at) % asset.duration : 0;
      await manager.createQueryBuilder().update(Scene).set({ position: () => '"position" + 1' })
        .where('"project_id" = :id AND "position" > :position', { id, position: scene.position }).execute();
      const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...fields } = scene;
      const second = manager.create(Scene, {
        ...fields, title: scene.title.slice(0, 105) + ' (continued)', position: scene.position + 1,
        duration: remainder, narration: words.slice(split).join(' '), mediaIn: offset, voiceGenerationId: null, captionWords: [],
      });
      scene.duration = dto.at;
      scene.narration = words.slice(0, split).join(' ');
      scene.voiceGenerationId = null;
      scene.captionWords = [];
      scene.transition = 'none';
      await manager.save(Scene, [scene, second]);
      return second;
    });
  }

  @Delete(':id/scenes/:sceneId') @MinRole('editor')
  async deleteScene(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Param('sceneId', ParseUUIDPipe) sceneId: string) {
    await this.own(ctx, id);
    await this.scenes.delete({ id: sceneId, projectId: id });
    const rest = await this.scenes.find({ where: { projectId: id }, order: { position: 'ASC' } });
    await Promise.all(rest.map((s, i) => this.scenes.update(s.id, { position: i })));
    return { ok: true };
  }

  @Post(':id/shorts') @MinRole('editor')
  async shortDraft(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ShortDraftDto) {
    const project = await this.own(ctx, id);
    if (ACTIVE.includes(project.status)) throw new BadRequestException('Wait for the source project job to finish.');
    const scenes = await this.scenes.find({ where: { projectId: id, id: In(dto.sceneIds) }, order: { position: 'ASC' } });
    if (scenes.length !== dto.sceneIds.length) throw new BadRequestException('Choose scenes from this project.');
    const length = Math.ceil(scenes.reduce((sum, scene) => sum + scene.duration, 0));
    if (length > 180) throw new BadRequestException('Choose scenes totaling three minutes or less.');
    const draft = await this.projects.manager.transaction((manager) => this.saveShortDraft(manager, ctx, project, dto.title, scenes, length));
    await this.usage.auditLog(ctx.workspaceId, ctx.user.id, 'project.short_draft', 'project', draft.id);
    return draft;
  }

  @Post(':id/short-variants') @MinRole('editor')
  async shortVariants(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.manager.transaction(async (manager) => {
      const project = await manager.findOne(Project, {
        where: { id, workspaceId: ctx.workspaceId }, lock: { mode: 'pessimistic_write' },
      });
      if (!project) throw new NotFoundException('Project not found');
      if (ACTIVE.includes(project.status)) throw new BadRequestException('Wait for the source project job to finish.');
      const scenes = await manager.find(Scene, { where: { projectId: id }, order: { position: 'ASC' }, take: 40 });
      const variants = planShortVariants(scenes);
      if (!variants.length) throw new BadRequestException('Add at least one scene of 60 seconds or less.');
      const drafts = [];
      for (const variant of variants) {
        const title = project.title.slice(0, 180) + ' · ' + variant.label + ' Short';
        const key = createHash('sha256').update(JSON.stringify([
          project.id, +project.updatedAt, variant.label, variant.scenes.map((scene) => [scene.id, +scene.updatedAt]),
        ])).digest('hex');
        const saved = await manager.getRepository(Project).createQueryBuilder('draft')
          .where("draft.workspace_id = :workspace AND draft.config ->> 'shortVariantKey' = :key", { workspace: ctx.workspaceId, key })
          .getOne() ?? await this.saveShortDraft(manager, ctx, project, title, variant.scenes, Math.ceil(variant.duration), key);
        drafts.push({ id: saved.id, title: saved.title, duration: variant.duration });
      }
      return drafts;
    });
  }

  private async saveShortDraft(manager: EntityManager, ctx: Ctx, project: Project, title: string, scenes: Scene[], length: number, variantKey?: string) {
    const saved = await manager.save(Project, manager.create(Project, {
      workspaceId: ctx.workspaceId, createdBy: ctx.user.id, title,
      topic: project.topic, audience: project.audience, language: project.language, category: project.category,
      format: 'youtube_shorts', aspect: '9:16', resolution: project.resolution, targetDuration: Math.max(10, length),
      config: { ...project.config, timeline: null, captionStyle: 'karaoke', shortVariantKey: variantKey ?? null },
    }));
    const copies = scenes.map(({ id: _scene, createdAt: _created, updatedAt: _updated, ...fields }, position) =>
      manager.create(Scene, { ...fields, projectId: saved.id, position, scriptId: null }));
    await manager.save(Scene, copies);
    return saved;
  }

  @Get(':id/chapters')
  async chapters(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    await this.own(ctx, id);
    const scenes = await this.scenes.find({ where: { projectId: id }, order: { position: 'ASC' } });
    const starts = sceneStarts(scenes);
    const end = starts.length ? starts[starts.length - 1] + scenes[scenes.length - 1].duration : 0;
    const chapters: { start: number; title: string }[] = [];
    for (const [i, scene] of scenes.entries()) {
      const start = Math.floor(starts[i]);
      const previous = chapters[chapters.length - 1];
      if (end - start < 10 || (previous && start - previous.start < 10)) continue;
      chapters.push({ start, title: scene.title.trim().replace(/\s+/g, ' ') || 'Scene ' + (i + 1) });
    }
    return { chapters: chapters.length >= 3 ? chapters : [] };
  }

  @Post(':id/seo') @MinRole('editor')
  async seo(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.scriptSvc.generateSeo(await this.own(ctx, id));
  }

  @Get(':id/subtitles.srt')
  async srt(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    await this.own(ctx, id);
    const s = await this.subs.findOne({ where: { projectId: id }, order: { createdAt: 'DESC' } });
    if (!s) throw new NotFoundException('No subtitles yet');
    res.type('text/plain; charset=utf-8').attachment('subtitles.srt').send(s.content);
  }
}

@ApiTags('files') @ApiBearerAuth() @ApiHeader({ name: 'x-workspace-id', required: true })
@Controller('files')
export class FilesController {
  constructor(
    @InjectRepository(VideoGeneration) private videos: Repository<VideoGeneration>,
    @InjectRepository(Project) private projects: Repository<Project>,
    @InjectRepository(VoiceGeneration) private voices: Repository<VoiceGeneration>,
    @InjectRepository(MediaAsset) private assets: Repository<MediaAsset>,
  ) {}

  private async send(res: Response, rel: string, range: string | undefined, download?: string) {
    const abs = await ensureFile(rel).catch((error) => {
      if ((error as Error).name === 'NoSuchKey') throw new NotFoundException('File not found');
      throw error;
    });
    const size = (await stat(abs).catch(() => { throw new NotFoundException('File not found'); })).size;
    const type = rel.endsWith('.mp4') ? 'video/mp4' : rel.endsWith('.mp3') ? 'audio/mpeg' : rel.endsWith('.wav') ? 'audio/wav' : rel.endsWith('.png') ? 'image/png' : rel.endsWith('.webm') ? 'video/webm' : 'image/jpeg';
    res.setHeader('Accept-Ranges', 'bytes'); res.setHeader('Content-Type', type); res.setHeader('X-Content-Type-Options', 'nosniff');
    if (download) res.setHeader('Content-Disposition', `attachment; filename="${download.replace(/[^\w.\- ]/g, '_')}"`);
    const m = range?.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0, end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start > end || start >= size) { res.status(416).end(); return; }
      res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${size}`).setHeader('Content-Length', end - start + 1);
      createReadStream(abs, { start, end }).pipe(res);
    } else { res.setHeader('Content-Length', size); createReadStream(abs).pipe(res); }
  }

  @Get('video/:id')
  async video(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Query('download') dl: string, @Res() res: Response, @Query('range') _r?: string) {
    const v = await this.videos.findOneBy({ id });
    const p = v && (await this.projects.findOneBy({ id: v.projectId, workspaceId: ctx.workspaceId }));
    if (!v || !p || !v.path) throw new NotFoundException('Video not found');
    return this.send(res, v.path, (res.req.headers.range as string) ?? undefined, dl ? `${p.title}.mp4` : undefined);
  }

  @Get('video/:id/thumb')
  async thumb(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const v = await this.videos.findOneBy({ id });
    const p = v && (await this.projects.findOneBy({ id: v.projectId, workspaceId: ctx.workspaceId }));
    if (!v || !p || !v.thumbPath) throw new NotFoundException('Thumbnail not found');
    return this.send(res, v.thumbPath, undefined);
  }

  @Get('voice/:id')
  async voice(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Query('download') dl: string, @Res() res: Response) {
    const v = await this.voices.findOneBy({ id, workspaceId: ctx.workspaceId });
    if (!v) throw new NotFoundException('Audio not found');
    return this.send(res, v.path, (res.req.headers.range as string) ?? undefined, dl ? `narration.${v.path.split('.').pop()}` : undefined);
  }

  @Get('asset/:id')
  async asset(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const a = await this.assets.findOneBy({ id, workspaceId: ctx.workspaceId });
    if (!a) throw new NotFoundException('Asset not found');
    return this.send(res, a.path, (res.req.headers.range as string) ?? undefined);
  }
}

@ApiTags('voice') @ApiBearerAuth() @ApiHeader({ name: 'x-workspace-id', required: true })
@Controller('voice')
export class VoiceController {
  constructor(private tts: TtsService, private usage: UsageService) {}

  @Get('voices') voices(@Ctx() ctx: Ctx) { return this.tts.listVoices(ctx.workspaceId); }

  @Post('estimate') estimate(@Body() b: { provider: string; text: string }) { return this.tts.estimate(b.provider, b.text ?? ''); }

  /** Preview/scene voice generation. Cached: identical requests are free. */
  @Post('generate') @MinRole('editor')
  async generate(@Ctx() ctx: Ctx, @Body() dto: VoiceDto) {
    const r = await this.tts.synthesize(ctx.workspaceId, null, null, dto.provider, dto.voiceId, dto.text, dto.settings, dto.language);
    return { id: r.id, duration: r.duration, characters: r.characters, cached: r.cached, commercialUse: r.commercialUse, licenseNote: r.licenseNote, provider: r.provider, language: dto.language };
  }

}

@ApiTags('media') @ApiBearerAuth() @ApiHeader({ name: 'x-workspace-id', required: true })
@Controller('media')
export class MediaController {
  constructor(private stock: StockService, @InjectRepository(MediaAsset) private assets: Repository<MediaAsset>, private worker: WorkerClient) {}

  @Get('search')
  search(@Ctx() ctx: Ctx, @Query('q') q: string, @Query('kind') kind: 'video' | 'image' = 'video', @Query('orientation') o?: string, @Query('provider') p?: string) {
    if (!q || q.length < 2 || q.length > 100) throw new BadRequestException('q must be 2-100 characters');
    if (!['video', 'image'].includes(kind)) throw new BadRequestException('kind must be video|image');
    return this.stock.search(ctx.workspaceId, q, kind, o && ['landscape', 'portrait', 'square'].includes(o) ? o : undefined, p && ['pexels', 'pixabay'].includes(p) ? p : undefined);
  }

  @Post('ingest') @MinRole('editor')
  ingest(@Ctx() ctx: Ctx, @Body() hit: any) {
    if (!hit?.provider || !hit?.externalId || !hit?.downloadUrl) throw new BadRequestException('Invalid asset');
    return this.stock.ingest(ctx.workspaceId, hit);
  }

  @Post('import') @MinRole('editor')
  async importStock(@Ctx() ctx: Ctx, @Body() dto: StockImportDto) {
    const { hits } = await this.stock.search(ctx.workspaceId, dto.query, dto.kind, dto.orientation, dto.provider);
    const hit = hits.find((asset) => asset.externalId === dto.externalId);
    if (!hit) throw new NotFoundException('This stock asset is unavailable. Try the search again.');
    return this.stock.ingest(ctx.workspaceId, hit);
  }

  @Post('upload') @MinRole('editor')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 200 * 1024 * 1024, files: 1 } }))
  upload(@Ctx() ctx: Ctx, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('file is required');
    return this.stock.upload(ctx.workspaceId, file);
  }

  @Post(':id/extract-audio') @MinRole('editor')
  async extractAudio(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    const asset = await this.assets.findOneBy({ id, workspaceId: ctx.workspaceId, kind: 'video' });
    if (!asset) throw new NotFoundException('Video not found.');
    if (!asset.duration || asset.duration > 7200) throw new BadRequestException('Choose a video with a known duration of up to two hours.');
    await ensureFile(asset.path);
    const buffer = await this.worker.extractAudio(asset.path);
    return this.stock.upload(ctx.workspaceId, { buffer, size: buffer.length, originalname: 'podcast-audio.mp3' });
  }

  @Post(':id/highlights') @MinRole('editor')
  async highlights(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    const asset = await this.assets.findOneBy({ id, workspaceId: ctx.workspaceId, kind: 'video' });
    if (!asset?.duration) throw new NotFoundException('Video source not found');
    await ensureFile(asset.path);
    return this.worker.highlights(asset.path);
  }

  @Get('library')
  async library(@Ctx() ctx: Ctx, @Query('favorite') fav?: string, @Query('kind') kind?: string, @Query('page') page = '1') {
    const where: any = { workspaceId: ctx.workspaceId }; if (fav === 'true') where.favorite = true; if (kind) where.kind = kind;
    const take = 30, skip = (Math.max(1, Number(page) || 1) - 1) * take;
    const [items, total] = await this.assets.findAndCount({ where, order: { createdAt: 'DESC' }, take, skip });
    return { items, total };
  }

  @Patch(':id/favorite') @MinRole('editor')
  async favorite(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    const a = await this.assets.findOneBy({ id, workspaceId: ctx.workspaceId });
    if (!a) throw new NotFoundException();
    a.favorite = !a.favorite;
    return this.assets.save(a);
  }
}

@ApiTags('integrations') @ApiBearerAuth() @ApiHeader({ name: 'x-workspace-id', required: true })
@Controller('integrations')
export class IntegrationsController {
  constructor(
    private creds: CredentialsService, private usage: UsageService, private tts: TtsService, private gemini: GeminiProvider, private groq: GroqProvider,
    private stock: StockService, private worker: WorkerClient,
    @InjectRepository(Notification) private notes: Repository<Notification>,
    @InjectRepository(Workspace) private workspaces: Repository<Workspace>,
  ) {}

  /** Provider catalogue + whether each is configured. Never returns key material. */
  @Get()
  async list(@Ctx() ctx: Ctx) {
    const saved = await this.creds.list(ctx.workspaceId);
    const usage = await this.usage.byProvider(ctx.workspaceId);
    return PROVIDERS.map((p) => ({ ...p, configured: p.id === 'piper' ? this.tts.piperAvailable() : saved.some((s) => s.provider === p.id) || (p.needsKey && !!process.env[p.id.toUpperCase() + '_API_KEY']), credential: saved.find((s) => s.provider === p.id) ?? null, usage: usage.find((u) => u.provider === p.id) ?? null }));
  }

  @Put(':provider') @MinRole('admin')
  async save(@Ctx() ctx: Ctx, @Param('provider') provider: string, @Body() dto: CredDto) {
    if (!PROVIDERS.some((p) => p.id === provider && p.needsKey)) throw new BadRequestException('Unknown provider');
    await this.creds.set(ctx.workspaceId, provider, dto.key, dto.plan);
    await this.usage.auditLog(ctx.workspaceId, ctx.user.id, 'credential.save', 'provider', provider);   // never log the key
    return { ok: true, last4: dto.key.trim().slice(-4) };
  }

  @Delete(':provider') @MinRole('admin')
  async remove(@Ctx() ctx: Ctx, @Param('provider') provider: string) {
    await this.creds.remove(ctx.workspaceId, provider);
    await this.usage.auditLog(ctx.workspaceId, ctx.user.id, 'credential.delete', 'provider', provider);
    return { ok: true };
  }

  @Post(':provider/test') @MinRole('admin') @Throttle({ default: { limit: 6, ttl: 60_000 } })
  async test(@Ctx() ctx: Ctx, @Param('provider') provider: string) {
    const { key, revision } = await this.creds.get(ctx.workspaceId, provider);
    try {
      let detail: { tier?: string; used?: number; limit?: number } = {};
      let headers: Headers | undefined;
      if (provider === 'gemini') await this.gemini.test(key);
      else if (provider === 'groq') await this.groq.test(key);
      else if (provider === 'elevenlabs') detail = await this.tts.testElevenLabs(key);
      else if (provider === 'pexels' || provider === 'pixabay') headers = await this.stock.testConnection(provider, key);
      else throw new BadRequestException('This provider cannot be tested yet');
      const testedAt = new Date();
      const quota = provider === 'elevenlabs' ? characterQuota(detail.used, detail.limit, testedAt) : headers ? requestQuota(headers, testedAt) : null;
      await this.creds.recordTest(ctx.workspaceId, provider, revision, {
        status: 'ok', testedAt, quota,
        ...(typeof detail.tier === 'string' && detail.tier && { plan: detail.tier === 'free' ? 'free' : 'paid' }),
      });
      return { ok: true, quota, testedAt };
    } catch (e) {
      if (e instanceof ProviderError) { await this.creds.recordTest(ctx.workspaceId, provider, revision, { testedAt: new Date(), status: e.kind === 'invalid_credentials' ? 'invalid' : e.kind === 'quota_exhausted' ? 'quota' : e.kind === 'rate_limited' ? 'rate_limited' : 'error' }); return { ok: false, kind: e.kind, message: e.message }; }
      throw e;
    }
  }
}

@ApiTags('workspace') @ApiBearerAuth() @ApiHeader({ name: 'x-workspace-id', required: true })
@Controller('workspace')
export class WorkspaceController {
  constructor(
    @InjectRepository(Workspace) private workspaces: Repository<Workspace>, @InjectRepository(Project) private projects: Repository<Project>,
    @InjectRepository(VideoGeneration) private videos: Repository<VideoGeneration>, @InjectRepository(Notification) private notes: Repository<Notification>,
    @InjectRepository(WorkspaceMember) private members: Repository<WorkspaceMember>, 
    @InjectRepository(ScheduledPost) private calendar: Repository<ScheduledPost>,
    private usage: UsageService, private worker: WorkerClient, private jwt: JwtService,
  ) {}

  @Get('calendar')
  async calendarRange(@Ctx() ctx: Ctx, @Query('from') from: string, @Query('to') to: string, @Query('channel') channel?: string) {
    const start = new Date(from), end = new Date(to);
    if (!Number.isFinite(+start) || !Number.isFinite(+end) || end < start || +end - +start > 45 * 86400_000) {
      throw new BadRequestException('Choose a date range of up to 45 days.');
    }
    if (channel && channel !== 'planning' && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(channel)) {
      throw new BadRequestException('Select a valid channel.');
    }
    const rows = await this.calendar.find({
      where: { workspaceId: ctx.workspaceId, publishAt: Between(start, end), ...(channel && { channelId: channel === 'planning' ? IsNull() : channel }) },
      order: { publishAt: 'ASC' }, take: 301,
    });
    const projects = await this.projects.findBy({ workspaceId: ctx.workspaceId, id: In(rows.map((item) => item.projectId)) });
    const titles = new Map(projects.map((project) => [project.id, project.title]));
    return {
      entries: rows.slice(0, 300).flatMap((item) => titles.has(item.projectId) ? [{ id: item.id, projectId: item.projectId, publishAt: item.publishAt, title: titles.get(item.projectId), kind: item.channelId ? 'youtube' : item.metadata?.kind === 'deadline' ? 'deadline' : 'planning', status: item.channelId ? 'YouTube ' + item.status.replaceAll('_', ' ') : item.status }] : []),
      truncated: rows.length > 300,
    };
  }

  @Post('calendar') @MinRole('editor')
  async addCalendarDraft(@Ctx() ctx: Ctx, @Body() dto: CalendarDraftDto) {
    const project = await this.projects.findOneBy({ id: dto.projectId, workspaceId: ctx.workspaceId });
    if (!project) throw new NotFoundException('Project not found');
    return this.calendar.save(this.calendar.create({ workspaceId: ctx.workspaceId, projectId: project.id, publishAt: new Date(dto.publishAt), status: 'draft', approved: false, metadata: { kind: dto.kind ?? 'planning' } }));
  }

  @Patch('calendar/:id') @MinRole('editor')
  async reschedule(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CalendarDateDto) {
    const result = await this.calendar.update({ id, workspaceId: ctx.workspaceId, status: 'draft', approved: false, channelId: IsNull() }, { publishAt: new Date(dto.publishAt) });
    if (!result.affected) throw new NotFoundException('Calendar draft not found');
    return { ok: true };
  }

  @Delete('calendar/:id') @MinRole('editor')
  async deleteCalendarDraft(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    const result = await this.calendar.delete({ id, workspaceId: ctx.workspaceId, status: 'draft', approved: false, channelId: IsNull() });
    if (!result.affected) throw new NotFoundException('Calendar draft not found');
    return { ok: true };
  }

  @Post('progress-ticket')
  async progressTicket(@Ctx() ctx: Ctx) {
    const token = await this.jwt.signAsync(
      { sub: ctx.user.id, workspaceId: ctx.workspaceId, scope: 'project-progress' },
      { secret: config.jwtAccess + ':studio-progress', audience: 'studio-progress', expiresIn: '30s' },
    );
    return { token };
  }

  @Get('summary')
  async summary(@Ctx() ctx: Ctx) {
    const ws = await this.workspaces.findOneByOrFail({ id: ctx.workspaceId });
    const scope = { workspaceId: ctx.workspaceId };
    const completed = this.videos.createQueryBuilder('video')
      .innerJoin(Project, 'project', 'project.id = video.project_id AND project.workspace_id = :workspaceId', scope)
      .where("video.state = 'completed'");
    const [projects, queued, done, week, published, credits] = await Promise.all([
      this.projects.countBy(scope),
      this.projects.countBy({ ...scope, status: In(ACTIVE) }),
      completed.clone().andWhere('video.preview = false').getCount(),
      completed.select("to_char(video.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')", 'day')
        .addSelect('COUNT(*)', 'count').andWhere("video.created_at > now() - interval '7 days'")
        .groupBy('day').orderBy('day').getRawMany<{ day: string; count: string }>(),
      this.calendar.createQueryBuilder('post').where('post.workspace_id = :workspaceId', scope)
        .andWhere("post.status = 'uploaded' AND post.metadata ->> 'actualPrivacy' = 'public'")
        .select("COUNT(DISTINCT post.metadata ->> 'youtubeVideoId')", 'count').getRawOne<{ count: string }>(),
      this.usage.monthlyCredits(ctx.workspaceId),
    ]);
    let worker: any = { status: 'down' }; try { worker = await this.worker.health(); } catch { /* reported as down */ }
    return {
      workspace: { id: ws.id, name: ws.name, settings: ws.settings },
      stats: { projects, videosGenerated: done, queued, published: Number(published?.count ?? 0) },
      week: week.map(({ day, count }) => ({ day, count: Number(count) })),
      credits: { used: credits.credits, budget: Number(ws.settings?.monthlyBudgetCredits ?? 0) },
      worker,
    };
  }

  @Patch('settings') @MinRole('admin')
  async settings(@Ctx() ctx: Ctx, @Body() b: WorkspaceSettingsDto) {
    const ws = await this.workspaces.findOneByOrFail({ id: ctx.workspaceId });
    if (b.name !== undefined && !b.name?.trim()) throw new BadRequestException('Enter a workspace name.');
    if (b.name) ws.name = b.name.trim();
    ws.settings = { ...ws.settings, ...(typeof b.dailyGenerationLimit === 'number' ? { dailyGenerationLimit: b.dailyGenerationLimit } : {}), ...(typeof b.monthlyBudgetCredits === 'number' ? { monthlyBudgetCredits: b.monthlyBudgetCredits } : {}) };
    return this.workspaces.save(ws);
  }

  @Get('notifications')
  notifications(@Ctx() ctx: Ctx) { return this.notes.find({ where: { workspaceId: ctx.workspaceId }, order: { createdAt: 'DESC' }, take: 30 }); }

  @Post('notifications/read') @MinRole('viewer')
  async read(@Ctx() ctx: Ctx) { await this.notes.update({ workspaceId: ctx.workspaceId }, { read: true }); return { ok: true }; }
}
