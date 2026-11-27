import { HttpException, HttpStatus } from '@nestjs/common';

/** Provider failure mapped to an HTTP status the UI can act on. Messages never include secrets. */
export class ProviderError extends HttpException {
  constructor(public provider: string, public kind: 'invalid_credentials' | 'account_restricted' | 'quota_exhausted' | 'rate_limited' | 'payment_required' | 'not_configured' | 'bad_request' | 'unavailable', message: string, public retryAfter?: number) {
    const status = {
      invalid_credentials: HttpStatus.UNAUTHORIZED, account_restricted: HttpStatus.FORBIDDEN, quota_exhausted: HttpStatus.PAYMENT_REQUIRED, payment_required: HttpStatus.PAYMENT_REQUIRED,
      rate_limited: HttpStatus.TOO_MANY_REQUESTS, not_configured: HttpStatus.PRECONDITION_FAILED, bad_request: HttpStatus.BAD_REQUEST, unavailable: HttpStatus.BAD_GATEWAY,
    }[kind];
    super({ statusCode: status, code: `${provider}_${kind}`, message, provider, retryAfter }, status === HttpStatus.UNAUTHORIZED ? HttpStatus.FORBIDDEN : status);
  }
}

/** Turn a non-OK provider response into a ProviderError. Honest handling only: we surface limits, never bypass them. */
export async function failFromResponse(provider: string, res: Response): Promise<never> {
  const body = (await res.text().catch(() => '')).slice(0, 400);
  const retry = Number(res.headers.get('retry-after')) || undefined;
  const lower = body.toLowerCase();
  if (provider === 'elevenlabs' && (res.status === 401 || res.status === 403) && lower.includes('detected_unusual_activity')) {
    throw new ProviderError(provider, 'account_restricted', 'ElevenLabs restricted this request after detecting unusual activity. Check your ElevenLabs account for details.');
  }
  if (res.status === 401 || res.status === 403 && /invalid|unauthor|api.?key|permission/.test(lower)) throw new ProviderError(provider, 'invalid_credentials', `${provider}: the API key was rejected. Check it in API Integrations.`);
  if (res.status === 402 || /paid_plan_required|payment/.test(lower)) throw new ProviderError(provider, 'payment_required', `${provider}: this feature needs a paid plan (HTTP 402). Upgrade the plan or switch provider.`);
  if (res.status === 429 || /quota|rate.?limit|resource_exhausted/.test(lower)) {
    const quota = /quota|exceed|credit|resource_exhausted/.test(lower) && !/per minute|rpm/.test(lower);
    throw new ProviderError(provider, quota ? 'quota_exhausted' : 'rate_limited', quota ? `${provider}: quota exhausted. Wait for reset, add credit, or switch provider.` : `${provider}: rate limited. Retrying later${retry ? ` (after ${retry}s)` : ''}.`, retry);
  }
  if (res.status >= 500) throw new ProviderError(provider, 'unavailable', `${provider} is temporarily unavailable (HTTP ${res.status}).`);
  throw new ProviderError(provider, 'bad_request', `${provider} rejected the request (HTTP ${res.status}).`);
}
