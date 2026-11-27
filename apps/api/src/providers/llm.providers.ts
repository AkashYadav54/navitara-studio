import { Injectable } from '@nestjs/common';
import { CredentialsService } from './credentials.service';
import { failFromResponse, ProviderError } from './errors';

export interface LlmRequest { system: string; user: string; json?: boolean; temperature?: number }
export interface LlmProvider {
  id: 'gemini' | 'groq';
  generate(workspaceId: string, req: LlmRequest): Promise<string>;
  test(key: string): Promise<void>;
}

async function post(provider: string, url: string, init: RequestInit) {
  let res: Response;
  try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(90_000) }); }
  catch (e) { throw new ProviderError(provider, 'unavailable', `${provider} is unreachable: ${(e as Error).name}`); }
  if (res.status === 404) throw new ProviderError(provider, 'unavailable', `${provider}: the configured model or API endpoint is unavailable.`);
  if (!res.ok) await failFromResponse(provider, res);
  return res.json() as Promise<any>;
}

@Injectable()
export class GeminiProvider implements LlmProvider {
  id = 'gemini' as const;
  private model = process.env.GEMINI_MODEL ?? 'gemini-3.6-flash';
  constructor(private creds: CredentialsService) {}

  async generate(workspaceId: string, req: LlmRequest) {
    const { key } = await this.creds.get(workspaceId, 'gemini');
    // key goes in a header, not the URL, so it cannot leak into logs or proxies
    const data = await post('gemini', `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: 'user', parts: [{ text: req.user }] }],
        generationConfig: { temperature: req.temperature ?? 0.8, ...(req.json ? { responseMimeType: 'application/json' } : {}) },
      }),
    });
    const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join('') ?? '';
    if (!text) throw new ProviderError('gemini', 'bad_request', 'Gemini returned an empty response (possibly blocked by safety filters).');
    return text;
  }

  async test(key: string) {
    await post('gemini', `https://generativelanguage.googleapis.com/v1beta/models/${this.model}`, { headers: { 'x-goog-api-key': key } });
  }
}

@Injectable()
export class GroqProvider implements LlmProvider {
  id = 'groq' as const;
  private model = process.env.GROQ_MODEL ?? 'openai/gpt-oss-120b';
  constructor(private creds: CredentialsService) {}

  async generate(workspaceId: string, req: LlmRequest) {
    const { key } = await this.creds.get(workspaceId, 'groq');
    const data = await post('groq', 'https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: this.model, temperature: req.temperature ?? 0.8,
        messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
        ...(req.json ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
    const text = data?.choices?.[0]?.message?.content ?? '';
    if (!text) throw new ProviderError('groq', 'bad_request', 'Groq returned an empty response.');
    return text;
  }

  async test(key: string) {
    const catalog = await post('groq', 'https://api.groq.com/openai/v1/models', { headers: { authorization: `Bearer ${key}` } });
    const models: { id: string; active?: boolean }[] = Array.isArray(catalog.data) ? catalog.data : [];
    if (!models.some((model) => model.id === this.model && model.active !== false)) {
      throw new ProviderError('groq', 'unavailable', 'Groq: the configured model is unavailable to this key.');
    }
  }
}

/** Provider chain with fallback: tries the preferred provider, then the others that are configured. */
@Injectable()
export class LlmService {
  constructor(private creds: CredentialsService, private gemini: GeminiProvider, private groq: GroqProvider) {}

  async generate(workspaceId: string, req: LlmRequest, preferred: string = 'gemini'): Promise<{ text: string; provider: string }> {
    const order = [preferred, ...['gemini', 'groq'].filter((p) => p !== preferred)] as ('gemini' | 'groq')[];
    let lastErr: unknown;
    for (const id of order) {
      if (!(await this.creds.has(workspaceId, id))) continue;
      const p = id === 'gemini' ? this.gemini : this.groq;
      try { return { text: await p.generate(workspaceId, req), provider: id }; }
      catch (e) {
        lastErr = e;
        // fall back on quota/rate/availability problems; surface credential or request errors immediately
        if (e instanceof ProviderError && ['quota_exhausted', 'rate_limited', 'unavailable', 'payment_required'].includes(e.kind)) continue;
        throw e;
      }
    }
    if (lastErr) throw lastErr;
    throw new ProviderError('llm', 'not_configured', 'No LLM provider is configured. Add a Gemini or Groq API key in API Integrations (both have free tiers).');
  }
}
