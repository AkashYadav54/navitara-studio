import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** True for loopback, private, link-local, CGNAT, multicast and metadata ranges (IPv4 + IPv6). */
export function isPrivateIp(ip: string): boolean {
  if (ip.includes(':')) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('fe80') || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('ff')) return true;
    const mapped = v.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateIp(mapped[1]) : false;
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || a >= 224
  );
}

/**
 * Validate a remote URL before fetching: https only, host allow-list, and DNS must not resolve to a private address.
 * Redirects are re-validated by safeFetch.
 */
export async function assertSafeUrl(raw: string, allowedHosts: RegExp[]): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('Invalid URL'); }
  if (u.protocol !== 'https:') throw new Error('Only https URLs are allowed');
  if (u.username || u.password) throw new Error('Credentials in URL are not allowed');
  if (!allowedHosts.some((re) => re.test(u.hostname))) throw new Error(`Host not allowed: ${u.hostname}`);
  if (isIP(u.hostname)) throw new Error('IP literals are not allowed');
  const addrs = await lookup(u.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('URL resolves to a private address');
  return u;
}

export async function safeFetch(raw: string, allowedHosts: RegExp[], init: RequestInit = {}, hops = 3): Promise<Response> {
  let url = (await assertSafeUrl(raw, allowedHosts)).toString();
  for (let i = 0; i <= hops; i++) {
    const res = await fetch(url, { ...init, redirect: 'manual', signal: init.signal ?? AbortSignal.timeout(120_000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = (await assertSafeUrl(new URL(res.headers.get('location')!, url).toString(), allowedHosts)).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects');
}

export const STOCK_HOSTS = [/(^|\.)pexels\.com$/, /(^|\.)pixabay\.com$/];
