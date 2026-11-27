'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { ErrorMessage } from './error-message';
import { media, request } from './studio-api';

type Upload = {
  id: string; projectId: string; status: string; privacy: string; publishAt: string | null;
  metadata: { title: string; description: string; channelTitle: string; videoId: string; madeForKids: boolean; monetized: boolean; youtubeVideoId?: string; actualPrivacy?: string; actualPublishAt?: string; thumbnailAssetId?: string; draftRevision?: number };
};
type Channel = { id: string; title: string; stats: { uploadAuthorized?: boolean } };

export default function YoutubePublishing({ workspace, project, videos, editable, admin }: {
  workspace: string; project: { id: string; title: string }; videos: { id: string; preview: boolean; state: string }[];
  editable: boolean; admin: boolean;
}) {
  const client = useQueryClient();
  const [review, setReview] = useState('');
  const [privacy, setPrivacy] = useState('private');
  const [editing, setEditing] = useState<Upload>();
  const final = videos.filter((video) => !video.preview && video.state === 'completed');
  const channels = useQuery({
    queryKey: [workspace, 'youtube'], enabled: !!final.length,
    queryFn: () => request<{ channels: Channel[] }>('youtube/channels', workspace),
  });
  const uploads = useQuery({
    queryKey: [workspace, 'youtube-uploads', project.id],
    queryFn: () => request<Upload[]>('youtube/uploads?projectId=' + project.id, workspace),
    refetchInterval: (query) => query.state.data?.some((item) => item.status === 'uploading') ? 5000 : false,
  });
  const invalidate = () => client.invalidateQueries({ queryKey: [workspace, 'youtube-uploads', project.id] });
  const save = useMutation({
    mutationFn: (data: FormData) => {
      const date = String(data.get('publishAt') ?? '');
      return request<Upload>('youtube/uploads' + (editing ? '/' + editing.id : ''), workspace, editing ? 'PATCH' : 'POST', {
        ...(!editing && { projectId: project.id, videoId: data.get('videoId'), channelId: data.get('channelId') }),
        title: data.get('title'), description: data.get('description'), privacy,
        madeForKids: data.get('audience') === 'children', monetized: data.has('monetized'),
        ...(date && { publishAt: new Date(date).toISOString() }),
      });
    },
    onSuccess: async (row) => { await invalidate(); setEditing(undefined); setReview(row.id); },
  });
  const approve = useMutation({
    mutationFn: (item: Upload) => request('youtube/uploads/' + item.id + '/approve', workspace, 'POST', { revision: item.metadata.draftRevision ?? 0 }),
    onSettled: invalidate,
  });

  return <section className="panel">
    <h2>YouTube publishing</h2>
    <p>Save a draft, review the exact export and settings, then have a workspace admin approve the upload.</p>
    <ErrorMessage error={channels.error ?? uploads.error ?? save.error ?? approve.error} />
    {!final.length && <p>Render a final export to prepare a YouTube upload.</p>}
    {!!final.length && channels.isSuccess && !channels.data.channels.length && <p><Link href="/youtube">Connect a YouTube channel</Link> to prepare an upload.</p>}
    {!!final.length && !!channels.data?.channels.length && editable && <form className="form-fields seo-fields" key={editing?.id ?? 'new'} onSubmit={(event) => {
      event.preventDefault(); save.mutate(new FormData(event.currentTarget));
    }}>
      {editing ? <h3>Edit draft for {editing.metadata.channelTitle}</h3> : <div className="form-fields config-grid">
        <label>Final export<select name="videoId">{final.map((video, i) => <option key={video.id} value={video.id}>Final export {final.length - i}</option>)}</select></label>
        <label>Destination channel<select name="channelId">{channels.data.channels.map((channel) => <option key={channel.id} value={channel.id}>{channel.title}{channel.stats.uploadAuthorized ? '' : ' · upload access needed'}</option>)}</select></label>
      </div>}
      <label>YouTube title<input name="title" maxLength={100} required defaultValue={editing?.metadata.title ?? project.title.slice(0, 100)} /></label>
      <label>Description<textarea name="description" rows={3} maxLength={5000} defaultValue={editing?.metadata.description ?? ''} /></label>
      <div className="form-fields config-grid">
        <label>Visibility<select value={privacy} onChange={(event) => setPrivacy(event.target.value)}><option value="private">Private</option><option value="unlisted">Unlisted</option><option value="public">Public</option></select></label>
        <label>Audience<select name="audience" required defaultValue={editing ? (editing.metadata.madeForKids ? 'children' : 'general') : ''}><option value="" disabled>Choose the audience</option><option value="general">Not made for kids</option><option value="children">Made for kids</option></select></label>
        {privacy === 'private' && <label>Schedule public release (local time)<input type="datetime-local" name="publishAt" defaultValue={dateTimeValue(editing?.publishAt)} /></label>}
      </div>
      <label className="workflow-check"><input type="checkbox" name="monetized" defaultChecked={editing?.metadata.monetized} /> Intended for monetization</label>
      <div className="button-row">
        <button className="primary" disabled={save.isPending}>{editing ? 'Save draft changes' : 'Save upload draft'}</button>
        {editing && <button type="button" disabled={save.isPending} onClick={() => { setEditing(undefined); setPrivacy('private'); save.reset(); }}>Cancel edit</button>}
      </div>
    </form>}
    {uploads.data?.filter((item) => item.projectId === project.id).map((item) => <article className="notice" key={item.id}>
      <div className="section-title"><strong>{item.metadata.title}</strong><span className="tag">{item.status.replaceAll('_', ' ')}</span></div>
      <p>{item.metadata.channelTitle} · Requested visibility {item.privacy}{item.publishAt ? ' · Requested release ' + new Date(item.publishAt).toLocaleString() : ''}</p>
      {item.metadata.actualPrivacy && <p>Visibility reported by YouTube · {item.metadata.actualPrivacy}{item.metadata.actualPublishAt ? ' · ' + new Date(item.metadata.actualPublishAt).toLocaleString() : ''}</p>}
      {item.status === 'upload_needs_review' && <p>Check YouTube Studio for the uploaded video before creating a new export or draft.</p>}
      {item.status === 'uploaded' && admin && <UploadThumbnail key={item.id} workspace={workspace} item={item} onApplied={invalidate} />}
      {item.metadata.youtubeVideoId && <a href={'https://www.youtube.com/watch?v=' + item.metadata.youtubeVideoId} target="_blank" rel="noreferrer">Open on YouTube</a>}
      {item.status === 'draft' && editable && <button type="button" disabled={save.isPending || approve.isPending} onClick={() => {
        setEditing(item); setPrivacy(item.privacy); setReview(''); save.reset();
      }}>Edit upload draft</button>}
      {item.status === 'draft' && admin && <div className="button-row">
        {review === item.id ? <>
          <div className="form-fields" style={{ width: '100%' }}>
            <video controls preload="metadata" src={media('files/video/' + item.metadata.videoId, workspace)} />
            <p>{item.metadata.madeForKids ? 'Made for kids' : 'Not made for kids'} · {item.metadata.monetized ? 'Intended for monetization' : 'Non-monetized use'}</p>
            {item.metadata.description && <p style={{ whiteSpace: 'pre-wrap' }}>{item.metadata.description}</p>}
          </div>
          <button className="primary" disabled={approve.isPending || !!editing} onClick={() => approve.mutate(item)}>{approve.isPending ? 'Uploading…' : 'Approve and upload to YouTube'}</button>
          <button disabled={approve.isPending} onClick={() => setReview('')}>Close review</button>
        </> : <button onClick={() => setReview(item.id)}>Review upload</button>}
      </div>}
    </article>)}
  </section>;
}

function dateTimeValue(iso?: string | null) {
  if (!iso) return '';
  const date = new Date(iso);
  return new Date(+date - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function UploadThumbnail({ workspace, item, onApplied }: { workspace: string; item: Upload; onApplied: () => Promise<void> }) {
  const [active, setActive] = useState(false);
  const [asset, select] = useState(item.metadata.thumbnailAssetId ?? '');
  const images = useQuery({
    queryKey: [workspace, 'media', 'youtube-images'], enabled: active,
    queryFn: () => request<{ items: { id: string; provider: string; author?: string; sizeBytes: number }[] }>('media/library?kind=image', workspace),
  });
  const upload = useMutation({
    mutationFn: () => request<{ ok: boolean }>('youtube/uploads/' + item.id + '/thumbnail', workspace, 'POST', { assetId: asset }),
    onSuccess: onApplied,
  });
  return <details className="seo-fields" onToggle={(event) => setActive(event.currentTarget.open)}>
    <summary>{item.metadata.thumbnailAssetId ? 'Replace YouTube thumbnail' : 'Set YouTube thumbnail'}</summary>
    <p>Choose a PNG or JPEG up to 2 MB from the media library.</p>
    <ErrorMessage error={images.error ?? upload.error} />
    {active && <div className="form-fields">
      <label>Thumbnail asset<select value={asset} onChange={(event) => select(event.target.value)}>
        <option value="">Choose an image</option>
        {images.data?.items.filter((image) => image.sizeBytes <= 2 * 1024 * 1024).map((image, i) => <option value={image.id} key={image.id}>{image.author || image.provider + ' image ' + (i + 1)}</option>)}
      </select></label>
      {asset && <div className="asset-preview"><img src={media('files/asset/' + asset, workspace)} alt="Selected YouTube thumbnail" /></div>}
      <div><button className="primary" disabled={!asset || upload.isPending} onClick={() => upload.mutate()}>{upload.isPending ? 'Applying…' : 'Apply thumbnail on YouTube'}</button></div>
      {upload.isSuccess && <p role="status">YouTube confirmed the thumbnail.</p>}
    </div>}
  </details>;
}
