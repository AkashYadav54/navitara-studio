import { characterQuota, requestQuota } from './quota';
import { CredentialsService } from './credentials.service';

const testedAt = new Date('2026-11-21T00:00:00.000Z');

it('keeps provider-reported zero and over-limit values without inventing remaining quota', () => {
  expect(characterQuota(12, 10, testedAt)).toEqual({ used: 12, limit: 10, unit: 'characters', observedAt: testedAt.toISOString() });
  expect(characterQuota(0, 0, testedAt)?.used).toBe(0);
  expect(characterQuota('12', 10, testedAt)).toBeNull();
  expect(characterQuota(12, undefined, testedAt)).toBeNull();
});

it('updates a test result only for the credential revision that was tested', async () => {
  const repo = { update: jest.fn() };
  const service = new CredentialsService(repo as never);
  const quota = characterQuota(1, 10, testedAt);
  await service.recordTest('workspace', 'elevenlabs', 'encrypted-revision', { status: 'ok', testedAt, quota });
  expect(repo.update).toHaveBeenCalledWith(
    { workspaceId: 'workspace', provider: 'elevenlabs', encrypted: 'encrypted-revision' },
    expect.objectContaining({ quota, lastTestedAt: testedAt }),
  );
  await service.recordTest('workspace', 'elevenlabs', undefined, { status: 'ok', testedAt, quota });
  expect(repo.update).toHaveBeenCalledTimes(1);
});

it('reads request quotas only when the provider returns both valid headers', () => {
  const headers = new Headers({ 'X-RateLimit-Limit': '100', 'X-RateLimit-Remaining': '0' });
  expect(requestQuota(headers, testedAt)).toEqual({ used: 100, limit: 100, unit: 'requests', observedAt: testedAt.toISOString() });
  headers.delete('X-RateLimit-Remaining');
  expect(requestQuota(headers, testedAt)).toBeNull();
});
