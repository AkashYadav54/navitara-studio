import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { sha256 } from '../common/crypto';
import { putFile } from '../common/storage';
import { safeFetch, STOCK_HOSTS } from '../common/ssrf';
import { UsageService } from '../common/usage.service';
import { MediaAsset } from '../entities';
import { CredentialsService } from './credentials.service';
import { failFromResponse, ProviderError } from './errors';
import { WorkerClient } from '../render/worker.client';

export interface StockHit {
  provider: 'pexels' | 'pixabay';
  externalId: string;
  kind: 'video' | 'image';
  thumbUrl: string;
  downloadUrl: string;
  sourceUrl: string;
  author: string;
  width: number;
  height: number;
  duration: number | null;
  orientation: 'landscape' | 'portrait' | 'square';
  license: string;
  licenseUrl: string;
}

const orient = (w: number, h: number): StockHit['orientation'] => (Math.abs(w - h) < Math.min(w, h) * 0.05 ? 'square' : w > h ? 'landscape' : 'portrait');
const MAX_BYTES = 250 * 1024 * 1024;

@Injectable()
export class StockService {
  private cache = new Map<string, { at: number; hits: StockHit[] }>();
  constructor(
    private creds: CredentialsService,
    private usage: UsageService,
    private worker: WorkerClient,
    @InjectRepository(MediaAsset) private assets: Repository<MediaAsset>,
  ) {}

  /** Search all configured stock providers. Results are cached 24h (also what Pixabay's API terms require). */
  async search(workspaceId: string, q: string, kind: 'video' | 'image', orientation?: string, provider?: string): Promise<{ hits: StockHit[]; warnings: string[] }> {
    const providers = (provider ? [provider] : ['pexels', 'pixabay']) as ('pexels' | 'pixabay')[];
    const hits: StockHit[] = [];
    const warnings: string[] = [];
    for (const p of providers) {
      const ck = `${workspaceId}|${p}|${kind}|${orientation ?? ''}|${q.toLowerCase()}`;
      const c = this.cache.get(ck);
      if (c && Date.now() - c.at < 24 * 3600_000) { hits.push(...c.hits); await this.usage.record(workspaceId, p, 'search', 1, 'requests', 0, true); continue; }
      if (!(await this.creds.has(workspaceId, p))) { warnings.push(`${p} is not configured`); continue; }
      try {
        const r = await this.usage.withCredits(workspaceId, p, 'search', 1, 'requests', 1, () =>
          p === 'pexels' ? this.pexels(workspaceId, q, kind, orientation) : this.pixabay(workspaceId, q, kind, orientation));
        this.cache.set(ck, { at: Date.now(), hits: r });
        hits.push(...r);
      } catch (e) {
        if (e instanceof ProviderError) warnings.push(e.message); else throw e;
      }
    }
    return { hits, warnings };
  }

  async testConnection(provider: 'pexels' | 'pixabay', key: string) {
    const params = new URLSearchParams({ query: 'nature', per_page: '3' });
    const response = provider === 'pexels'
      ? await this.fetchProvider(provider, 'https://api.pexels.com/v1/search?' + params, { authorization: key })
      : await this.fetchProvider(provider, 'https://pixabay.com/api/?' + new URLSearchParams({ key, q: 'nature', per_page: '3', safesearch: 'true' }));
    const result: { photos?: unknown; hits?: unknown } | null = await response.json().catch(() => null);
    if (!result || !Array.isArray(provider === 'pexels' ? result.photos : result.hits)) {
      throw new ProviderError(provider, 'unavailable', 'The provider did not return a valid image search response.');
    }
    return response.headers;
  }

  private async get(provider: string, url: string, headers: Record<string, string> = {}) {
    return (await this.fetchProvider(provider, url, headers)).json() as Promise<any>;
  }

  private async fetchProvider(provider: string, url: string, headers: Record<string, string> = {}) {
    let res: Response;
    try { res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) }); }
    catch { throw new ProviderError(provider, 'unavailable', `${provider} is unreachable.`); }
    if (!res.ok) await failFromResponse(provider, res);
    return res;
  }

  private async pexels(ws: string, q: string, kind: 'video' | 'image', o?: string): Promise<StockHit[]> {
    const { key } = await this.creds.get(ws, 'pexels');
    const params = new URLSearchParams({ query: q, per_page: '12', ...(o ? { orientation: o } : {}) });
    const base = kind === 'video' ? 'https://api.pexels.com/videos/search' : 'https://api.pexels.com/v1/search';
    const d = await this.get('pexels', `${base}?${params}`, { authorization: key });
    if (kind === 'video') {
      return (d.videos ?? []).map((v: any): StockHit | null => {
        const files = (v.video_files ?? []).filter((f: any) => f.file_type === 'video/mp4' && f.width).sort((a: any, b: any) => Math.abs(a.width - 1280) - Math.abs(b.width - 1280));
        const f = files[0];
        return f ? { provider: 'pexels', externalId: String(v.id), kind: 'video', thumbUrl: v.image, downloadUrl: f.link, sourceUrl: v.url, author: v.user?.name ?? 'Unknown', width: f.width, height: f.height, duration: v.duration ?? null, orientation: orient(f.width, f.height), license: 'Pexels License', licenseUrl: 'https://www.pexels.com/license/' } : null;
      }).filter(Boolean);
    }
    return (d.photos ?? []).map((p: any): StockHit => ({ provider: 'pexels', externalId: String(p.id), kind: 'image', thumbUrl: p.src.medium, downloadUrl: p.src.large2x ?? p.src.large, sourceUrl: p.url, author: p.photographer ?? 'Unknown', width: p.width, height: p.height, duration: null, orientation: orient(p.width, p.height), license: 'Pexels License', licenseUrl: 'https://www.pexels.com/license/' }));
  }

  private async pixabay(ws: string, q: string, kind: 'video' | 'image', o?: string): Promise<StockHit[]> {
    const { key } = await this.creds.get(ws, 'pixabay');
    const params = new URLSearchParams({ key, q: q.slice(0, 100), per_page: '12', safesearch: 'true', ...(o && kind === 'image' ? { orientation: o === 'landscape' ? 'horizontal' : o === 'portrait' ? 'vertical' : 'all' } : {}) });
    const d = await this.get('pixabay', `https://pixabay.com/api/${kind === 'video' ? 'videos/' : ''}?${params}`);
    if (kind === 'video') {
      return (d.hits ?? []).map((v: any): StockHit | null => {
        const f = v.videos?.medium?.url ? v.videos.medium : v.videos?.small;
        if (!f?.url) return null;
        const hit: StockHit = { provider: 'pixabay', externalId: String(v.id), kind: 'video', thumbUrl: `https://i.vimeocdn.com/video/${v.picture_id}_640x360.jpg`, downloadUrl: f.url, sourceUrl: v.pageURL, author: v.user ?? 'Unknown', width: f.width, height: f.height, duration: v.duration ?? null, orientation: orient(f.width, f.height), license: 'Pixabay Content Licence', licenseUrl: 'https://pixabay.com/service/license-summary/' };
        return !o || hit.orientation === o ? hit : null;
      }).filter(Boolean);
    }
    return (d.hits ?? []).map((p: any): StockHit => ({ provider: 'pixabay', externalId: String(p.id), kind: 'image', thumbUrl: p.webformatURL, downloadUrl: p.largeImageURL, sourceUrl: p.pageURL, author: p.user ?? 'Unknown', width: p.imageWidth, height: p.imageHeight, duration: null, orientation: orient(p.imageWidth, p.imageHeight), license: 'Pixabay Content Licence', licenseUrl: 'https://pixabay.com/service/license-summary/' }));
  }

  /** Download + cache an asset. Reuses an existing asset (same provider id, or identical bytes). */
  async ingest(workspaceId: string, hit: StockHit): Promise<MediaAsset> {
    const existing = await this.assets.findOneBy({ workspaceId, provider: hit.provider, externalId: hit.externalId });
    if (existing) { await this.usage.record(workspaceId, hit.provider, 'download', 1, 'requests', 0, true); return existing; }
    const res = await safeFetch(hit.downloadUrl, [...STOCK_HOSTS, /(^|\.)vimeocdn\.com$/, /(^|\.)pexels-videos\.com$/]).catch((e) => { throw new ProviderError(hit.provider, 'bad_request', `Blocked or failed download: ${(e as Error).message}`); });
    if (!res.ok) await failFromResponse(hit.provider, res);
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > MAX_BYTES) throw new ProviderError(hit.provider, 'bad_request', 'Asset is too large (>250MB).');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new ProviderError(hit.provider, 'bad_request', 'Asset is too large (>250MB).');
    const hash = sha256(buf);
    const dup = await this.assets.findOneBy({ workspaceId, sha256: hash });
    if (dup) return dup;
    const ext = hit.kind === 'video' ? 'mp4' : /png/.test(res.headers.get('content-type') ?? '') ? 'png' : 'jpg';
    const path = `media/${workspaceId}/${hash}.${ext}`;
    await putFile(path, buf);
    await this.usage.record(workspaceId, hit.provider, 'download', 1, 'requests', 0);
    return this.assets.save(this.assets.create({
      workspaceId, provider: hit.provider, externalId: hit.externalId, kind: hit.kind, path, thumbUrl: hit.thumbUrl, sourceUrl: hit.sourceUrl,
      author: hit.author, license: hit.license, licenseUrl: hit.licenseUrl, commercialUse: true, width: hit.width, height: hit.height,
      duration: hit.duration, orientation: hit.orientation, sha256: hash, sizeBytes: buf.length,
    }));
  }

  /** Secure user upload: type sniffing by magic bytes, size cap, content-addressed name (no user-controlled path). */
  async upload(workspaceId: string, file: { buffer: Buffer; originalname: string; size: number }): Promise<MediaAsset> {
    const b = file.buffer;
    const kind = this.sniff(b);
    if (!kind) throw new ProviderError('upload', 'bad_request', 'Unsupported file. Allowed: MP4/WebM/MOV video, JPG/PNG/WebP image, MP3/WAV audio.');
    const hash = sha256(b);
    const dup = await this.assets.findOneBy({ workspaceId, sha256: hash });
    if (dup) return dup;
    const path = `media/${workspaceId}/${hash}.${kind.ext}`;
    await putFile(path, b);
    let meta: any = {};
    try { meta = await this.worker.probe(path); } catch { /* worker optional for uploads */ }
    return this.assets.save(this.assets.create({
      workspaceId, provider: 'upload', externalId: null, kind: kind.kind, path, sourceUrl: null, author: 'You',
      license: 'User-provided (you confirm you hold the rights)', commercialUse: true, width: meta.width ?? null, height: meta.height ?? null,
      duration: meta.duration ?? null, orientation: meta.width && meta.height ? orient(meta.width, meta.height) : null, sha256: hash, sizeBytes: b.length,
    }));
  }

  private sniff(b: Buffer): { kind: string; ext: string } | null {
    const hex = b.subarray(0, 12).toString('hex');
    if (hex.startsWith('ffd8ff')) return { kind: 'image', ext: 'jpg' };
    if (hex.startsWith('89504e47')) return { kind: 'image', ext: 'png' };
    if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return { kind: 'image', ext: 'webp' };
    if (b.subarray(4, 8).toString() === 'ftyp') return { kind: 'video', ext: 'mp4' };
    if (hex.startsWith('1a45dfa3')) return { kind: 'video', ext: 'webm' };
    if (hex.startsWith('494433') || hex.startsWith('fffb') || hex.startsWith('fff3')) return { kind: 'music', ext: 'mp3' };
    if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WAVE') return { kind: 'music', ext: 'wav' };
    return null;
  }
}
