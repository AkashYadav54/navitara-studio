'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorMessage } from './error-message';
import { request } from './studio-api';

type Channel = { id: string; channelId: string; title: string; stats: { viewCount?: string; subscriberCount?: string; videoCount?: string; hiddenSubscriberCount?: boolean; uploadAuthorized?: boolean; revenueAuthorized?: boolean } };
type ChannelList = { configured: boolean; channels: Channel[] };
type AnalyticsReport = { columnHeaders: { name: string }[]; rows: (number | string)[][]; startDate: string; endDate: string; currency?: string };

const statsLabel: Record<string, string> = {
  video: 'Video', estimatedRevenue: 'Estimated revenue', day: 'Date', views: 'Views', estimatedMinutesWatched: 'Watch minutes',
  averageViewDuration: 'Average seconds watched', subscribersGained: 'Subscribers gained', subscribersLost: 'Subscribers lost',
};
const count = (value?: string) => value !== undefined && /^\d+$/.test(value) ? BigInt(value).toLocaleString() : 'Unavailable';

export function YoutubeChannels({ workspace, admin, analyticsOnly = false }: { workspace: string; admin: boolean; analyticsOnly?: boolean }) {
  const client = useQueryClient();
  const [channelId, setChannel] = useState('');
  const [mode, setMode] = useState<'analytics' | 'videos' | 'revenue'>('analytics');
  const [alsoUpload, setAlsoUpload] = useState(false);
  const channels = useQuery({ queryKey: [workspace, 'youtube'], queryFn: () => request<ChannelList>('youtube/channels', workspace) });
  const report = useQuery({
    queryKey: [workspace, 'youtube-report', channelId, mode], enabled: !!channelId, staleTime: 5 * 60_000,
    queryFn: () => request<AnalyticsReport>('youtube/channels/' + channelId + '/' + mode, workspace),
  });
  const connect = useMutation({
    mutationFn: (access: 'read' | 'upload' | 'revenue') => request<{ href: string }>('youtube/oauth/' + (access === 'read' ? 'start' : access + '-access'), workspace, 'POST', access === 'revenue' ? { upload: alsoUpload } : undefined),
    onSuccess: ({ href }) => { sessionStorage.setItem('navitara-workspace', workspace); window.location.assign(href); },
  });
  const disconnect = useMutation({
    mutationFn: (id: string) => request('youtube/channels/' + id, workspace, 'DELETE'),
    onSuccess: (_, id) => {
      if (channelId === id) setChannel('');
      client.removeQueries({ queryKey: [workspace, 'youtube-report', id] });
      return client.invalidateQueries({ queryKey: [workspace, 'youtube'] });
    },
  });

  return <>
    <div className="heading"><h1>{analyticsOnly ? 'YouTube analytics' : 'YouTube channels'}</h1><p>Connect a channel to see its authorized statistics and analytics.</p></div>
    <section className="panel">
      <div className="section-title"><h2>Connected channels</h2>{channels.data?.configured && admin && !analyticsOnly && <button className="primary" disabled={connect.isPending} onClick={() => connect.mutate('read')}>Connect YouTube</button>}</div>
      {channels.data?.configured && admin && !analyticsOnly && <button disabled={connect.isPending} onClick={() => connect.mutate('upload')}>Connect with upload access</button>}
      {channels.data?.configured && admin && !analyticsOnly && <details className="seo-fields"><summary>Connect revenue analytics</summary>
        <p>Requests estimated revenue access on eligible channels. Workspace admins can view revenue reports.</p>
        <div className="button-row"><label className="workflow-check"><input type="checkbox" checked={alsoUpload} onChange={(event) => setAlsoUpload(event.target.checked)} /> Also request upload access</label>
          <button disabled={connect.isPending} onClick={() => connect.mutate('revenue')}>Authorize revenue analytics</button></div>
      </details>}
      <ErrorMessage error={channels.error ?? connect.error ?? disconnect.error} />
      {channels.isPending && <p role="status">Loading channels…</p>}
      {channels.data && !channels.data.configured && <p>Set Google OAuth credentials and a redirect URI on the API server to enable connections.</p>}
      {channels.data?.configured && !channels.data.channels.length && <p>There are no connected channels in this workspace.</p>}
      {channels.data?.channels.map((channel) => <article key={channel.id} className="notice">
        <h3>{channel.title}</h3><p>{channel.stats.uploadAuthorized ? "Upload access granted" : "Analytics access"}</p>
        <p>At connection · {count(channel.stats.viewCount)} views · {channel.stats.hiddenSubscriberCount ? 'Subscriber count hidden' : count(channel.stats.subscriberCount) + ' subscribers'} · {count(channel.stats.videoCount)} videos</p>
        <div className="button-row">
          <button aria-pressed={channelId === channel.id} onClick={() => { setChannel(channel.id); setMode('analytics'); }}>View 28-day report</button>
          {admin && !analyticsOnly && <button disabled={disconnect.isPending} onClick={() => { if (window.confirm('Remove this channel from the workspace?')) disconnect.mutate(channel.id); }}>Disconnect</button>}
        </div>
      </article>)}
    </section>
    {channelId && <section className="panel">
      <div className="section-title"><h2>Authorized channel analytics</h2><button disabled={report.isFetching} onClick={() => void report.refetch()}>Refresh</button></div>
      <div className="button-row">
        <button aria-pressed={mode === 'analytics'} onClick={() => setMode('analytics')}>Daily activity</button>
        <button aria-pressed={mode === 'videos'} onClick={() => setMode('videos')}>Top videos</button>
        {admin && channels.data?.channels.find((channel) => channel.id === channelId)?.stats.revenueAuthorized &&
          <button aria-pressed={mode === 'revenue'} onClick={() => setMode('revenue')}>Estimated revenue</button>}
      </div>
      <ErrorMessage error={report.error} />
      {report.isPending && <p role="status">Loading analytics…</p>}
      {report.data && <>
        <p>{report.data.startDate} to {report.data.endDate} · UTC{report.data.currency ? " · " + report.data.currency : ""}</p>
        {!report.data.rows.length ? <p>YouTube returned no results for this period.</p> : <div className="analytics-scroll"><table className="analytics-table">
          <thead><tr>{report.data.columnHeaders.map(({ name }) => <th scope="col" key={name}>{statsLabel[name] ?? name}</th>)}</tr></thead>
          <tbody>{report.data.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{mode === 'videos' && report.data.columnHeaders[column]?.name === 'video' && typeof cell === 'string' && /^[\w-]{11}$/.test(cell) ? <a href={'https://www.youtube.com/watch?v=' + cell} target='_blank' rel='noreferrer'>{cell}</a> : typeof cell === 'number' ? cell.toLocaleString() : cell}</td>)}</tr>)}</tbody>
        </table></div>}
      </>}
    </section>}
  </>;
}

export function YoutubeCallback({ workspace }: { workspace: string }) {
  const ran = useRef(false);
  const router = useRouter();
  const client = useQueryClient();
  const [error, setError] = useState<unknown>();

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const url = new URL(window.location.href);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    window.history.replaceState(null, '', url.pathname);
    if (!code || !state || url.searchParams.has('error')) {
      setError('Google did not authorize this connection. Start again from YouTube channels.');
      return;
    }
    request('youtube/oauth/finish', workspace, 'POST', { code, state }).then(() => {
      void client.invalidateQueries({ queryKey: [workspace, 'youtube'] });
      router.replace('/youtube');
    }).catch(setError);
  }, [workspace, client, router]);

  return <section className="panel">
    <h1>{error ? 'Channel connection failed' : 'Connecting your YouTube channel'}</h1>
    <ErrorMessage error={error} />
    {error ? <Link className="button" href="/youtube">Back to channels</Link> : <p role="status">Confirming the Google authorization…</p>}
  </section>;
}
