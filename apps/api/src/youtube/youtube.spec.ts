import { ForbiddenException } from '@nestjs/common';
import { encrypt } from '../common/crypto';
import { YoutubeController, YoutubeService } from './youtube';

describe('YouTube report requests', () => {
  function service(revenueAuthorized: boolean) {
    const channels = { findOneBy: jest.fn(async () => ({
      channelId: 'owned-channel', encryptedRefreshToken: encrypt('disposable-refresh-token'), stats: { revenueAuthorized },
    })) };
    const youtube = new YoutubeService({} as never, {} as never, channels as never);
    jest.spyOn(youtube as unknown as { token: () => Promise<unknown> }, 'token').mockResolvedValue({ access_token: 'mock-access' });
    return youtube;
  }

  afterEach(() => jest.restoreAllMocks());

  it('requests authorized top videos with the required sort and bound', async () => {
    const send = jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({ columnHeaders: [{ name: 'video' }], rows: [['abcdefghijk']] }));
    const report = await service(false).analytics('workspace', 'channel', 'videos');
    const url = new URL(String(send.mock.calls[0][0]));
    expect(url.searchParams.get('ids')).toBe('channel==owned-channel');
    expect(url.searchParams.get('dimensions')).toBe('video');
    expect(url.searchParams.get('sort')).toBe('-views');
    expect(url.searchParams.get('maxResults')).toBe('25');
    expect(report.rows).toEqual([['abcdefghijk']]);
  });

  it('uses the selected region and returns only chart titles and validated video IDs', async () => {
    const send = jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({
      items: [{ id: 'abcdefghijk', snippet: { title: 'A popular topic', channelTitle: 'Example channel' } }],
    }));
    await expect(service(false).trends('workspace', 'channel', 'IN')).resolves.toEqual({
      region: 'IN', videos: [{ id: 'abcdefghijk', title: 'A popular topic', channelTitle: 'Example channel' }],
    });
    const url = new URL(String(send.mock.calls[0][0]));
    expect(url.searchParams.get('chart')).toBe('mostPopular');
    expect(url.searchParams.get('regionCode')).toBe('IN');
    expect(url.searchParams.get('maxResults')).toBe('8');
  });

  it('rejects recommendations that cite videos outside the fetched chart', async () => {
    const trends = jest.fn().mockResolvedValue({ videos: [{ id: 'abcdefghijk', title: 'A popular topic' }] });
    const provider = { generate: jest.fn().mockResolvedValue({
      provider: 'gemini', text: JSON.stringify({ ideas: [{ title: 'Original idea', angle: 'A fresh angle', sourceId: 'other-video' }] }),
    }) };
    const controller = new YoutubeController({ trends } as never, provider as never, { record: jest.fn() } as never);
    await expect(controller.recommendations({ workspaceId: 'workspace' } as never, 'channel', 'IN')).rejects.toThrow('invalid ideas');
    expect(trends).toHaveBeenCalledWith('workspace', 'channel', 'IN');
  });

  it('checks monetary consent before requesting estimates', async () => {
    const send = jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({ columnHeaders: [{ name: 'estimatedRevenue' }], rows: [[4.5]] }));
    await expect(service(false).analytics('workspace', 'channel', 'revenue')).rejects.toBeInstanceOf(ForbiddenException);
    expect(send).not.toHaveBeenCalled();
    const report = await service(true).analytics('workspace', 'channel', 'revenue');
    const url = new URL(String(send.mock.calls[0][0]));
    expect(url.searchParams.get('metrics')).toBe('estimatedRevenue');
    expect(report).toEqual(expect.objectContaining({ currency: 'USD', rows: [[4.5]] }));
  });
});
