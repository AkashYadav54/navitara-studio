import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { config } from '../config';
import { ProviderError } from '../providers/errors';

/** HTTP client for the FastAPI media worker. */
@Injectable()
export class WorkerClient {
  private headers() { return { 'content-type': 'application/json', 'x-worker-token': config.workerToken }; }

  private async response(method: string, path: string, body?: unknown, timeout = 30_000): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${config.workerUrl}${path}`, { method, headers: this.headers(), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
    } catch {
      throw new ProviderError('media-worker', 'unavailable', `Media worker is not reachable at ${config.workerUrl}. Start it (see README) and make sure ffmpeg is installed.`);
    }
    if (res.status === 503 && path === '/highlights') throw new ServiceUnavailableException('The worker is rendering. Retry clip suggestions after the render finishes.');
    if (!res.ok) throw new ProviderError('media-worker', res.status === 400 ? 'bad_request' : 'unavailable', `Media worker error ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res;
  }

  private async call<T>(method: string, path: string, body?: unknown, timeout?: number): Promise<T> {
    return (await this.response(method, path, body, timeout)).json() as Promise<T>;
  }

  async extractAudio(path: string) {
    const response = await this.response('POST', '/extract-audio', { path }, 150_000);
    return Buffer.from(await response.arrayBuffer());
  }

  motionTiming(path: string, duration: number, shots: number) {
    return this.call<{ cuts: number[] }>('POST', '/motion-timing', { path, duration, shots }, 150_000);
  }

  health() { return this.call<{ status: string; ffmpeg: string }>('GET', '/health'); }
  probe(path: string) { return this.call<{ duration: number | null; width: number | null; height: number | null; has_video: boolean; has_audio: boolean }>('POST', '/probe', { path }); }
  highlights(path: string) { return this.call<{ candidates: { start: number; duration: number; transcript?: string; captionWords?: { text: string; start: number; end: number }[] }[]; method: string }>('POST', '/highlights', { path }, 160_000); }
  startRender(job: unknown) { return this.call<{ id: string }>('POST', '/render', job); }
  status(id: string) { return this.call<{ id: string; state: string; progress: number; stage: string; error?: string; result?: any }>('GET', `/jobs/${id}`); }
  cancel(id: string) { return this.call<unknown>('POST', `/jobs/${id}/cancel`); }
}
