'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Download, Search, Upload } from 'lucide-react';
import type { Language } from '@navitara/shared';
import { NarrationLanguageOptions, narrationLanguageLabels, rankedVoices, useNarrationVoices, voiceKey, voiceLabel, type NarrationVoice } from './narration-voices';
import { ErrorMessage } from './error-message';
import { media, request } from './studio-api';

type Asset = { id: string; kind: 'image' | 'video' | 'music'; title?: string; originalName?: string; provider: string; license: string; favorite: boolean };
type StockHit = { provider: string; externalId: string; thumbUrl: string; author: string; license: string };
type StockSearch = { query: string; kind: string; orientation?: string };

export function MediaLibrary({ workspace, editable }: { workspace: string; editable: boolean }) {
  const client = useQueryClient();
  const [filter, setFilter] = useState('');
  const [favorite, setFavorite] = useState(false);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState<StockSearch>();
  const [selected, select] = useState<Asset>();
  const params = new URLSearchParams({ page: String(page), ...(filter && { kind: filter }), ...(favorite && { favorite: 'true' }) });
  const saved = useQuery({ queryKey: [workspace, 'media', params.toString()], queryFn: () => request<{ items: Asset[]; total: number }>('media/library?' + params, workspace) });
  const results = useQuery({
    queryKey: [workspace, 'stock', search],
    queryFn: () => request<{ hits: StockHit[]; warnings: string[] }>('media/search?' + new URLSearchParams({ q: search!.query, kind: search!.kind, ...(search!.orientation && { orientation: search!.orientation }) }), workspace),
    enabled: !!search,
    staleTime: 5 * 60_000,
  });
  const edit = useMutation({
    mutationFn: (change: { path: string; method: string; data?: unknown }) => request<Asset>(change.path, workspace, change.method, change.data),
    onSuccess: (asset) => {
      select(asset);
      return client.invalidateQueries({ queryKey: [workspace, 'media'] });
    },
  });

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get('file');
    if (!(file instanceof File) || file.size === 0) return;
    if (file.size > 200 * 1024 * 1024) {
      const input = form.elements.namedItem('file') as HTMLInputElement;
      input.setCustomValidity('Choose a file up to 200 MB.');
      input.reportValidity();
      return;
    }
    edit.mutate({ path: 'media/upload', method: 'POST', data }, { onSuccess: () => form.reset() });
  }

  return <>
    <div className="heading"><h1>Media library</h1><p>Find stock footage, upload your own assets, and select saved media from a project scene.</p></div>
    <section className="panel">
      <h2>Find stock media</h2>
      <form className="tool-form" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const query = String(data.get('query')).trim();
        if (query.length >= 2) setSearch({ query, kind: String(data.get('kind')), orientation: String(data.get('orientation')) || undefined });
      }}>
        <label>Search terms<input name="query" minLength={2} maxLength={100} required placeholder="Mountain sunrise" /></label>
        <label>Asset type<select name="kind"><option value="video">Video</option><option value="image">Image</option></select></label>
        <label>Orientation<select name="orientation"><option value="">Any orientation</option><option value="landscape">Landscape</option><option value="portrait">Portrait</option><option value="square">Square</option></select></label>
        <button className="primary" disabled={results.isFetching}><Search size={16} /> Search</button>
      </form>
      <ErrorMessage error={results.error} />
      {results.data && <>
        {results.data.warnings.length > 0 && <p>{results.data.warnings.join(' · ')}</p>}
        {results.data.hits.length === 0 && <p>No stock assets found.</p>}
        <div className="project-grid tool-grid">{results.data.hits.map((hit) => <article className="project-card" key={hit.provider + hit.externalId}>
          <div className="thumbnail">{hit.thumbUrl && <img alt="" loading="lazy" src={hit.thumbUrl} />}</div>
          <div><strong>{hit.author}</strong><small>{hit.license}</small>{editable && <button disabled={edit.isPending} onClick={() => edit.mutate({ path: 'media/import', method: 'POST', data: { ...search, externalId: hit.externalId, provider: hit.provider } })}>Save to library</button>}</div>
        </article>)}</div>
      </>}
    </section>
    <section className="panel">
      <h2>Workspace assets</h2>
      {editable && <form className="tool-form" onSubmit={upload}>
        <label>Upload media<input type="file" name="file" required accept="image/jpeg,image/png,video/mp4,video/webm,audio/mpeg,audio/wav" onChange={(event) => event.currentTarget.setCustomValidity('')} /></label>
        <button className="primary" disabled={edit.isPending}><Upload size={16} /> Upload</button>
      </form>}
      <div className="button-row">
        <select aria-label="Filter saved assets" value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1); }}><option value="">All types</option><option value="image">Images</option><option value="video">Video</option><option value="music">Audio</option></select>
        <button aria-pressed={favorite} onClick={() => { setFavorite(!favorite); setPage(1); }}>Favorites</button>
      </div>
      <ErrorMessage error={saved.error ?? edit.error} />
      {edit.isPending && <p role="status">Saving asset…</p>}
      {selected && <div className="asset-preview">
        {selected.kind === 'image' ? <img src={media('files/asset/' + selected.id, workspace)} alt={selected.title ?? 'Selected image'} /> :
          selected.kind === 'video' ? <video controls src={media('files/asset/' + selected.id, workspace)} /> :
          <audio controls src={media('files/asset/' + selected.id, workspace)} />}
      </div>}
      {saved.isSuccess && saved.data.items.length === 0 && <p>No saved assets match these filters.</p>}
      <div className="project-grid tool-grid">{saved.data?.items.map((asset) => <article className="panel" key={asset.id}>
        <strong>{asset.title || asset.originalName || asset.provider + ' ' + asset.kind}</strong>
        <p>{asset.license}</p>
        <div className="button-row"><button onClick={() => select(asset)}>Preview</button>{editable && <button aria-pressed={asset.favorite} disabled={edit.isPending} onClick={() => edit.mutate({ path: 'media/' + asset.id + '/favorite', method: 'PATCH' })}>{asset.favorite ? 'Unfavorite' : 'Favorite'}</button>}</div>
      </article>)}</div>
      {saved.data && saved.data.total > 30 && <div className="button-row"><button disabled={page === 1} onClick={() => setPage(page - 1)}>Previous page</button><span>Page {page}</span><button disabled={page * 30 >= saved.data.total} onClick={() => setPage(page + 1)}>Next page</button></div>}
    </section>
  </>;
}

type AudioSource = { id: string; kind: 'music' | 'video'; author?: string; duration: number | null };

export function AudioStudio({ workspace }: { workspace: string }) {
  const router = useRouter();
  const client = useQueryClient();
  const [output, setOutput] = useState<'video' | 'audio'>('video');
  const [selected, setSelected] = useState<AudioSource>();
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [resolution, setResolution] = useState('1080p');
  const [aspect, setAspect] = useState('9:16');
  const inputs = useQuery({
    queryKey: [workspace, 'media', 'audio-studio', output],
    queryFn: async () => {
      const audio = await request<{ items: AudioSource[] }>('media/library?kind=music', workspace);
      if (output === 'video') return audio.items;
      const videos = await request<{ items: AudioSource[] }>('media/library?kind=video', workspace);
      return [...audio.items, ...videos.items];
    },
  });
  const upload = useMutation({
    mutationFn: (file: File) => {
      const data = new FormData();
      data.set('file', file);
      return request<AudioSource>('media/upload', workspace, 'POST', data);
    },
    onSuccess: (asset, file) => {
      setSelected(asset);
      setTitle((previous) => previous || file.name.replace(/\.[^.]+$/, '').slice(0, 200));
      if (asset.kind === 'video') setOutput('audio');
      return client.invalidateQueries({ queryKey: [workspace, 'media'] });
    },
  });
  const extract = useMutation({
    mutationFn: (id: string) => request<AudioSource>('media/' + id + '/extract-audio', workspace, 'POST'),
    onSuccess: (asset) => {
      setSelected(asset);
      return client.invalidateQueries({ queryKey: [workspace, 'media'] });
    },
  });
  const create = useMutation({
    mutationFn: (assetId: string) => request<{ id: string }>('projects/audio-draft', workspace, 'POST', {
      assetId, title: title.trim(), aspect, resolution, ...(brief.trim() && { brief: brief.trim() }),
    }),
    onSuccess: ({ id }) => {
      void client.invalidateQueries({ queryKey: [workspace, 'projects'] });
      router.push('/projects/' + id);
    },
  });
  const busy = upload.isPending || extract.isPending || create.isPending;
  const all = inputs.data ?? [];
  const sources = selected && !all.some((asset) => asset.id === selected.id) ? [selected, ...all] : all;
  const sourceUrl = selected ? media('files/asset/' + selected.id, workspace) : undefined;
  return <>
    <div className="heading"><h1>Audio studio</h1><p>Build a video around a recording, or export the audio from a podcast video.</p></div>
    <section className="panel work-form form-fields">
      <label>Output<select disabled={busy} value={output} onChange={(event) => setOutput(event.target.value as 'video' | 'audio')}>
        <option value="video">Video with original audio</option><option value="audio">Audio only</option>
      </select></label>
      <label>Upload source<input type="file" disabled={busy}
        accept={output === 'audio' ? 'audio/mpeg,audio/wav,video/mp4,video/webm,video/quicktime' : 'audio/mpeg,audio/wav'}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (!file) return;
          if (file.size > 200 * 1024 * 1024) {
            event.currentTarget.setCustomValidity('Choose a file under 200 MB.');
            event.currentTarget.reportValidity();
            return;
          }
          event.currentTarget.setCustomValidity('');
          event.currentTarget.value = '';
          upload.mutate(file);
        }} /></label>
      <label>Or choose from Media library<select disabled={busy} value={selected?.id ?? ''} onChange={(event) => setSelected(sources.find((asset) => asset.id === event.target.value))}>
        <option value="">Choose a recording</option>
        {sources.map((asset, index) => <option key={asset.id} value={asset.id}>{asset.kind === 'video' ? 'Video' : 'Audio'} {index + 1}{asset.author ? ' · ' + asset.author : ''}{asset.duration ? ' · ' + Math.round(asset.duration) + 's' : ''}</option>)}
      </select></label>
      <ErrorMessage error={upload.error ?? extract.error ?? create.error ?? inputs.error} />
      {upload.isPending && <p role="status">Saving source…</p>}
      {extract.isPending && <p role="status">Extracting audio…</p>}
      {sourceUrl && (selected?.kind === 'video'
        ? <video key={sourceUrl} controls preload="metadata" src={sourceUrl} />
        : <audio key={sourceUrl} controls preload="metadata" aria-label="Recording preview" src={sourceUrl} />)}
      {output === 'audio' && selected?.kind === 'video' && <div><button className="primary" disabled={busy} onClick={() => extract.mutate(selected.id)}>Extract MP3</button></div>}
      {output === 'audio' && selected?.kind === 'music' && <div><a className="button primary" href={sourceUrl + '&download=1'}><Download size={16} /> Download audio</a></div>}
      {output === 'video' && selected?.kind === 'video' && <p>Choose Audio only to extract this video’s soundtrack first.</p>}
      {output === 'video' && <form className="form-fields" onSubmit={(event) => {
        event.preventDefault();
        if (selected?.kind === 'music' && selected.duration && !busy) create.mutate(selected.id);
      }}>
        <label>Project title<input required minLength={3} maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>Aspect ratio<select value={aspect} onChange={(event) => setAspect(event.target.value)}>
          <option value="9:16">Portrait 9:16</option><option value="16:9">Landscape 16:9</option><option value="1:1">Square 1:1</option>
        </select></label>
        <label>Export resolution<select value={resolution} onChange={(event) => setResolution(event.target.value)}>
          <option value="720p">720p</option><option value="1080p">1080p</option><option value="4k">4K</option>
        </select></label>
        <label>Stock footage idea <small>Optional · Paste your full video brief</small>
          <textarea rows={8} maxLength={12000} placeholder="Describe the story, the moving shots you want, and how the mood should change." value={brief} onChange={(event) => setBrief(event.target.value)} />
        </label>
        {brief.trim() && <p className="small">Gemini or Groq plans the shots. NAVITARA looks for cuts near audio accents, and the project searches for stock video clips.</p>}
        {create.isPending && <p role="status">Creating the shot plan…</p>}
        <div><button className="primary" disabled={busy || selected?.kind !== 'music' || !selected.duration}>Create video draft</button></div>
      </form>}
    </section>
  </>;
}

type VoiceClip = { id: string; duration: number; cached: boolean; commercialUse: boolean; licenseNote: string; language?: Language };

const narrationSamples: Record<Language, string> = {
  English: 'Welcome to NAVITARA Studio. Let’s tell your story.',
  Hindi: 'नमस्ते! आज हम आपकी कहानी को एक नई आवाज़ देंगे।',
  Hinglish: 'आज एक quick tip देखते हैं। अपनी story को एक simple idea से शुरू करो।',
};
const languageTags: Record<Language, string> = { English: 'en', Hindi: 'hi', Hinglish: 'hi' };

export function VoiceStudio({ workspace, editable }: { workspace: string; editable: boolean }) {
  const voices = useNarrationVoices(workspace);
  const [language, setLanguage] = useState<Language>('English');
  const [choice, setChoice] = useState('');
  const [text, setText] = useState(narrationSamples.English);
  const [speed, setSpeed] = useState(1);
  const [stability, setStability] = useState(0.5);
  const options = rankedVoices(voices.data, language);
  const voice = options.find((item) => voiceKey(item) === choice) ?? options[0];
  const generate = useMutation({
    mutationFn: async ({ voice, text, language }: { voice: NarrationVoice; text: string; language: Language }) => {
      const clip = await request<VoiceClip>('voice/generate', workspace, 'POST', {
        provider: voice.provider, voiceId: voice.id, text, language, settings: { speed, stability },
      });
      return { clip, language };
    },
  });

  function changeLanguage(next: Language) {
    setText((current) => current === narrationSamples[language] ? narrationSamples[next] : current);
    setLanguage(next);
    setChoice('');
  }

  return <>
    <div className="heading"><h1>Voice studio</h1><p>Try a voice in English, Hindi, or Hinglish with your own narration.</p></div>
    <form className="panel work-form form-fields" onSubmit={(event) => {
      event.preventDefault();
      if (voice && text.trim()) generate.mutate({ voice, text: text.trim(), language });
    }}>
      <ErrorMessage error={voices.error ?? generate.error} />
      {voices.isSuccess && !voice && <p>No voices are configured. Set up ElevenLabs or a local Piper model in Integrations.</p>}
      <div className="config-grid form-fields">
        <label>Narration language<select value={language} onChange={(event) => changeLanguage(event.target.value as Language)}>
          <NarrationLanguageOptions />
        </select></label>
        <label>Voice<select value={voice ? voiceKey(voice) : ''} onChange={(event) => setChoice(event.target.value)}>
          {!voice && <option value="">No voices available</option>}
          {options.map((item) => <option key={voiceKey(item)} value={voiceKey(item)}>{voiceLabel(item)}</option>)}
        </select></label>
      </div>
      {voice && <p className={voice.commercialUse ? 'small' : 'error'}>{voice.note}</p>}
      {voice?.provider === 'piper' && <p className="small">Piper uses the language of the installed local model.</p>}
      <label>Narration<textarea rows={5} lang={languageTags[language]} value={text} required maxLength={5000} onChange={(event) => setText(event.target.value)} /></label>
      {language === 'Hinglish' && <small>Mix Hindi and English in the same sentence. You can write the Hindi words in देवनागरी.</small>}
      {text !== narrationSamples[language] && <div><button type="button" onClick={() => setText(narrationSamples[language])}>Use {language} sample</button></div>}
      {voice?.provider === 'elevenlabs' && <>
        <div className="config-grid form-fields">
          <label>Speed · {speed.toFixed(2)}×<input type="range" min={0.7} max={1.2} step={0.05} value={speed} onChange={(event) => setSpeed(Number(event.target.value))} /></label>
          <label>Stability · {Math.round(stability * 100)}%<input type="range" min={0} max={1} step={0.05} value={stability} onChange={(event) => setStability(Number(event.target.value))} /></label>
        </div>
        <small>Estimated credits · {text.trim().length.toLocaleString()}</small>
      </>}
      <div className="button-row"><button className="primary" disabled={!editable || !voice || !text.trim() || generate.isPending}>{generate.isPending ? 'Generating…' : 'Generate sample'}</button></div>
      {generate.data && <div className="form-fields">
        <strong>{narrationLanguageLabels[generate.data.language]} sample</strong>
        <p>{generate.data.clip.licenseNote}{generate.data.clip.cached ? ' · Reused cached audio' : ''}</p>
        <audio key={generate.data.clip.id} controls preload="metadata" aria-label={generate.data.language + ' audio preview'} src={media('files/voice/' + generate.data.clip.id, workspace)} />
        <div><a className="button" href={media('files/voice/' + generate.data.clip.id, workspace) + '&download=1'}><Download size={16} /> Download audio</a></div>
      </div>}
    </form>
  </>;
}

const seoFields = {
  titles: 'Titles',
  descriptions: 'Descriptions',
  tags: 'Tags',
  hashtags: 'Hashtags',
  pinnedComments: 'Pinned comments',
  thumbnailText: 'Thumbnail text',
  shortsIdeas: 'Short-form ideas',
} as const;
type SeoDraft = Record<keyof typeof seoFields, string[]> & { provider: string };

export function SeoAssistant({ workspace, projectId }: { workspace: string; projectId: string }) {
  const chapters = useQuery({ queryKey: [workspace, 'project', projectId, 'chapters'], queryFn: () => request<{ chapters: { start: number; title: string }[] }>('projects/' + projectId + '/chapters', workspace) });
  const [notice, setNotice] = useState('');
  const [edits, setEdits] = useState<Partial<Record<keyof typeof seoFields, string>>>({});
  const draft = useMutation({
    mutationFn: () => request<SeoDraft>('projects/' + projectId + '/seo', workspace, 'POST'),
    onSuccess: () => setEdits({}),
  });
  const fields = Object.keys(seoFields) as (keyof typeof seoFields)[];
  const valueFor = (field: keyof typeof seoFields) => edits[field] ?? draft.data?.[field].join(field === 'tags' || field === 'hashtags' ? ', ' : '\n\n') ?? '';
  const chapterText = (chapters.data?.chapters ?? []).map(({ start, title }) => {
    const minutes = Math.floor(start / 60);
    return (minutes >= 60 ? Math.floor(minutes / 60) + ':' : '') + String(minutes % 60).padStart(2, '0') + ':' + String(start % 60).padStart(2, '0') + ' ' + title;
  }).join('\n');

  function downloadMetadata() {
    const blocks = fields.flatMap((field) => valueFor(field).trim() ? [seoFields[field] + '\n' + valueFor(field).trim()] : []);
    if (chapterText) blocks.push('Video chapters\n' + chapterText);
    const url = URL.createObjectURL(new Blob([blocks.join('\n\n') + '\n'], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'youtube-metadata.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="panel">
    <div className="section-title"><h2>YouTube SEO assistant</h2><button className="primary" disabled={draft.isPending} onClick={() => { setNotice(''); draft.mutate(); }}>{draft.isPending ? 'Drafting…' : 'Generate metadata'}</button></div>
    <p>Generate editable metadata variants from the project using Gemini or Groq.</p>
    <ErrorMessage error={draft.error ?? chapters.error} />
    {chapters.data && <div className="form-fields seo-fields">
      <div className="section-title"><h3>Video chapters</h3><button type="button" onClick={() => void chapters.refetch()}>Refresh chapters</button></div>
      {chapters.data.chapters.length ? <label>Copy-ready chapter markers<textarea rows={chapters.data.chapters.length} readOnly value={chapterText} /></label> : <p>Chapters need at least three scene boundaries spaced ten seconds apart.</p>}
    </div>}
    {draft.data && <div className="form-fields seo-fields" key={draft.submittedAt}>
      {fields.map((field) => draft.data[field].length > 0 && <form key={field} className="form-fields" onSubmit={async (event) => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget).get('copy') ?? '');
        try { await navigator.clipboard.writeText(value); setNotice('Copied ' + seoFields[field].toLowerCase() + '.'); }
        catch { setNotice('Clipboard access failed. You can select and copy the text.'); }
      }}>
        <label>{seoFields[field]}<textarea name="copy" rows={field === 'descriptions' ? 6 : 3} value={valueFor(field)} onChange={(event) => setEdits({ ...edits, [field]: event.target.value })} /></label>
        <div><button>Copy {seoFields[field].toLowerCase()}</button></div>
      </form>)}
    </div>}
    {(draft.data || chapterText) && <button type="button" onClick={downloadMetadata}>Download metadata</button>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}

export function ShortDraft({ workspace, project, scenes, busy }: {
  workspace: string;
  project: { id: string; title: string };
  scenes: { id: string; title: string; duration: number }[];
  busy: boolean;
}) {
  const [selected, select] = useState<string[]>([]);
  const client = useQueryClient();
  const router = useRouter();
  const duration = scenes.reduce((total, scene) => selected.includes(scene.id) ? total + scene.duration : total, 0);
  const action = useMutation({
    mutationFn: (title: string) => request<{ id: string }>('projects/' + project.id + '/shorts', workspace, 'POST', { title, sceneIds: selected }),
    onSuccess: (short) => {
      void client.invalidateQueries({ queryKey: [workspace, 'projects'] });
      void client.invalidateQueries({ queryKey: [workspace, 'summary'] });
      router.push('/projects/' + short.id);
    },
  });

  const variants = useMutation({
    mutationFn: () => request<{ id: string; title: string; duration: number }[]>('projects/' + project.id + '/short-variants', workspace, 'POST'),
    onSuccess: async () => { await Promise.all([
      client.invalidateQueries({ queryKey: [workspace, 'projects'] }),
      client.invalidateQueries({ queryKey: [workspace, 'summary'] }),
    ]); },
  });

  return <details className="panel"><summary>Build a Short from these scenes</summary>
    <form className="form-fields seo-fields" onSubmit={(event) => {
      event.preventDefault();
      action.mutate(String(new FormData(event.currentTarget).get('title') ?? ''));
    }}>
      <p>Select up to three minutes of scenes for a vertical draft with word-by-word captions.</p>
      <label>Short title<input name="title" minLength={3} maxLength={200} required defaultValue={project.title.slice(0, 190) + ' · Short'} /></label>
      <fieldset className="short-scenes">
        <legend>Scenes · {Math.ceil(duration)}s selected</legend>
        {scenes.map((scene) => <label key={scene.id}>
          <input type="checkbox" checked={selected.includes(scene.id)} onChange={(event) => select(event.target.checked ? [...selected, scene.id] : selected.filter((id) => id !== scene.id))} />
          {scene.title} · {scene.duration}s
        </label>)}
      </fieldset>
      <ErrorMessage error={action.error} />
      <div><button className="primary" disabled={busy || action.isPending || duration === 0 || duration > 180}>Create vertical draft</button></div>
    </form>
    <div className="form-fields seo-fields">
      <div><button type="button" disabled={busy || variants.isPending || action.isPending || !scenes.length} onClick={() => variants.mutate()}>
        {variants.isPending ? 'Creating variants…' : 'Create automatic variants'}
      </button></div>
      <p>Creates distinct vertical drafts using consecutive scenes that fit 15, 30 or 60 seconds.</p>
      <ErrorMessage error={variants.error} />
      {variants.isSuccess && <ul>{variants.data.map((draft) => <li key={draft.id}>
        <Link href={'/projects/' + draft.id}>{draft.title}</Link> · {Math.ceil(draft.duration)}s
      </li>)}</ul>}
    </div>
  </details>;
}

type VideoAsset = { id: string; provider: string; author?: string; duration: number | null };
type Highlight = { start: number; duration: number; transcript?: string; captionWords?: { text: string; start: number; end: number }[] };

export function UploadedClip({ workspace }: { workspace: string }) {
  const assets = useQuery({ queryKey: [workspace, 'media', 'clip-videos'], queryFn: () => request<{ items: VideoAsset[] }>('media/library?kind=video', workspace) });
  const [assetId, select] = useState('');
  const [start, setStart] = useState(0);
  const [duration, setDuration] = useState(20);
  const [transcript, setTranscript] = useState('');
  const [timing, setTiming] = useState<Highlight>();
  const asset = assets.data?.items.find((item) => item.id === assetId);
  const router = useRouter();
  const client = useQueryClient();
  const suggestions = useMutation({
    mutationFn: () => request<{ candidates: Highlight[]; method: string }>('media/' + assetId + '/highlights', workspace, 'POST'),
  });
  const create = useMutation({
    mutationFn: (title: string) => request<{ id: string }>('projects/clip', workspace, 'POST', { title, assetId, start, duration, transcript, ...(timing && timing.start === start && timing.duration === duration && timing.transcript === transcript ? { captionWords: timing.captionWords } : {}) }),
    onSuccess: ({ id }) => {
      void client.invalidateQueries({ queryKey: [workspace, 'projects'] });
      router.push('/projects/' + id);
    },
  });

  return <section className="panel work-form">
    <h2>Clip an uploaded video</h2>
    <p>Find likely visual cut points or enter a range. The draft crops to portrait and keeps the source audio.</p>
    <ErrorMessage error={assets.error ?? suggestions.error ?? create.error} />
    {assets.isSuccess && !assets.data.items.length && <p>Upload a video in the media library to get started.</p>}
    <form className="form-fields seo-fields" onSubmit={(event) => {
      event.preventDefault();
      create.mutate(String(new FormData(event.currentTarget).get('title') ?? ''));
    }}>
      <label>Source video<select required value={assetId} disabled={suggestions.isPending || create.isPending} onChange={(event) => {
        const next = event.target.value;
        select(next);
        setStart(0);
        setTranscript('');
        setTiming(undefined);
        setDuration(Math.min(20, Math.floor(100 * (assets.data?.items.find((item) => item.id === next)?.duration ?? 0)) / 100));
        suggestions.reset();
      }}>
        <option value="" disabled>Choose a source video</option>
        {assets.data?.items.filter((item) => (item.duration ?? 0) >= 1).map((item, index) => <option key={item.id} value={item.id}>{item.author ?? item.provider + ' video ' + (index + 1)} · {Math.round(item.duration!)}s</option>)}
      </select></label>
      {asset && <video key={asset.id} controls preload="metadata" src={media('files/asset/' + asset.id, workspace)} />}
      <div><button type="button" disabled={!asset || suggestions.isPending} onClick={() => suggestions.mutate()}>{suggestions.isPending ? 'Analyzing…' : 'Suggest clip ranges'}</button></div>
      {suggestions.data && <div className="form-fields">
        <p>{suggestions.data.method === 'speech' ? 'Ranked speech excerpts' : suggestions.data.method === 'visual_changes' ? 'Suggested from visual cuts' : 'Spaced ranges for manual review'}</p>
        <div className="button-row">{suggestions.data.candidates.map((clip) => <button key={clip.start} type="button" onClick={() => {
          setStart(clip.start);
          setTranscript(clip.transcript ?? '');
          setDuration(clip.duration);
          setTiming(clip);
        }}>Start at {clip.start}s</button>)}</div>
      </div>}
      <div className="form-fields config-grid">
        <label>Start (seconds)<input required type="number" min={0} max={asset?.duration ?? 14400} step="any" value={start} onChange={(event) => { setStart(Number(event.target.value)); setTranscript(''); }} /></label>
        <label>Clip duration (seconds)<input required type="number" min={1} max={120} step="any" value={duration} onChange={(event) => { setDuration(Number(event.target.value)); setTranscript(''); }} /></label>
      </div>
      {suggestions.data?.method === "speech" && <label>Caption transcript<textarea rows={3} maxLength={5000} value={transcript} onChange={(event) => setTranscript(event.target.value)} /></label>}
      <label>Clip title<input name="title" minLength={3} maxLength={200} required /></label>
      <div><button className="primary" disabled={!asset || duration < 1 || start + duration > (asset.duration ?? 0) + 0.0001 || create.isPending}>Create portrait clip</button></div>
    </form>
  </section>;
}
