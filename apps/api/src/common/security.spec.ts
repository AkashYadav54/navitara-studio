import { decrypt, encrypt, redact, sha256 } from './crypto';
import { isPrivateIp, assertSafeUrl, STOCK_HOSTS } from './ssrf';
import { storagePath } from './storage';
import { failFromResponse, ProviderError } from '../providers/errors';

describe('crypto', () => {
  it('round-trips and uses a fresh IV each time', () => {
    const a = encrypt('sk_secret_value_123456'), b = encrypt('sk_secret_value_123456');
    expect(a).not.toEqual(b);
    expect(decrypt(a)).toBe('sk_secret_value_123456');
  });
  it('detects tampering (GCM auth tag)', () => {
    const buf = Buffer.from(encrypt('hello world'), 'base64');
    buf[buf.length - 1] ^= 1;
    expect(() => decrypt(buf.toString('base64'))).toThrow();
  });
  it('redacts keys from text', () => {
    const t = redact('failed with xi-api-key: abcdefghijklmnop1234 and sk_c55a16fe1661f95f369cc934 and AIzaSyA1234567890abcdefghij', ['abcdefghijklmnop1234']);
    expect(t).not.toMatch(/abcdefghijklmnop1234|c55a16fe|AIzaSyA1234/);
  });
  it('hashes deterministically', () => expect(sha256('a')).toBe(sha256('a')));
});

describe('SSRF guard', () => {
  it.each(['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.16.0.1', '172.31.255.255', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1'])('blocks private %s', (ip) => expect(isPrivateIp(ip)).toBe(true));
  it.each(['8.8.8.8', '151.101.1.1', '172.32.0.1', '2606:4700:4700::1111'])('allows public %s', (ip) => expect(isPrivateIp(ip)).toBe(false));
  it('rejects non-https, credentials, IP literals, and foreign hosts', async () => {
    await expect(assertSafeUrl('http://images.pexels.com/a.jpg', STOCK_HOSTS)).rejects.toThrow(/https/);
    await expect(assertSafeUrl('https://user:pw@images.pexels.com/a.jpg', STOCK_HOSTS)).rejects.toThrow(/Credentials/);
    await expect(assertSafeUrl('https://169.254.169.254/latest/meta-data', STOCK_HOSTS)).rejects.toThrow();
    await expect(assertSafeUrl('https://evil.example.com/a.jpg', STOCK_HOSTS)).rejects.toThrow(/not allowed/);
    await expect(assertSafeUrl('https://pexels.com.evil.com/a.jpg', STOCK_HOSTS)).rejects.toThrow(/not allowed/);
    await expect(assertSafeUrl('not a url', STOCK_HOSTS)).rejects.toThrow();
  });
});

describe('storage sandbox', () => {
  it('accepts normal paths', () => expect(storagePath('media/ws/a.mp4')).toContain('media'));
  it.each(['../secret', 'a/../../secret', '/etc/passwd', 'C:\\Windows\\win.ini', '', 'a\0b'])('rejects %j', (p) => expect(() => storagePath(p)).toThrow());
});

describe('provider errors', () => {
  const res = (status: number, body: string, headers: Record<string, string> = {}) => new Response(body, { status, headers });
  const kind = async (r: Response) => { try { await failFromResponse('elevenlabs', r); } catch (e) { return (e as ProviderError).kind; } };
  it('maps the real ElevenLabs 402 body', async () => expect(await kind(res(402, '{"detail":{"code":"paid_plan_required"}}'))).toBe('payment_required'));
  it('maps 401 to invalid credentials', async () => expect(await kind(res(401, 'nope'))).toBe('invalid_credentials'));
  it('maps 429 with quota text to quota_exhausted', async () => expect(await kind(res(429, '{"error":"quota_exceeded"}'))).toBe('quota_exhausted'));
  it('maps plain 429 to rate_limited and keeps retry-after', async () => {
    try { await failFromResponse('groq', res(429, 'slow down', { 'retry-after': '7' })); } catch (e) { expect((e as ProviderError).kind).toBe('rate_limited'); expect((e as ProviderError).retryAfter).toBe(7); }
  });
  it('maps 503 to unavailable', async () => expect(await kind(res(503, 'x'))).toBe('unavailable'));
});
