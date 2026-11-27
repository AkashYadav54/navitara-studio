import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { Repository } from 'typeorm';
import { config } from '../config';
import { sha256 } from '../common/crypto';
import { putFile, fileExists } from '../common/storage';
import { UsageService } from '../common/usage.service';
import { VoiceGeneration } from '../entities';
import { CredentialsService } from './credentials.service';
import { failFromResponse, ProviderError } from './errors';
import { WorkerClient } from '../render/worker.client';

export interface VoiceSettings { stability: number; speed: number; similarity: number }
export const DEFAULT_VOICE: VoiceSettings = { stability: 0.5, speed: 1, similarity: 0.75 };

export interface TtsResult { audio: Buffer; ext: 'mp3' | 'wav'; commercialUse: boolean; licenseNote: string }
export interface VoiceInfo {
  id: string; name: string; provider: string; language?: string; languages?: string[]; accent?: string;
  previewUrl?: string; commercialUse: boolean; note: string;
}

type ElevenLabsVoice = {
  voice_id: string; name: string; preview_url?: string; labels?: { language?: string; accent?: string };
  verified_languages?: { language?: string }[];
};

/** ElevenLabs: free plan = non-commercial + attribution; paid plans include commercial rights. */
const elCommercial = (plan: string | null) => !!plan && plan !== 'free';
const piperCommercial = () => /^(MIT|CC0(?:-1\.0)?|CC-BY(?:-\d\.\d)?|CC-BY-SA(?:-\d\.\d)?|Apache(?:-2\.0)?|public domain)$/i.test(config.piperLicense.trim());
const EL_NOTE = (plan: string | null) => elCommercial(plan)
  ? 'Paid ElevenLabs plan: commercial use permitted per ElevenLabs terms.'
  : 'ElevenLabs FREE plan: attribution required and commercial/monetized use is NOT permitted.';

@Injectable()
export class TtsService {
  private log = new Logger('TTS');
  constructor(
    private creds: CredentialsService,
    private usage: UsageService,
    private worker: WorkerClient,
    @InjectRepository(VoiceGeneration) private voices: Repository<VoiceGeneration>,
  ) {}

  /** Estimated provider credits (ElevenLabs bills ~1 credit per character; local TTS is free). */
  estimate(provider: string, text: string) {
    const chars = text.length;
    return { characters: chars, credits: provider === 'elevenlabs' ? chars : 0 };
  }

  async listVoices(workspaceId: string): Promise<VoiceInfo[]> {
    const out: VoiceInfo[] = [];
    const piper = this.piperAvailable();
    if (piper) out.push({ id: 'piper-default', name: 'Piper local voice', provider: 'piper', commercialUse: piperCommercial(), note: config.piperLicense ? `Voice licence declared in PIPER_MODEL_LICENSE: ${config.piperLicense}` : 'Voice licence unknown. Set PIPER_MODEL_LICENSE after reading the model card; until then it is treated as NON-commercial.' });
    if (await this.creds.has(workspaceId, 'elevenlabs')) {
      try {
        const { key, plan } = await this.creds.get(workspaceId, 'elevenlabs');
        const res = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(20_000) });
        if (!res.ok) await failFromResponse('elevenlabs', res);
        const data = await res.json() as { voices?: ElevenLabsVoice[] };
        for (const voice of data.voices ?? []) {
          const languages = [voice.labels?.language, ...(voice.verified_languages ?? []).map(({ language }) => language)];
          out.push({
            id: voice.voice_id, name: voice.name, provider: 'elevenlabs', language: voice.labels?.language,
            languages: [...new Set(languages.filter((language): language is string => typeof language === 'string' && !!language))],
            accent: voice.labels?.accent, previewUrl: voice.preview_url, commercialUse: elCommercial(plan), note: EL_NOTE(plan),
          });
        }
      } catch (e) { if (!(e instanceof ProviderError) || ['invalid_credentials', 'account_restricted'].includes(e.kind)) throw e; this.log.warn(`voice list: ${e.message}`); }
    }
    return out;
  }

  piperAvailable() { return !!config.piperBin && !!config.piperModel && existsSync(config.piperBin) && existsSync(config.piperModel); }

  /**
   * Generate narration. Cache-first: identical (provider, voice, settings, text) never hits the API twice.
   */
  async synthesize(workspaceId: string, projectId: string | null, sceneId: string | null, provider: string, voiceId: string, text: string, settings: Partial<VoiceSettings> = {}, language?: string) {
    const s = { ...DEFAULT_VOICE, ...settings };
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) throw new ProviderError(provider, 'bad_request', 'Nothing to narrate: the scene narration is empty.');
    // Hinglish uses automatic language detection so the model can read mixed Hindi and English.
    const languageCode = provider === 'elevenlabs' ? (language === 'English' ? 'en' : language === 'Hindi' ? 'hi' : undefined) : undefined;
    const cacheKey = sha256(JSON.stringify(languageCode ? [provider, voiceId, s, clean, languageCode] : [provider, voiceId, s, clean]));
    const hit = await this.voices.findOneBy({ workspaceId, cacheKey });
    if (hit && await fileExists(hit.path)) {
      await this.usage.record(workspaceId, provider, 'tts', hit.characters, 'characters', 0, true);
      return { ...(await this.voices.save(Object.assign(hit, { projectId, sceneId }))), cached: true };
    }

    if (provider !== 'elevenlabs' && provider !== 'piper') throw new ProviderError(provider, 'bad_request', `Unknown TTS provider: ${provider}`);
    const { credits } = this.estimate(provider, clean);
    const r = await this.usage.withCredits(workspaceId, provider, 'tts', clean.length, 'characters', credits, () =>
      provider === 'elevenlabs' ? this.elevenlabs(workspaceId, voiceId, clean, s, languageCode) : this.piper(clean));

    const path = `voice/${workspaceId}/${cacheKey}.${r.ext}`;
    await putFile(path, r.audio);
    let duration = 0;
    try { duration = (await this.worker.probe(path)).duration ?? 0; } catch { duration = clean.split(' ').length / 2.5; }
    const row = await this.voices.save(this.voices.create({
      workspaceId, projectId, sceneId, provider, voiceId, cacheKey, path, duration, characters: clean.length,
      settings: { ...s, ...(languageCode && { languageCode }) }, commercialUse: r.commercialUse, licenseNote: r.licenseNote,
    }));
    return { ...row, cached: false };
  }

  private async elevenlabs(workspaceId: string, voiceId: string, text: string, s: VoiceSettings, languageCode?: string): Promise<TtsResult> {
    if (!/^[A-Za-z0-9]{10,40}$/.test(voiceId)) throw new ProviderError('elevenlabs', 'bad_request', 'Invalid ElevenLabs voice id.');
    const { key, plan } = await this.creds.get(workspaceId, 'elevenlabs');
    let res: Response;
    try {
      res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
        method: 'POST', headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2', ...(languageCode && { language_code: languageCode }), voice_settings: { stability: s.stability, similarity_boost: s.similarity, speed: Math.min(1.2, Math.max(0.7, s.speed)) } }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (e) { throw new ProviderError('elevenlabs', 'unavailable', `ElevenLabs is unreachable: ${(e as Error).name}`); }
    if (!res.ok) await failFromResponse('elevenlabs', res);
    return { audio: Buffer.from(await res.arrayBuffer()), ext: 'mp3', commercialUse: elCommercial(plan), licenseNote: EL_NOTE(plan) };
  }

  /** Local CPU TTS. Text goes via stdin and args are a fixed array, so there is no command injection surface. */
  private piper(text: string): Promise<TtsResult> {
    if (!this.piperAvailable()) throw new ProviderError('piper', 'not_configured', 'Piper is not installed. Set PIPER_BIN and PIPER_MODEL in .env (see README).');
    const known = piperCommercial();
    return new Promise((resolve, reject) => {
      const p = spawn(config.piperBin, ['--model', config.piperModel, '--output_file', '-'], { stdio: ['pipe', 'pipe', 'pipe'] });
      const chunks: Buffer[] = [];
      let err = '';
      p.stdout.on('data', (d) => chunks.push(d));
      p.stderr.on('data', (d) => (err += d));
      p.on('error', (e) => reject(new ProviderError('piper', 'unavailable', `Piper failed to start: ${e.message}`)));
      p.on('close', (code) => code === 0 && chunks.length
        ? resolve({ audio: Buffer.concat(chunks), ext: 'wav', commercialUse: known, licenseNote: known ? `Local voice, licence: ${config.piperLicense}` : 'Local Piper voice with unverified licence: treated as NON-commercial until PIPER_MODEL_LICENSE is set.' })
        : reject(new ProviderError('piper', 'unavailable', `Piper exited with code ${code}: ${err.slice(0, 200)}`)));
      p.stdin.end(text);
    });
  }

  async testElevenLabs(key: string) {
    const res = await fetch('https://api.elevenlabs.io/v1/user', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) await failFromResponse('elevenlabs', res);
    const u: any = await res.json();
    const sub = u.subscription ?? {};
    return { tier: sub.tier as string | undefined, used: sub.character_count as number | undefined, limit: sub.character_limit as number | undefined };
  }
}
