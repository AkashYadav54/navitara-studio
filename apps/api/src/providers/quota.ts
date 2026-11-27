export type ProviderQuota = { used: number; limit: number; unit: 'characters' | 'requests'; observedAt: string };

export function characterQuota(used: unknown, limit: unknown, observedAt: Date): ProviderQuota | null {
  if (typeof used !== 'number' || typeof limit !== 'number' ||
      !Number.isSafeInteger(used) || !Number.isSafeInteger(limit) || used < 0 || limit < 0) return null;
  return { used, limit, unit: 'characters', observedAt: observedAt.toISOString() };
}

export function requestQuota(headers: Headers, observedAt: Date): ProviderQuota | null {
  const limitHeader = headers.get('x-ratelimit-limit');
  const remainingHeader = headers.get('x-ratelimit-remaining');
  if (!limitHeader || !remainingHeader || !/^\d+$/.test(limitHeader) || !/^\d+$/.test(remainingHeader)) return null;
  const limit = Number(limitHeader), remaining = Number(remainingHeader);
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(remaining) || remaining > limit) return null;
  return { used: limit - remaining, limit, unit: 'requests', observedAt: observedAt.toISOString() };
}
