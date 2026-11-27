'use client';

import { LANGUAGES, type Language } from '@navitara/shared';
import { useQuery } from '@tanstack/react-query';
import { request } from './studio-api';

export type NarrationVoice = {
  id: string; name: string; provider: string; language?: string; languages?: string[]; accent?: string;
  commercialUse: boolean; note: string;
};

export const narrationLanguageLabels: Record<Language, string> = {
  English: 'English',
  Hindi: 'Hindi (हिन्दी)',
  Hinglish: 'Hinglish (Hindi + English)',
};

export function NarrationLanguageOptions() {
  return LANGUAGES.map((language) => <option key={language} value={language}>{narrationLanguageLabels[language]}</option>);
}

export function useNarrationVoices(workspace: string, enabled = true) {
  return useQuery({
    queryKey: [workspace, 'voices'],
    queryFn: () => request<NarrationVoice[]>('voice/voices', workspace),
    enabled,
    staleTime: 60_000,
  });
}

export const voiceKey = (voice: NarrationVoice) => voice.provider + ':' + voice.id;

function voiceLanguages(voice: NarrationVoice) {
  return [...new Set([voice.language, ...(voice.languages ?? [])].filter(Boolean).map((language) => {
    const code = language?.toLowerCase().split(/[-_]/)[0];
    if (code === 'en' || code === 'eng' || code === 'english') return 'English';
    if (code === 'hi' || code === 'hin' || code === 'hindi') return 'Hindi';
    return undefined;
  }).filter(Boolean))];
}

export function voiceLabel(voice: NarrationVoice) {
  if (voice.provider === 'piper') return voice.name + ' · Local Piper';
  const languages = voiceLanguages(voice);
  return [
    voice.name, 'ElevenLabs', languages.length ? languages.join(', ') : 'Multilingual',
    voice.accent?.replaceAll('_', ' '),
  ].filter(Boolean).join(' · ');
}

export function rankedVoices(voices: NarrationVoice[] = [], language: Language) {
  const rank = (voice: NarrationVoice) => {
    if (voice.provider !== 'elevenlabs') return 0;
    const languages = voiceLanguages(voice);
    if (language === 'English') return languages.includes('English') ? 3 : 1;
    if (languages.includes('Hindi')) return language === 'Hinglish' && languages.includes('English') ? 4 : 3;
    return /india/i.test(voice.accent ?? '') ? 2 : 1;
  };
  return [...voices].sort((a, b) => rank(b) - rank(a));
}
