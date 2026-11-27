import {
  BadGatewayException, BadRequestException, Body, ConflictException, Controller,
  ForbiddenException, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsBoolean, IsIn, IsISO8601, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { Not, IsNull, Raw, Repository } from 'typeorm';
import { Ctx, MinRole } from '../common/auth.guard';
import { ensureFile } from '../common/storage';
import { UsageService } from '../common/usage.service';
import { MediaAsset, Project, ScheduledPost, VideoGeneration, YoutubeChannel } from '../entities';
import { YoutubeService } from './youtube';

class UploadMetadataDto {
  @IsString() @MinLength(1) @MaxLength(100) title: string;
  @IsString() @MaxLength(5000) description: string;
  @IsIn(['private', 'unlisted', 'public']) privacy: 'private' | 'unlisted' | 'public';
  @IsBoolean() madeForKids: boolean;
  @IsBoolean() monetized: boolean;
  @IsOptional() @IsISO8601({ strict: true }) publishAt?: string;
}

class UploadDraftDto extends UploadMetadataDto {
  @IsUUID() projectId: string;
  @IsUUID() videoId: string;
  @IsUUID() channelId: string;
}

class ApproveUploadDto {
  @IsOptional() @IsInt() @Min(0) revision?: number;
}

class YoutubeThumbnailDto {
  @IsUUID() assetId: string;
}

@Injectable()
export class YoutubePublishingService {
  constructor(
    @InjectRepository(ScheduledPost) private posts: Repository<ScheduledPost>,
    @InjectRepository(YoutubeChannel) private channels: Repository<YoutubeChannel>,
    @InjectRepository(Project) private projects: Repository<Project>,
    @InjectRepository(VideoGeneration) private videos: Repository<VideoGeneration>,
    private youtube: YoutubeService,
    private usage: UsageService,
    @InjectRepository(MediaAsset) private assets: Repository<MediaAsset>,
  ) {}

  list(workspaceId: string, projectId?: string) {
    return this.posts.find({ where: { workspaceId, channelId: Not(IsNull()), ...(projectId && { projectId }) }, order: { createdAt: 'DESC' }, take: 50 });
  }

  private async finalVideo(workspaceId: string, projectId: string, videoId: string, monetized: boolean) {
    const project = await this.projects.findOneBy({ id: projectId, workspaceId });
    if (!project) throw new NotFoundException('Project not found');
    const video = await this.videos.findOneBy({ id: videoId, projectId, preview: false, state: 'completed' });
    if (!video?.path) throw new BadRequestException('Select a completed final export.');
    if (monetized && !video.commercialCleared) {
      throw new ForbiddenException('This export has not been cleared for commercial use.');
    }
    return video;
  }

  private checkSchedule(publishAt: Date | null, privacy: string) {
    if (publishAt && (privacy !== 'private' || !(+publishAt > Date.now() + 60_000))) {
      throw new BadRequestException('To schedule a release, choose Private and a time more than one minute ahead.');
    }
  }

  private validateMetadata(dto: UploadMetadataDto) {
    const title = dto.title.trim();
    if (!title || /[<>]/.test(title + dto.description) || Buffer.byteLength(dto.description, 'utf8') > 5000) {
      throw new BadRequestException('Enter a title and description without angle brackets. Descriptions may be up to 5,000 UTF-8 bytes.');
    }
    const publishAt = dto.publishAt ? new Date(dto.publishAt) : null;
    this.checkSchedule(publishAt, dto.privacy);
    return { title, publishAt };
  }

  async draft(ctx: Pick<Ctx, 'workspaceId'>, dto: UploadDraftDto, executionId?: string) {
    const { title, publishAt } = this.validateMetadata(dto);
    await this.finalVideo(ctx.workspaceId, dto.projectId, dto.videoId, dto.monetized);
    const channel = await this.channels.findOneBy({ id: dto.channelId, workspaceId: ctx.workspaceId });
    if (!channel) throw new NotFoundException('Channel not found');
    if (executionId && channel.stats.uploadAuthorized !== true) throw new ForbiddenException('Reconnect the channel with upload access.');
    const saved = await this.posts.manager.transaction(async (manager) => {
      await manager.findOneOrFail(Project, {
        where: { id: dto.projectId, workspaceId: ctx.workspaceId },
        lock: { mode: 'pessimistic_write' },
      });
      const existing = await manager.createQueryBuilder(ScheduledPost, 'post')
        .where('post.workspaceId = :workspaceId AND post.projectId = :projectId', {
          workspaceId: ctx.workspaceId, projectId: dto.projectId,
        })
        .andWhere("post.metadata ->> 'destinationChannel' = :destinationChannel", { destinationChannel: channel.channelId })
        .andWhere("post.metadata ->> 'videoId' = :videoId", { videoId: dto.videoId })
        .getOne();
      if (existing && executionId && existing.metadata.workflowExecutionId === executionId) return existing;
      if (existing) throw new ConflictException('A draft already exists for this export and channel.');
      return manager.save(ScheduledPost, manager.create(ScheduledPost, {
        workspaceId: ctx.workspaceId, projectId: dto.projectId, channelId: channel.id,
        status: 'draft', approved: false, privacy: dto.privacy, publishAt,
        metadata: { title, description: dto.description, videoId: dto.videoId, channelTitle: channel.title, destinationChannel: channel.channelId, madeForKids: dto.madeForKids, monetized: dto.monetized, draftRevision: 0, ...(executionId && { workflowExecutionId: executionId }) },
      }));
    });
    return saved;
  }

  async updateDraft(ctx: Ctx, id: string, dto: UploadMetadataDto) {
    const { title, publishAt } = this.validateMetadata(dto);
    return this.posts.manager.transaction(async (manager) => {
      const post = await manager.findOne(ScheduledPost, {
        where: { id, workspaceId: ctx.workspaceId, channelId: Not(IsNull()) }, lock: { mode: 'pessimistic_write' },
      });
      if (!post) throw new NotFoundException('Upload draft not found');
      if (post.status !== 'draft' || post.approved) throw new ConflictException('Only pending drafts can be edited.');
      await this.finalVideo(ctx.workspaceId, post.projectId, post.metadata.videoId, dto.monetized);
      Object.assign(post, { privacy: dto.privacy, publishAt, metadata: {
        ...post.metadata, title, description: dto.description, madeForKids: dto.madeForKids, monetized: dto.monetized,
        draftRevision: Number(post.metadata.draftRevision ?? 0) + 1,
      } });
      return manager.save(ScheduledPost, post);
    });
  }

  async thumbnail(ctx: Ctx, id: string, assetId: string) {
    const post = await this.posts.findOneBy({ id, workspaceId: ctx.workspaceId, status: 'uploaded' });
    if (!post?.channelId || !/^[\w-]{11}$/.test(post.metadata.youtubeVideoId ?? '')) {
      throw new NotFoundException('A confirmed YouTube upload is required.');
    }
    const asset = await this.assets.findOneBy({ id: assetId, workspaceId: ctx.workspaceId, kind: 'image' });
    if (!asset) throw new NotFoundException('Thumbnail asset not found.');
    if (post.metadata.monetized && !asset.commercialUse) throw new ForbiddenException('This thumbnail is not cleared for commercial use.');
    const path = await ensureFile(asset.path);
    const file = await open(path, 'r').catch(() => null);
    if (!file) throw new NotFoundException('Thumbnail file not found.');
    let image: Buffer;
    try {
      const info = await file.stat();
      if (!info.isFile() || !info.size || info.size > 2 * 1024 * 1024) {
        throw new BadRequestException('Choose a PNG or JPEG up to 2 MB.');
      }
      image = Buffer.alloc(info.size);
      const read = await file.read(image, 0, info.size, 0);
      if (read.bytesRead !== info.size) throw new BadRequestException('The thumbnail file changed. Choose it again.');
    } finally {
      await file.close();
    }
    const isPng = image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const isJpeg = image.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
    if (!isPng && !isJpeg) throw new BadRequestException('Choose a PNG or JPEG image.');
    if (typeof post.metadata.destinationChannel !== 'string') throw new ConflictException('The upload destination could not be verified.');
    const destination = await this.channels.findOneBy({ workspaceId: ctx.workspaceId, channelId: post.metadata.destinationChannel });
    if (!destination) throw new ForbiddenException('Reconnect the destination channel first.');
    const token = await this.youtube.uploadAccess(ctx.workspaceId, destination.id);
    const authorization = 'Bearer ' + token;
    const videoId = String(post.metadata.youtubeVideoId);
    const project = await this.projects.findOneBy({ id: post.projectId, workspaceId: ctx.workspaceId });
    if (project?.format === 'youtube_shorts') {
      const processing = await fetch('https://www.googleapis.com/youtube/v3/videos?' + new URLSearchParams({ part: 'processingDetails', id: videoId }), {
        headers: { authorization }, redirect: 'error', signal: AbortSignal.timeout(20_000),
      }).catch(() => null);
      if (!processing?.ok) throw new BadGatewayException('YouTube processing status is unavailable.');
      const details = await processing.json() as { items?: { processingDetails?: { processingStatus?: string } }[] };
      if (details.items?.[0]?.processingDetails?.processingStatus !== 'succeeded') {
        throw new ConflictException('Wait for YouTube to finish processing the Short before setting its thumbnail.');
      }
    }
    await this.usage.auditLog(ctx.workspaceId, ctx.user.id, 'youtube.thumbnail.approved', 'scheduled_post', id);
    const response = await fetch('https://www.googleapis.com/upload/youtube/v3/thumbnails/set?' + new URLSearchParams({ videoId, uploadType: 'media' }), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { authorization, 'content-type': isPng ? 'image/png' : 'image/jpeg' },
      body: Uint8Array.from(image),
    }).catch(() => null);
    if (!response?.ok) throw new BadGatewayException('YouTube did not confirm the thumbnail. Check YouTube Studio for the current image.');
    post.metadata = { ...post.metadata, thumbnailAssetId: asset.id };
    await this.posts.save(post);
    return { ok: true };
  }

  async approve(ctx: Ctx, id: string, revision?: number) {
    const post = await this.posts.findOneBy({ id, workspaceId: ctx.workspaceId, channelId: Not(IsNull()) });
    if (!post?.channelId) throw new NotFoundException('Upload draft not found');
    if (post.status !== 'draft' || post.approved) throw new ConflictException('This draft has already been submitted.');
    if (revision !== undefined && revision !== Number(post.metadata.draftRevision ?? 0)) throw new ConflictException('This draft changed. Refresh and review the latest draft.');
    this.checkSchedule(post.publishAt, post.privacy);
    const video = await this.finalVideo(ctx.workspaceId, post.projectId, post.metadata.videoId, post.metadata.monetized);
    const path = await ensureFile(video.path!);
    const file = await stat(path).catch(() => null);
    if (!file?.isFile() || !file.size) throw new NotFoundException('The export file is unavailable.');
    const destination = await this.channels.findOneBy({ workspaceId: ctx.workspaceId, channelId: post.metadata.destinationChannel });
    if (!destination) throw new ForbiddenException('Reconnect the destination channel before uploading.');
    const token = await this.youtube.uploadAccess(ctx.workspaceId, destination.id);
    const claimed = await this.posts.update({
      id, workspaceId: ctx.workspaceId, status: 'draft', approved: false,
      metadata: Raw((field) => `COALESCE(${field} ->> 'draftRevision', '0') = :reviewedRevision`, { reviewedRevision: String(post.metadata.draftRevision ?? 0) }),
    }, { approved: true, status: 'uploading' });
    if (!claimed.affected) throw new ConflictException('This draft changed or was submitted. Refresh and review the latest draft.');

    try {
      await this.usage.auditLog(ctx.workspaceId, ctx.user.id, 'youtube.upload.approved', 'scheduled_post', id);
      const authorization = 'Bearer ' + token;
      const session = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&notifySubscribers=false', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { authorization, 'content-type': 'application/json', 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(file.size) },
        body: JSON.stringify({
          snippet: { title: post.metadata.title, description: post.metadata.description, categoryId: '22' },
          status: { privacyStatus: post.privacy, selfDeclaredMadeForKids: post.metadata.madeForKids, ...(post.publishAt && { publishAt: post.publishAt.toISOString() }) },
        }),
      });
      const location = session.headers.get('location');
      if (!session.ok || !location) throw new Error('Upload session unavailable');
      const target = new URL(location);
      if (target.origin !== 'https://www.googleapis.com' || target.pathname !== '/upload/youtube/v3/videos' || target.username || target.password) {
        throw new Error('Unexpected upload session URL');
      }
      const stream = createReadStream(path);
      try {
        const options = {
          method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(15 * 60_000),
          headers: { authorization, 'content-type': 'video/mp4', 'content-length': String(file.size) },
          body: stream, duplex: 'half',
        } as unknown as RequestInit;
        const response = await fetch(target, options);
        if (!response.ok) throw new Error('Upload not confirmed');
        const result = await response.json() as { id?: string; status?: { privacyStatus?: string; publishAt?: string } };
        if (typeof result.id !== 'string' || !/^[\w-]{11}$/.test(result.id)) throw new Error('Upload receipt missing');
        post.metadata = { ...post.metadata, youtubeVideoId: result.id, actualPrivacy: result.status?.privacyStatus, actualPublishAt: result.status?.publishAt };
        post.approved = true;
        post.status = 'uploaded';
        return await this.posts.save(post);
      } finally {
        stream.destroy();
      }
    } catch {
      await this.posts.update({ id, workspaceId: ctx.workspaceId, status: 'uploading' }, { status: 'upload_needs_review' });
      throw new BadGatewayException('Upload could not be confirmed. Check YouTube Studio before taking further action.');
    }
  }
}

@Controller('youtube/uploads')
export class YoutubePublishingController {
  constructor(private publishing: YoutubePublishingService) {}

  @Get()
  list(@Ctx() ctx: Ctx, @Query('projectId', new ParseUUIDPipe({ optional: true })) projectId?: string) { return this.publishing.list(ctx.workspaceId, projectId); }

  @Post() @MinRole('editor')
  draft(@Ctx() ctx: Ctx, @Body() dto: UploadDraftDto) { return this.publishing.draft(ctx, dto); }

  @Patch(':id') @MinRole('editor')
  updateDraft(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UploadMetadataDto) {
    return this.publishing.updateDraft(ctx, id, dto);
  }

  @Post(':id/thumbnail') @MinRole('admin')
  thumbnail(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto: YoutubeThumbnailDto) {
    return this.publishing.thumbnail(ctx, id, dto.assetId);
  }

  @Post(':id/approve') @MinRole('admin')
  approve(@Ctx() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body() dto?: ApproveUploadDto) { return this.publishing.approve(ctx, id, dto?.revision); }
}
