'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ErrorMessage } from './error-message';
import RenderChart from './render-chart';
import { request } from './studio-api';

type Channel = { id: string; title: string; stats: { viewCount?: string; revenueAuthorized?: boolean } };
type Report = { columnHeaders: { name: string }[]; rows: (string | number)[][]; startDate: string; endDate: string; currency?: string };
type Chart = { videos: { id: string; title: string; channelTitle: string }[] };
type Ideas = { ideas: { title: string; angle: string; sourceId: string }[] };
const freshness = 5 * 60_000;
const videoLink = (id: string) => 'https://www.youtube.com/watch?v=' + id;

export default function DashboardYoutube({ workspace, admin, editable }: { workspace: string; admin: boolean; editable: boolean }) {
  const [selected, setSelected] = useState('');
  const [region, setRegion] = useState('US');
  const [showTrends, setShowTrends] = useState(false);
  const channels = useQuery({
    queryKey: [workspace, 'youtube'],
    queryFn: () => request<{ channels: Channel[] }>('youtube/channels', workspace),
    staleTime: freshness,
  });
  const channel = channels.data?.channels.find(({ id }) => id === selected) ?? channels.data?.channels[0];
  const id = channel?.id ?? '';
  const base = 'youtube/channels/' + id;
  const query = '?region=' + region;
  const performance = useQuery({
    queryKey: [workspace, 'youtube-report', id, 'analytics'], enabled: !!id, staleTime: freshness,
    queryFn: () => request<Report>(base + '/analytics', workspace),
  });
  const revenue = useQuery({
    queryKey: [workspace, 'youtube-report', id, 'revenue'],
    enabled: !!id && admin && channel?.stats.revenueAuthorized === true, staleTime: freshness,
    queryFn: () => request<Report>(base + '/revenue', workspace),
  });
  const trends = useQuery({
    queryKey: [workspace, 'youtube-trends', id, region], enabled: !!id && showTrends, staleTime: freshness,
    queryFn: () => request<Chart>(base + '/trends' + query, workspace),
  });
  const ideas = useMutation({ mutationFn: () => request<Ideas>(base + '/recommendations' + query, workspace, 'POST') });
  const views = performance.data?.columnHeaders.findIndex(({ name }) => name === 'views') ?? -1;
  const day = performance.data?.columnHeaders.findIndex(({ name }) => name === 'day') ?? -1;
  const earnings = revenue.data?.columnHeaders.findIndex(({ name }) => name === 'estimatedRevenue') ?? -1;
  const days = (performance.data?.rows ?? []).flatMap((row) =>
    typeof row[day] === 'string' && typeof row[views] === 'number' ? [{ day: row[day], count: row[views] }] : []);
  const amounts = (revenue.data?.rows ?? []).flatMap((row) => typeof row[earnings] === 'number' ? [row[earnings]] : []);
  return <section className="panel form-fields">
    <div className="section-title"><h2>YouTube performance</h2><Link href="/analytics">Open analytics</Link></div>
    <ErrorMessage error={channels.error ?? performance.error ?? revenue.error} />
    {channels.isPending && <p role="status">Loading YouTube channels…</p>}
    {channels.isSuccess && !channel && <p><Link href="/youtube">Connect a channel</Link> to see analytics and regional trends.</p>}
    {channel && <>
      <label>Channel<select value={id} disabled={ideas.isPending} onChange={(event) => { setSelected(event.target.value); ideas.reset(); }}>
        {channels.data?.channels.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
      </select></label>
      {channel.stats.viewCount && /^\d+$/.test(channel.stats.viewCount) && <p><strong>{BigInt(channel.stats.viewCount).toLocaleString()}</strong> lifetime views at connection</p>}
      {performance.isPending && <p role="status">Loading the 28-day report…</p>}
      {performance.isSuccess && (days.length ? <>
        <p><strong>{days.reduce((total, row) => total + row.count, 0).toLocaleString()}</strong> views · {performance.data.startDate} to {performance.data.endDate}</p>
        <RenderChart days={days.slice(-7)} label="YouTube views" />
      </> : <p>No views were reported for this period.</p>)}
      {revenue.isSuccess && (amounts.length && revenue.data.currency === 'USD'
        ? <p><strong>{new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(amounts.reduce((total, value) => total + value, 0))}</strong> estimated revenue · {revenue.data.startDate} to {revenue.data.endDate}</p>
        : <p>No estimated revenue data was returned for this period.</p>)}
      <h3>Trending content</h3>
      <div className="tool-form">
        <label>Region<select value={region} disabled={ideas.isPending} onChange={(event) => { setRegion(event.target.value); ideas.reset(); }}>
          <option value="US">United States</option><option value="IN">India</option><option value="GB">United Kingdom</option>
          <option value="CA">Canada</option><option value="AU">Australia</option>
        </select></label>
        {!showTrends && <button onClick={() => setShowTrends(true)}>Load YouTube trends</button>}
        {editable && !!trends.data?.videos.length && <button className="primary" disabled={ideas.isPending} onClick={() => ideas.mutate()}>{ideas.isPending ? 'Generating ideas…' : 'Suggest video ideas'}</button>}
      </div>
      {showTrends && trends.isPending && <p role="status">Loading the regional YouTube chart…</p>}
      <ErrorMessage error={trends.error ?? ideas.error} />
      {trends.isSuccess && !trends.data.videos.length && <p>YouTube returned no chart entries for this region.</p>}
      {!!trends.data?.videos.length && <ol>{trends.data.videos.map((video) => <li key={video.id}>
        <a href={videoLink(video.id)} target="_blank" rel="noreferrer">{video.title}</a> <small>· {video.channelTitle}</small>
      </li>)}</ol>}
      {ideas.data && <><h3>AI-suggested ideas</h3>
        {ideas.data.ideas.map((idea, index) => <article key={index} className="notice">
          <strong>{idea.title}</strong><p>{idea.angle}</p>
          <a href={videoLink(idea.sourceId)} target="_blank" rel="noreferrer">View source video</a>
        </article>)}
      </>}
    </>}
  </section>;
}
