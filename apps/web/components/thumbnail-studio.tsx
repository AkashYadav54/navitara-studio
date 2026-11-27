'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ImageIcon, Save, Sparkles } from 'lucide-react';
import { THUMBNAIL_FONTS, THUMBNAIL_THEMES, type ThumbnailDesignData, type ThumbnailLayer, type ThumbnailTheme } from '@navitara/shared';
import { ErrorMessage } from './error-message';
import { media, request } from './studio-api';

type SavedDesign = { id: string; name: string; design: ThumbnailDesignData };
type Asset = { id: string; title?: string; author?: string; provider: string };
const templates: Record<ThumbnailTheme, [string, string]> = {
  Night: ['#120e28', '#6336b0'], 'Deep sea': ['#061920', '#0c7287'], Ember: ['#21131e', '#a0442d'],
};
const defaultLayer: ThumbnailLayer = { text: '', font: 'Arial', size: 90, color: '#ffffff', x: 90, y: 520 };
const defaultPlacement = { horizontal: 50, vertical: 50, zoom: 100 };
const defaultDesign: ThumbnailDesignData = { theme: 'Night', backgroundAssetId: null, layers: [defaultLayer] };
const placementControls = [
  { field: 'horizontal', label: 'Background horizontal position', min: 0, max: 100 },
  { field: 'vertical', label: 'Background vertical position', min: 0, max: 100 },
  { field: 'zoom', label: 'Background zoom', min: 100, max: 300 },
] as const;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)));

export default function ThumbnailStudio({ workspace, editable, projects }: {
  workspace: string; editable: boolean; projects: { id: string; title: string }[];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; layer: number } | null>(null);
  const [projectId, setProject] = useState('');
  const [designId, setDesignId] = useState('');
  const [name, setName] = useState('');
  const [design, setDesign] = useState<ThumbnailDesignData>(defaultDesign);
  const [selection, selectLayer] = useState(0);
  const [picture, setPicture] = useState<{ id: string; image: HTMLImageElement } | null>(null);
  const [error, setError] = useState<unknown>();
  const client = useQueryClient();
  const layer = design.layers[selection];
  const placement = design.backgroundPlacement ?? defaultPlacement;
  const endpoint = 'projects/' + projectId + '/thumbnail-designs';
  const cacheKey = [workspace, 'thumbnail-designs', projectId];
  const designs = useQuery({ queryKey: cacheKey, enabled: !!projectId, queryFn: () => request<SavedDesign[]>(endpoint, workspace) });
  const images = useQuery({
    queryKey: [workspace, 'media', 'thumbnail-images'],
    queryFn: () => request<{ items: Asset[] }>('media/library?kind=image', workspace),
  });

  const upload = useMutation({
    mutationFn: (file: File) => {
      if (file.size > 20 * 1024 * 1024) throw new Error('Choose an image up to 20 MB.');
      const data = new FormData();
      data.set('file', file);
      return request<Asset>('media/upload', workspace, 'POST', data);
    },
    onSuccess: ({ id }) => {
      setDesign((previous) => ({ ...previous, backgroundAssetId: id, backgroundPlacement: defaultPlacement }));
      return client.invalidateQueries({ queryKey: [workspace, 'media'] });
    },
  });
  const save = useMutation({
    mutationFn: () => request<SavedDesign>(endpoint + (designId ? '/' + designId : ''), workspace, designId ? 'PUT' : 'POST', { name, design }),
    onSuccess: (item) => {
      client.setQueryData<SavedDesign[]>(cacheKey, (previous) => [item, ...(previous ?? []).filter((entry) => entry.id !== item.id)]);
      setDesignId(item.id);
      setName(item.name);
    },
  });
  const suggestions = useMutation({
    mutationFn: () => request<{ thumbnailText: string[] }>('projects/' + projectId + '/seo', workspace, 'POST'),
  });

  useEffect(() => {
    if (!design.backgroundAssetId) return;
    const id = design.backgroundAssetId;
    const image = new Image();
    let disposed = false;
    setError(null);
    image.onload = () => { if (!disposed) setPicture({ id, image }); };
    image.onerror = () => { if (!disposed) setError(new Error('The background could not be loaded. Choose a different image.')); };
    image.src = media('files/asset/' + id, workspace);
    return () => { disposed = true; };
  }, [design.backgroundAssetId, workspace]);

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    const gradient = context.createLinearGradient(0, 720, 1280, 0);
    templates[design.theme].forEach((color, index) => gradient.addColorStop(index, color));
    context.fillStyle = gradient;
    context.fillRect(0, 0, 1280, 720);
    if (picture && picture.id === design.backgroundAssetId) {
      const image = picture.image;
      const { horizontal, vertical, zoom } = design.backgroundPlacement ?? defaultPlacement;
      const scale = Math.max(1280 / image.naturalWidth, 720 / image.naturalHeight) * zoom / 100;
      const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
      context.drawImage(image, (1280 - width) * horizontal / 100, (720 - height) * vertical / 100, width, height);
      context.fillStyle = '#05051145';
      context.fillRect(0, 0, 1280, 720);
    }
    context.lineJoin = 'round';
    context.strokeStyle = '#090816b0';
    for (const item of design.layers) {
      context.font = '900 ' + item.size + 'px ' + item.font;
      context.fillStyle = item.color;
      context.lineWidth = Math.max(2, item.size * 0.1);
      item.text.split('\n').slice(0, 3).forEach((line, index) => {
        const y = item.y + index * item.size * 1.12;
        context.strokeText(line, item.x, y, 1264 - item.x);
        context.fillText(line, item.x, y, 1264 - item.x);
      });
    }
  }, [design, picture]);

  function patchLayer(index: number, patch: Partial<ThumbnailLayer>) {
    setDesign((previous) => ({ ...previous, layers: previous.layers.map((item, i) => i === index ? { ...item, ...patch } : item) }));
  }

  function load(id: string) {
    const item = designs.data?.find((entry) => entry.id === id);
    save.reset();
    setError(null);
    setDesignId(id);
    setName(item?.name ?? '');
    setDesign(item?.design ?? defaultDesign);
    selectLayer(0);
  }

  function exportImage(format: 'png' | 'jpeg') {
    canvas.current?.toBlob((blob) => {
      if (!blob) { setError('Could not export the thumbnail.'); return; }
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = 'navitara-thumbnail.' + (format === 'jpeg' ? 'jpg' : 'png');
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    }, 'image/' + format, 0.92);
  }

  const awaitingImage = !!design.backgroundAssetId && picture?.id !== design.backgroundAssetId;
  return <>
    <div className="heading"><h1>Thumbnail studio</h1><p>Compose, save and export 1280 × 720 designs.</p></div>
    <div className="project-layout">
      <section className="panel thumbnail-workspace">
        <canvas ref={canvas} width={1280} height={720} aria-label="Thumbnail preview" onPointerDown={(event) => {
          if (!layer?.text || event.button !== 0) return;
          const rect = event.currentTarget.getBoundingClientRect();
          drag.current = {
            x: (event.clientX - rect.left) * 1280 / rect.width - layer.x,
            y: (event.clientY - rect.top) * 720 / rect.height - layer.y,
            layer: selection,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }} onPointerMove={(event) => {
          const start = drag.current;
          if (!start) return;
          const rect = event.currentTarget.getBoundingClientRect();
          patchLayer(start.layer, {
            x: clamp((event.clientX - rect.left) * 1280 / rect.width - start.x, 0, 1240),
            y: clamp((event.clientY - rect.top) * 720 / rect.height - start.y, 24, 704),
          });
        }} onLostPointerCapture={() => { drag.current = null; }} />
        <div className="button-row">
          <button className="primary" disabled={awaitingImage} onClick={() => exportImage('png')}><Download size={16} /> PNG</button>
          <button disabled={awaitingImage} onClick={() => exportImage('jpeg')}><Download size={16} /> JPEG</button>
        </div>
        <ErrorMessage error={error} />
      </section>
      <section className="panel form-fields">
        <h2>Design</h2>
        <label>Project<select value={projectId} disabled={save.isPending || suggestions.isPending || upload.isPending} onChange={(event) => { setProject(event.target.value); setDesignId(''); setName(''); save.reset(); suggestions.reset(); }}>
          <option value="">Choose a project to save designs</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
        </select></label>
        {projectId && <>
          <label>Saved design<select value={designId} disabled={save.isPending || upload.isPending} onChange={(event) => load(event.target.value)}>
            <option value="">New design</option>
            {designs.data?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          {editable && <>
            <label>Design name<input value={name} maxLength={80} disabled={save.isPending} onChange={(event) => setName(event.target.value)} /></label>
            <div className="button-row">
              <button className="primary" disabled={!name.trim() || save.isPending || upload.isPending} onClick={() => save.mutate()}><Save size={16} /> Save design</button>
              {designId && <button type="button" disabled={save.isPending || upload.isPending} onClick={() => {
                setDesignId('');
                setName(name.trim().slice(0, 72) + ' copy');
                save.reset();
              }}>Duplicate design</button>}
              <button disabled={suggestions.isPending} onClick={() => suggestions.mutate()}><Sparkles size={16} /> Suggest thumbnail text</button>
            </div>
            {suggestions.data?.thumbnailText.map((text, index) => <button key={index} onClick={() => patchLayer(selection, { text: text.slice(0, 160) })}>{text}</button>)}
            {save.isSuccess && <p role="status">Design saved.</p>}
          </>}
        </>}
        <ErrorMessage error={designs.error ?? save.error ?? suggestions.error} />
        <label>Background template<select value={design.theme} onChange={(event) => setDesign({ ...design, theme: event.target.value as ThumbnailTheme })}>
          {THUMBNAIL_THEMES.map((theme) => <option key={theme}>{theme}</option>)}
        </select></label>
        <label>Background image<select value={design.backgroundAssetId ?? ''} onChange={(event) => {
          setError(null);
          setDesign({ ...design, backgroundAssetId: event.target.value || null });
        }}>
          <option value="">Use template background</option>
          {design.backgroundAssetId && !images.data?.items.some((item) => item.id === design.backgroundAssetId) && <option value={design.backgroundAssetId}>Current image</option>}
          {images.data?.items.map((item, i) => <option value={item.id} key={item.id}>{item.title || item.author || item.provider + ' image ' + (i + 1)}</option>)}
        </select></label>
        {!!design.backgroundAssetId && placementControls.map(({ field, label, min, max }) => <label key={field}>{label}
          <input type="range" min={min} max={max} value={placement[field]} onChange={(event) => setDesign((previous) => ({
            ...previous,
            backgroundPlacement: { ...(previous.backgroundPlacement ?? defaultPlacement), [field]: Number(event.target.value) },
          }))} />
        </label>)}
        {editable && <label>Upload background<input type="file" accept="image/png,image/jpeg" disabled={upload.isPending} onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) upload.mutate(file);
        }} /></label>}
        <ErrorMessage error={images.error ?? upload.error} />
        <div className="section-title"><h2>Text layers</h2><button disabled={design.layers.length >= 8} onClick={() => {
          setDesign({ ...design, layers: [...design.layers, { ...defaultLayer, y: clamp(210 + design.layers.length * 70, 24, 704) }] });
          selectLayer(design.layers.length);
        }}>Add text layer</button></div>
        <label>Layer<select value={selection} onChange={(event) => selectLayer(Number(event.target.value))}>
          {design.layers.map((item, index) => <option value={index} key={index}>{index + 1} · {item.text.trim().slice(0, 34) || 'Untitled'}</option>)}
        </select></label>
        <label>Title<textarea rows={3} maxLength={160} value={layer.text} onChange={(event) => patchLayer(selection, { text: event.target.value })} /></label>
        <div className="form-fields config-grid">
          <label>Font<select value={layer.font} onChange={(event) => patchLayer(selection, { font: event.target.value as ThumbnailLayer['font'] })}>{THUMBNAIL_FONTS.map((font) => <option key={font}>{font}</option>)}</select></label>
          <label>Color<input type="color" value={layer.color} onChange={(event) => patchLayer(selection, { color: event.target.value })} /></label>
        </div>
        <label>Font size ({layer.size})<input type="range" min={20} max={150} value={layer.size} onChange={(event) => patchLayer(selection, { size: Number(event.target.value) })} /></label>
        <label>Horizontal position<input type="range" min={0} max={1240} value={layer.x} onChange={(event) => patchLayer(selection, { x: Number(event.target.value) })} /></label>
        <label>Vertical position<input type="range" min={24} max={704} value={layer.y} onChange={(event) => patchLayer(selection, { y: Number(event.target.value) })} /></label>
        <div><button disabled={design.layers.length === 1} onClick={() => {
          const layers = design.layers.filter((_, index) => index !== selection);
          setDesign({ ...design, layers });
          selectLayer(Math.min(selection, layers.length - 1));
        }}><ImageIcon size={16} /> Remove selected layer</button></div>
      </section>
    </div>
  </>;
}
