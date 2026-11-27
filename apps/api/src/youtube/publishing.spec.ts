import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import { putFile, removeFile } from '../common/storage';
import { YoutubePublishingService } from './publishing';

const ctx = { workspaceId: 'ws', user: { id: 'reviewer', email: 'reviewer@example.test' }, role: 'admin' as const };

describe('YouTube publishing approval', () => {
  const path = 'tests/youtube-' + randomUUID() + '.mp4';
  const imagePath = 'tests/youtube-' + randomUUID() + '.png';
  beforeAll(async () => {
    await putFile(path, Buffer.from('locally tested upload'));
    await putFile(imagePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aef0AAAAASUVORK5CYII=', 'base64'));
  });
  afterAll(async () => { await removeFile(path); await removeFile(imagePath); });
  afterEach(() => jest.restoreAllMocks());

  function setup(commercialCleared = true) {
    const post = {
      id: 'draft', workspaceId: 'ws', projectId: 'project', channelId: 'channel', status: 'draft', approved: false, privacy: 'private', publishAt: null,
      metadata: { videoId: 'export', destinationChannel: 'youtube-channel', monetized: true, madeForKids: false, title: 'Coastal light', description: 'Draft reviewed by an admin' },
    };
    const posts = {
      findOneBy: jest.fn(async () => structuredClone(post)),
      update: jest.fn(async (criteria, update) => {
        if (post.status !== criteria.status) return { affected: 0 };
        Object.assign(post, update);
        return { affected: 1 };
      }),
      save: jest.fn(async (update) => Object.assign(post, update)),
    };
    const channels = { findOneBy: jest.fn(async () => ({ id: 'channel' })) };
    const projects = { findOneBy: jest.fn(async () => ({ id: 'project' })) };
    const videos = { findOneBy: jest.fn(async () => ({ path, commercialCleared })) };
    const youtube = { uploadAccess: jest.fn(async () => 'mock-access-token') };
    const audit = { auditLog: jest.fn(async () => undefined) };
    const assets = { findOneBy: jest.fn(async () => ({ id: 'image', path: imagePath, commercialUse: true })) };
    const service = new YoutubePublishingService(posts as never, channels as never, projects as never, videos as never, youtube as never, audit as never, assets as never);
    return { service, posts, post, audit, assets };
  }

  it('claims an approved upload once and records the actual provider receipt', async () => {
    const { service, posts, audit } = setup();
    const request = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=test' } }))
      .mockResolvedValueOnce(Response.json({ id: 'abcdefghijk', status: { privacyStatus: 'private' } }));
    const result = await Promise.allSettled([service.approve(ctx, 'draft'), service.approve(ctx, 'draft')]);
    expect(result.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(audit.auditLog).toHaveBeenCalledTimes(1);
    expect(posts.save).toHaveBeenCalledWith(expect.objectContaining({
      approved: true, status: 'uploaded', metadata: expect.objectContaining({ youtubeVideoId: 'abcdefghijk', actualPrivacy: 'private' }),
    }));
  });

  it('sends a private scheduled upload and stores the date confirmed by YouTube', async () => {
    const { service, post, posts } = setup();
    const publishAt = new Date(Date.now() + 86_400_000);
    Object.assign(post, { publishAt });
    const request = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=test' } }))
      .mockResolvedValueOnce(Response.json({ id: 'abcdefghijk', status: { privacyStatus: 'private', publishAt: publishAt.toISOString() } }));

    await service.approve(ctx, 'draft');

    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).status).toEqual({
      privacyStatus: 'private', selfDeclaredMadeForKids: false, publishAt: publishAt.toISOString(),
    });
    expect(posts.save).toHaveBeenCalledWith(expect.objectContaining({
      status: 'uploaded', metadata: expect.objectContaining({ actualPrivacy: 'private', actualPublishAt: publishAt.toISOString() }),
    }));
  });

  it('rejects a stale reviewed revision before contacting YouTube', async () => {
    const { service, post, posts } = setup();
    Object.assign(post.metadata, { draftRevision: 2 });
    const request = jest.spyOn(global, 'fetch');
    await expect(service.approve(ctx, 'draft', 1)).rejects.toThrow('Refresh and review the latest draft');
    expect(posts.update).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('blocks uncleared commercial exports before contacting Google', async () => {
    const { service, posts } = setup(false);
    const request = jest.spyOn(global, 'fetch');
    await expect(service.approve(ctx, 'draft')).rejects.toBeInstanceOf(ForbiddenException);
    expect(request).not.toHaveBeenCalled();
    expect(posts.update).not.toHaveBeenCalled();
  });

  it('requires review after an unconfirmed upload instead of submitting again', async () => {
    const { service, post } = setup();
    const request = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=test' } }))
      .mockRejectedValueOnce(new Error('Connection lost during upload'));
    await expect(service.approve(ctx, 'draft')).rejects.toThrow('Upload could not be confirmed');
    expect(post.status).toBe('upload_needs_review');
    await expect(service.approve(ctx, 'draft')).rejects.toThrow('already been submitted');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('applies a workspace thumbnail to a confirmed video without reuploading it', async () => {
    const { service, posts, post, assets } = setup();
    post.status = 'uploaded';
    Object.assign(post.metadata, { youtubeVideoId: 'abcdefghijk' });
    const request = jest.spyOn(global, 'fetch').mockResolvedValueOnce(Response.json({ items: [] }));
    await expect(service.thumbnail(ctx, 'draft', 'image')).resolves.toEqual({ ok: true });
    expect(assets.findOneBy).toHaveBeenCalledWith({ workspaceId: 'ws', kind: 'image', id: 'image' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(expect.stringContaining('/thumbnails/set?videoId=abcdefghijk'), expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ 'content-type': 'image/png' }),
    }));
    expect(posts.save).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ thumbnailAssetId: 'image' }) }));
  });
});
