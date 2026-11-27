'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { ErrorMessage } from './error-message';
import { request } from './studio-api';

type CalendarEntry = { id: string; projectId: string; title: string; publishAt: string; status: string; kind?: 'youtube' | 'deadline' | 'planning' };

function addDays(date: Date, count: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);
}

function dateKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export default function Calendar({ workspace, editable, projects }: {
  workspace: string; editable: boolean; projects: { id: string; title: string }[];
}) {
  const [channel, setChannel] = useState('');
  const channels = useQuery({ queryKey: [workspace, 'youtube'], queryFn: () => request<{ channels: { id: string; title: string }[] }>('youtube/channels', workspace) });
  const [focus, setFocus] = useState(() => new Date());
  const [view, setView] = useState<'week' | 'month'>('month');
  const [selected, select] = useState<CalendarEntry>();
  const [draftProjectId, setDraftProjectId] = useState('');
  const client = useQueryClient();
  const first = view === 'month' ? new Date(focus.getFullYear(), focus.getMonth(), 1) : focus;
  const start = addDays(first, -first.getDay());
  const end = addDays(start, view === 'month' ? 42 : 7);
  const dates = Array.from({ length: view === 'month' ? 42 : 7 }, (_, index) => addDays(start, index));
  const params = new URLSearchParams({ from: start.toISOString(), to: new Date(+end - 1).toISOString(), ...(channel && { channel }) });
  const calendar = useQuery({ queryKey: [workspace, 'calendar', params.toString()], queryFn: () => request<{ entries: CalendarEntry[]; truncated: boolean }>('workspace/calendar?' + params, workspace) });
  const change = useMutation({
    mutationFn: ({ id, method, data }: { id?: string; method: string; data?: object }) => request('workspace/calendar' + (id ? '/' + id : ''), workspace, method, data),
    onSuccess: () => {
      select(undefined);
      return client.invalidateQueries({ queryKey: [workspace, 'calendar'] });
    },
  });

  function moveCalendar(offset: number) {
    setFocus(view === 'month' ? new Date(focus.getFullYear(), focus.getMonth() + offset, 1) : addDays(focus, offset * 7));
  }

  function schedule(projectId: string, day: string, kind: string) {
    const publishAt = new Date(day + 'T12:00:00').toISOString();
    change.mutate(selected ? { id: selected.id, method: 'PATCH', data: { publishAt } } : { method: 'POST', data: { projectId, publishAt, kind } });
  }

  return <>
    <div className="heading"><h1>Content calendar</h1><p>Plan draft dates for your video projects. Dates are displayed in your local time zone.</p></div>
    {editable && <form className="panel tool-form" key={selected?.id ?? 'new'} onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      schedule(String(data.get('project') ?? ''), String(data.get('day')), String(data.get('kind') ?? 'planning'));
    }}>
      {selected ? <strong>{selected.title}</strong> : <label>Project<select name="project" required value={draftProjectId} onChange={(event) => setDraftProjectId(event.target.value)}><option value="" disabled>Choose a project</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}</select></label>}
      {!selected && <label>Entry type<select name="kind"><option value="planning">Planning date</option><option value="deadline">Publishing deadline</option></select></label>}
      <label>Planned date<input type="date" name="day" required defaultValue={selected ? dateKey(new Date(selected.publishAt)) : dateKey(focus)} /></label>
      <button className="primary" disabled={change.isPending || (!selected && projects.length === 0)}><Plus size={16} /> {selected ? 'Move draft' : 'Add draft'}</button>
      {selected && <>
        <button type="button" onClick={() => select(undefined)}>Cancel edit</button>
        <button type="button" disabled={change.isPending} onClick={() => { if (window.confirm('Remove this planned date?')) change.mutate({ id: selected.id, method: 'DELETE' }); }}>Remove date</button>
      </>}
    </form>}
    <ErrorMessage error={calendar.error ?? change.error} />
    {calendar.data?.truncated && <p>This range contains more than 300 drafts. Use week view to narrow the results.</p>}
    <section className="panel">
      <div className="calendar-toolbar">
        <label>Channel<select value={channel} onChange={(event) => setChannel(event.target.value)}>
          <option value="">All dates</option><option value="planning">Internal planning</option>
          {channels.data?.channels.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label>
        <div className="button-row"><button aria-label="Previous period" onClick={() => moveCalendar(-1)}><ChevronLeft size={18} /></button><button aria-label="Next period" onClick={() => moveCalendar(1)}><ChevronRight size={18} /></button><button onClick={() => setFocus(new Date())}>Today</button></div>
        <h2>{view === 'month' ? focus.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : start.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) + ' – ' + addDays(end, -1).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</h2>
        <div className="button-row"><button aria-pressed={view === 'month'} onClick={() => setView('month')}>Month</button><button aria-pressed={view === 'week'} onClick={() => setView('week')}>Week</button></div>
      </div>
      {calendar.isPending && <p role="status">Loading dates…</p>}
      <div className="calendar-scroll"><div className="calendar-grid">
        {dates.slice(0, 7).map((date) => <strong key={dateKey(date)}>{date.toLocaleDateString(undefined, { weekday: 'short' })}</strong>)}
        {dates.map((date) => {
          const day = dateKey(date);
          const entries = (calendar.data?.entries ?? []).filter((entry) => dateKey(new Date(entry.publishAt)) === day);
          return <div key={day} className="calendar-day" aria-label={date.toLocaleDateString()} onDragOver={(event) => { if (editable && !change.isPending && event.dataTransfer.types.includes('application/x-navitara-calendar')) event.preventDefault(); }} onDrop={(event) => {
            event.preventDefault();
            if (!editable || change.isPending) return;
            const id = event.dataTransfer.getData('application/x-navitara-calendar');
            const entry = calendar.data?.entries.find((item) => item.id === id && item.status === 'draft');
            if (entry && dateKey(new Date(entry.publishAt)) !== day) change.mutate({ id, method: 'PATCH', data: { publishAt: new Date(day + 'T12:00:00').toISOString() } });
          }}>
            <time dateTime={day} className={day === dateKey(new Date()) ? 'calendar-today' : undefined}>{date.getDate()}</time>
            {entries.map((entry) => editable && entry.status === 'draft' ?
              <button key={entry.id} draggable={!change.isPending} onDragStart={(event) => event.dataTransfer.setData('application/x-navitara-calendar', entry.id)} onClick={() => select(entry)} title={entry.title + ' · ' + (entry.kind === 'deadline' ? 'Publishing deadline' : 'Draft')}>{entry.title}{entry.kind === 'deadline' ? ' · Deadline' : ''}</button> :
              <Link key={entry.id} href={'/projects/' + entry.projectId}>{entry.title} · {entry.status}</Link>
            )}
          </div>;
        })}
      </div></div>
    </section>
  </>;
}
