export const CATEGORIES = [
  'Business documentaries', 'Technology', 'Artificial intelligence', 'Horror stories',
  'Motivational content', 'Historical documentaries', 'Science and space', 'Educational content',
  'Financial education', 'Mystery stories',
] as const;

export const LANGUAGES = ['English', 'Hindi', 'Hinglish'] as const;
export const FORMATS = ['youtube_long', 'youtube_shorts', 'instagram_reels', 'documentary', 'storytelling', 'educational'] as const;
export const ASPECTS = ['16:9', '9:16', '1:1'] as const;
export const RESOLUTIONS = ['720p', '1080p'] as const;
export const CAPTION_STYLES = ['karaoke', 'classic', 'none'] as const;
export const TRANSITIONS = ['fade', 'fadeblack', 'wipeleft', 'slideleft', 'circleopen', 'dissolve', 'none'] as const;
export const NARRATION_STYLES = ['Documentary', 'Conversational', 'Dramatic', 'Calm', 'Energetic'] as const;

export type Category = (typeof CATEGORIES)[number];
export type Language = (typeof LANGUAGES)[number];
export type Aspect = (typeof ASPECTS)[number];
export type Resolution = (typeof RESOLUTIONS)[number];
export type CaptionStyle = (typeof CAPTION_STYLES)[number];

export const JOB_STATES = [
  'pending', 'generating_script', 'generating_voiceover', 'downloading_assets',
  'processing_subtitles', 'rendering_video', 'completed', 'failed', 'cancelled',
] as const;
export type JobState = (typeof JOB_STATES)[number];

export type ProviderKind = 'llm' | 'tts' | 'stock' | 'publish';
export type ProviderId = 'gemini' | 'groq' | 'elevenlabs' | 'piper' | 'pexels' | 'pixabay' | 'youtube';

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  kind: ProviderKind;
  needsKey: boolean;
  /** Plan needed to use the API at all. */
  tier: 'free' | 'free-tier' | 'paid';
  /** Whether output may be used in monetized content. 'plan-dependent' = check provider's terms for your plan. */
  commercial: 'yes' | 'plan-dependent' | 'voice-dependent';
  note: string;
  docsUrl: string;
}

export const PROVIDERS: ProviderInfo[] = [
  { id: 'gemini', name: 'Google Gemini', kind: 'llm', needsKey: true, tier: 'free-tier', commercial: 'yes',
    note: 'Script generation. Free tier has rate limits; free-tier prompts may be used by Google to improve products.',
    docsUrl: 'https://ai.google.dev/pricing' },
  { id: 'groq', name: 'Groq', kind: 'llm', needsKey: true, tier: 'free-tier', commercial: 'yes',
    note: 'Fast alternative LLM with a free tier and rate limits.', docsUrl: 'https://console.groq.com/docs' },
  { id: 'elevenlabs', name: 'ElevenLabs', kind: 'tts', needsKey: true, tier: 'free-tier', commercial: 'plan-dependent',
    note: 'Free plan: attribution required and NO commercial use. Paid plans include a commercial licence. The Music API needs a paid plan.',
    docsUrl: 'https://elevenlabs.io/pricing' },
  { id: 'piper', name: 'Piper (local, CPU)', kind: 'tts', needsKey: false, tier: 'free', commercial: 'voice-dependent',
    note: 'Offline CPU TTS. Commercial rights depend on each voice model licence - confirm it before monetizing.',
    docsUrl: 'https://github.com/rhasspy/piper' },
  { id: 'pexels', name: 'Pexels', kind: 'stock', needsKey: true, tier: 'free', commercial: 'yes',
    note: 'Free licence incl. commercial use; attribution appreciated. API is rate-limited.', docsUrl: 'https://www.pexels.com/license/' },
  { id: 'pixabay', name: 'Pixabay', kind: 'stock', needsKey: true, tier: 'free', commercial: 'yes',
    note: 'Pixabay Content Licence allows commercial use. Cache API results for 24 hours per their terms.', docsUrl: 'https://pixabay.com/service/license-summary/' },
  { id: 'youtube', name: 'YouTube Data API v3', kind: 'publish', needsKey: true, tier: 'free-tier', commercial: 'yes',
    note: 'Phase 2: OAuth channel connection and uploads (default quota 10,000 units/day; an upload costs ~1,600).',
    docsUrl: 'https://developers.google.com/youtube/v3/determine_quota_cost' },
];

export interface SceneDto {
  id: string;
  index: number;
  title: string;
  narration: string;
  visual: string;
  keywords: string[];
  duration: number;
  transition: string;
  onScreenText: string;
  audioNote: string;
  needsVerification: boolean;
  sources: string[];
  mediaAssetId: string | null;
  voiceGenerationId: string | null;
}

/** Rough speech rate used to estimate durations before audio exists. */
export const WORDS_PER_SECOND = 2.5;
export const estimateDuration = (text: string) => Math.max(3, Math.round(text.trim().split(/\s+/).filter(Boolean).length / WORDS_PER_SECOND));

export const SCENE_TRANSITION_SECONDS = 0.5;

export function sceneTransitionOverlap(from: { duration: number; transition: string }, to: { duration: number }) {
  return from.transition !== 'none' && (TRANSITIONS as readonly string[]).includes(from.transition) &&
    from.duration > 1.1 && to.duration > 1.1 ? SCENE_TRANSITION_SECONDS : 0;
}

export function sceneStarts(scenes: readonly { duration: number; transition: string }[]): number[] {
  let start = 0;
  return scenes.map((scene, index) => {
    const current = start;
    const next = scenes[index + 1];
    start += scene.duration - (next ? sceneTransitionOverlap(scene, next) : 0);
    return current;
  });
}

export * from './workflow';

export const THUMBNAIL_FONTS = ['Arial', 'Georgia', 'Impact'] as const;
export const THUMBNAIL_THEMES = ['Night', 'Deep sea', 'Ember'] as const;
export type ThumbnailFont = (typeof THUMBNAIL_FONTS)[number];
export type ThumbnailTheme = (typeof THUMBNAIL_THEMES)[number];
export interface ThumbnailLayer {
  text: string;
  font: ThumbnailFont;
  size: number;
  color: string;
  x: number;
  y: number;
}
export interface ThumbnailDesignData {
  theme: ThumbnailTheme;
  backgroundAssetId: string | null;
  backgroundPlacement?: { horizontal: number; vertical: number; zoom: number };
  layers: ThumbnailLayer[];
}

export const VIDEO_THEMES = ['studio', 'ocean', 'ember', 'mono'] as const;
export const VIDEO_THEME_BACKGROUND = { studio: '#0D111C', ocean: '#082C39', ember: '#3D1721', mono: '#181818' } as const;
export function videoThemeBackground(theme: unknown): string {
  return typeof theme === 'string' && Object.prototype.hasOwnProperty.call(VIDEO_THEME_BACKGROUND, theme)
    ? VIDEO_THEME_BACKGROUND[theme as keyof typeof VIDEO_THEME_BACKGROUND] : VIDEO_THEME_BACKGROUND.studio;
}
