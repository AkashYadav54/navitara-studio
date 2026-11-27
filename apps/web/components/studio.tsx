'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { motion, useReducedMotion } from 'framer-motion';
import { create } from 'zustand';
import { Button } from '@navitara/ui';
import Calendar from './content-calendar';
import ThumbnailStudio from './thumbnail-studio';
import StudioSettings from './studio-settings';
import TrackEditor, { type Timeline } from './track-editor';
import SceneAudio from './scene-audio';
import { SceneTimeline } from './scene-timeline';
import YoutubePublishing from './youtube-publishing';
import Automation from './automation';
import { YoutubeCallback, YoutubeChannels } from './youtube-channels';
import { io } from 'socket.io-client';
import { ErrorMessage } from './error-message';
import { media, request, RequestError, restoreSession, type Session } from './studio-api';
import { MediaLibrary, VoiceStudio, AudioStudio, SeoAssistant, ShortDraft, UploadedClip } from './creator-tools';
import { NarrationLanguageOptions, narrationLanguageLabels, rankedVoices, useNarrationVoices, voiceKey, voiceLabel } from './narration-voices';
import { usePathname, useRouter } from 'next/navigation';
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, ArrowDown, ArrowDownToLine, ArrowRight, ArrowUp, Bell, Clapperboard, Film, FolderOpen, LayoutGrid, Menu, Play, Plus, Plug, Search, Sparkles, Zap } from 'lucide-react';
import { ASPECTS, CAPTION_STYLES, CATEGORIES, FORMATS, JOB_STATES, NARRATION_STYLES, RESOLUTIONS, TRANSITIONS, VIDEO_THEMES, type Language } from '@navitara/shared';

type Video = { id: string; state: string; preview: boolean; thumbPath: string | null; pipelineJobId?: string | null; error?: string | null };
type Project = { id: string; title: string; topic: string; status: string; progress: number; statusMessage: string; error: string | null; aspect: string; resolution: string; language?: Language; latestVideo?: Video | null; config?: { stockMotion?: boolean; timeline?: Timeline; musicAssetId?: string | null; musicVolume?: number; theme?: string; voiceLanguage?: Language | null; voiceId?: string; ttsProvider?: string } };
type Scene = { id: string; mediaIn?: number; narrationVolume?: number; sourceAudio?: boolean; voiceGenerationId: string | null; title: string; narration: string; visual: string; duration: number; onScreenText: string; transition: string; needsVerification: boolean; mediaAssetId: string | null; sources: string[] };
type Detail = { project: Project; scenes: Scene[]; videos: Video[] };
type Summary = { stats: { projects: number; videosGenerated: number; queued: number; published: number }; week: { day: string; count: number }[]; credits: { used: number; budget: number }; worker: { status: string } };
type UpcomingPost = { id: string; projectId: string; title: string; publishAt: string; status: string };
type ProviderQuota = { used: number; limit: number; unit?: 'characters' | 'requests'; observedAt: string };
type Integration = {
  id: string; name: string; note: string; tier: string; configured: boolean; needsKey: boolean;
  credential: { last4: string; status: string; lastTestedAt: string | null; quota?: ProviderQuota | null } | null;
  usage?: { calls: number; cacheHits: number; credits: number } | null;
};
type Notice = { id: string; title: string; body: string; read: boolean; link?: string };

const active = (status: string) => JOB_STATES.slice(0, 6).some((value) => value === status);
const human = (value: string) => value.replaceAll('_', ' ');
const navigation = [
  { href: '/', label: 'Overview', icon: LayoutGrid },
  { href: '/create', label: 'Create video', icon: Clapperboard },
  { href: '/scripts', label: 'AI Script Writer', icon: Sparkles },
  { href: '/editor', label: 'Video Editor', icon: Film },
  { href: '/analytics', label: 'Analytics', icon: Activity },
  { href: '/projects', label: 'My projects', icon: FolderOpen },
  { href: '/voice', label: 'Voice studio', icon: Activity },
  { href: '/audio', label: 'Audio studio', icon: Activity },
  { href: '/media', label: 'Media library', icon: Film },
  { href: '/shorts', label: 'Shorts generator', icon: Zap },
  { href: '/thumbnails', label: 'Thumbnail studio', icon: Sparkles },
  { href: '/calendar', label: 'Content calendar', icon: LayoutGrid },
  { href: '/youtube', label: 'YouTube channels', icon: Play },
  { href: '/automation', label: 'Automation', icon: Zap },
  { href: '/settings', label: 'Settings', icon: Activity },
  { href: '/integrations', label: 'Integrations', icon: Plug },
];

const DashboardYoutube = dynamic(() => import('./dashboard-youtube'), { ssr: false, loading: () => <Skeleton /> });
const RenderChart = dynamic(() => import('./render-chart'), { ssr: false, loading: () => <Skeleton /> });
const useNavigation = create<{ collapsed: boolean; toggle: () => void }>((set) => ({
  collapsed: false,
  toggle: () => set(({ collapsed }) => ({ collapsed: !collapsed })),
}));

function Brand() {
  return <span className="brand"><span className="brand-icon"><Sparkles size={19} /></span><span>NAVITARA <small>STUDIO</small></span></span>;
}

export default function Studio() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return <QueryClientProvider client={client}><Workspace /></QueryClientProvider>;
}

function Workspace() {
  const [session, setSession] = useState<Session>();
  const [ready, setReady] = useState(false);
  const [workspaceId, setWorkspace] = useState('');
  const collapsed = useNavigation((state) => state.collapsed);
  const toggleNavigation = useNavigation((state) => state.toggle);
  const [searchOpen, setSearchOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [logoutError, setLogoutError] = useState<unknown>();
  const client = useQueryClient();
  const current = usePathname();
  const reducedMotion = useReducedMotion();
  const router = useRouter();

  useEffect(() => {
    let mounted = true;
    if (localStorage.getItem('navitara-theme') === 'light') setTheme('light');
    setWorkspace(sessionStorage.getItem('navitara-workspace') ?? '');
    restoreSession().then((value) => { if (mounted) setSession(value); }).catch(() => {}).finally(() => { if (mounted) setReady(true); });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen((open) => !open);
      }
      if (event.key === 'Escape') { setSearchOpen(false); setNotificationsOpen(false); }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  const workspace = session?.workspaces.find((entry) => entry.id === workspaceId) ?? session?.workspaces[0];
  const id = workspace?.id ?? '';
  const editable = workspace?.role !== 'viewer';
  useEffect(() => {
    if (!id) return;
    let disposed = false;
    const socket = io(process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4100', {
      autoConnect: false,
      transports: ['websocket'],
      auth: (callback) => {
        void request<{ token: string }>('workspace/progress-ticket', id, 'POST').then(
          ({ token }) => { if (!disposed) callback({ token, workspaceId: id }); },
          () => { if (!disposed) callback({ workspaceId: id }); },
        );
      },
    });
    socket.on('project.progress', ({ projectId, status, progress, message }: { projectId: string; status: string; progress: number; message: string }) => {
      const key = [id, 'project', projectId];
      client.setQueryData<Detail>(key, (detail) => detail && {
        ...detail,
        project: { ...detail.project, status, progress, statusMessage: message },
      });
      if (status === 'completed' || status === 'failed' || status === 'cancelled') {
        void client.invalidateQueries({ queryKey: key });
        void client.invalidateQueries({ queryKey: [id, 'projects'] });
        void client.invalidateQueries({ queryKey: [id, 'summary'] });
      }
    });
    socket.connect();
    return () => { disposed = true; socket.disconnect(); };
  }, [id, client]);
  const summary = useQuery({ queryKey: [id, 'summary'], queryFn: () => request<Summary>('workspace/summary', id), enabled: !!id, refetchInterval: 12000 });
  const projects = useQuery({ queryKey: [id, 'projects'], queryFn: () => request<{ items: Project[]; total: number }>('projects?limit=50', id), enabled: !!id, refetchInterval: 8000 });
  const notices = useQuery({ queryKey: [id, 'notifications'], queryFn: () => request<Notice[]>('workspace/notifications', id), enabled: !!id && notificationsOpen });
  const entries = projects.data?.items ?? [];
  const projectId = current.match(/^\/projects\/([\da-f-]{36})$/i)?.[1];
  const expired = [summary.error, projects.error].some((error) => error instanceof RequestError && error.status === 401);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  async function logout() {
    try {
      await request('auth/logout', '', 'POST');
      client.clear();
      setSession(undefined);
      setLogoutError(undefined);
    } catch (error) { setLogoutError(error); }
  }

  if (!ready) return <main className="auth-shell"><Brand /><p role="status">Opening studio…</p></main>;
  if (!session || expired) return <Auth onSession={(value) => { client.clear(); setSession(value); }} />;
  if (!workspace) return <main className="auth-shell"><Brand /><p>Your account has no workspace.</p><button onClick={logout}>Sign out</button><ErrorMessage error={logoutError} /></main>;

  return <div className={'shell' + (collapsed ? ' collapsed' : '')}>
    <aside className="sidebar">
      <Link href="/" aria-label="NAVITARA Studio overview"><Brand /></Link>
      <label className="workspace-picker"><span>Workspace</span><select aria-label="Workspace" value={id} onChange={(event) => { setWorkspace(event.target.value); sessionStorage.setItem('navitara-workspace', event.target.value); router.push('/'); }}>{session.workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <nav aria-label="Studio">{navigation.filter((item) => editable || !['/create', '/shorts', '/scripts'].includes(item.href)).map(({ href, label, icon: Icon }) => <Link key={href} href={href} aria-label={label} aria-current={(href === '/' ? current === '/' : current.startsWith(href)) ? 'page' : undefined}><Icon size={18} /><span>{label}</span></Link>)}</nav>
      <div className="sidebar-bottom"><Activity size={16} /><span>{summary.data?.worker.status === 'ok' ? 'Render worker online' : summary.data ? 'Render worker offline' : 'Render worker status unavailable'}</span></div>
    </aside>
    <div className="main">
      <header className="topbar">
        <Button variant="icon" aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} aria-expanded={!collapsed} onClick={toggleNavigation}><Menu size={19} /></Button>
        <button className="search-button" onClick={() => setSearchOpen(true)}><Search size={17} /> <span>Find a project</span><kbd>Ctrl K</kbd></button>
        <div className="top-actions">
          {summary.data && <span className="credit"><Zap size={15} /> {summary.data.credits.budget ? Math.max(0, summary.data.credits.budget - summary.data.credits.used).toLocaleString() + ' credits left' : summary.data.credits.used.toLocaleString() + ' credits used'}</span>}
          <button className="icon-button" aria-label="Notifications" aria-expanded={notificationsOpen} onClick={() => setNotificationsOpen(!notificationsOpen)}><Bell size={18} /></button>
          <button className="signout" aria-label="Sign out" title="Sign out" onClick={logout}>{session.user.name.slice(0, 1).toUpperCase()}</button>
        </div>
      </header>
      <motion.main key={current} className="content" initial={reducedMotion ? false : { opacity: 0.88 }} animate={{ opacity: 1 }} transition={{ duration: reducedMotion ? 0 : 0.18 }}>
        <ErrorMessage error={logoutError} />
        {current === '/' ? <Dashboard name={session.user.name} workspace={id} summary={summary.data} projects={entries} error={summary.error ?? projects.error} loading={summary.isPending || projects.isPending} editable={editable} admin={['admin', 'owner'].includes(workspace.role)} /> :
          ['/create', '/shorts', '/scripts'].includes(current) && editable ? <><Create key={current} workspace={id} short={current === '/shorts'} scriptMode={current === '/scripts'} />{current === '/shorts' && <UploadedClip key={id} workspace={id} />}</> :
          projectId ? <ProjectStudio key={id + projectId} id={projectId} workspace={id} editable={editable} admin={['owner', 'admin'].includes(workspace.role)} /> :
          ['/projects', '/editor'].includes(current) ? <><Heading title={current === '/editor' ? 'Choose a project to edit' : 'My projects'} detail={projects.data ? projects.data.total + ' projects in this workspace' : undefined} /><ErrorMessage error={projects.error} />{projects.isPending ? <Skeleton /> : <ProjectList entries={entries} workspace={id} />}</> :
          current === '/media' ? <MediaLibrary key={id} workspace={id} editable={editable} /> :
          current === '/audio' && editable ? <AudioStudio key={id} workspace={id} /> :
          current === '/voice' ? <VoiceStudio key={id} workspace={id} editable={editable} /> :
          current === '/thumbnails' ? <ThumbnailStudio key={id} workspace={id} editable={editable} projects={entries} /> :
          current === '/calendar' ? <Calendar key={id} workspace={id} editable={editable} projects={entries} /> :
          current === '/youtube/callback' ? <YoutubeCallback workspace={id} /> :
          current === '/analytics' ? <YoutubeChannels key={id + ':analytics'} workspace={id} admin={['admin', 'owner'].includes(workspace.role)} analyticsOnly /> :
          current === '/youtube' ? <YoutubeChannels key={id} workspace={id} admin={['admin', 'owner'].includes(workspace.role)} /> :
          current === '/automation' ? <Automation key={id} workspace={id} editable={editable} admin={['owner', 'admin'].includes(workspace.role)} projects={entries} /> :
          current === '/settings' ? <StudioSettings key={id} workspace={workspace} user={session.user.name} theme={theme}
            onProfile={(name) => setSession((previous) => previous && { ...previous, user: { ...previous.user, name } })}
            onTheme={(next) => { localStorage.setItem('navitara-theme', next); setTheme(next); }}
            onRename={(name) => setSession((previous) => previous && { ...previous, workspaces: previous.workspaces.map((entry) => entry.id === id ? { ...entry, name } : entry) })} /> :
          current === '/integrations' ? <Integrations key={id} workspace={id} admin={['admin', 'owner'].includes(workspace.role)} /> :
          <><Heading title="Page unavailable" /><Link href="/">Return to overview</Link></>}
      </motion.main>
    </div>
    {searchOpen && <SearchDialog entries={entries} close={() => setSearchOpen(false)} />}
    {notificationsOpen && <div className="notifications panel">
      <div className="section-title"><h2>Notifications</h2><button onClick={() => setNotificationsOpen(false)}>Close</button></div>
      <ErrorMessage error={notices.error} />
      {notices.isPending ? <p>Loading…</p> : notices.data?.length ? notices.data.map((notice) => <article className="notice" key={notice.id}><strong>{notice.title}</strong><p>{notice.body}</p>{notice.link?.startsWith('/projects/') && <Link onClick={() => setNotificationsOpen(false)} href={notice.link}>Open project</Link>}</article>) : !notices.error && <p>No notifications yet.</p>}
    </div>}
  </div>;
}

function Auth({ onSession }: { onSession: (value: Session) => void }) {
  const [register, setRegister] = useState(false);
  const action = useMutation({
    mutationFn: (data: Record<string, FormDataEntryValue>) => request<Session>(register ? 'auth/register' : 'auth/login', '', 'POST', data),
    onSuccess: onSession,
  });
  return <main className="auth-shell"><Brand /><form className="panel auth-form" onSubmit={(event) => { event.preventDefault(); action.mutate(Object.fromEntries(new FormData(event.currentTarget))); }}>
    <Heading title={register ? 'Create your workspace' : 'Sign in to your studio'} />
    {register && <label>Name<input name="name" autoComplete="name" required maxLength={80} /></label>}
    <label>Email<input name="email" type="email" autoComplete="email" required /></label>
    <label>Password<input name="password" type="password" required minLength={register ? 8 : undefined} maxLength={128} autoComplete={register ? 'new-password' : 'current-password'} /></label>
    <ErrorMessage error={action.error} />
    <button className="primary" disabled={action.isPending}>{action.isPending ? 'Connecting…' : register ? 'Create workspace' : 'Sign in'}<ArrowRight size={17} /></button>
    <button type="button" disabled={action.isPending} onClick={() => { action.reset(); setRegister(!register); }}>{register ? 'Already have an account? Sign in' : 'Create an account'}</button>
  </form></main>;
}

function Heading({ title, detail }: { title: string; detail?: string }) {
  return <div className="heading"><h1>{title}</h1>{detail && <p>{detail}</p>}</div>;
}

function Skeleton() { return <div role="status" aria-label="Loading" className="skeleton" />; }

function Dashboard({ name, workspace, summary, projects, error, loading, editable, admin }: { name: string; workspace: string; summary?: Summary; projects: Project[]; error: unknown; loading: boolean; editable: boolean; admin: boolean }) {
  const [start] = useState(() => new Date().toISOString());
  const end = new Date(new Date(start).getTime() + 7 * 86_400_000).toISOString();
  const calendar = useQuery({
    queryKey: [workspace, 'calendar', 'overview', start],
    queryFn: () => request<{ entries: UpcomingPost[] }>('workspace/calendar?' + new URLSearchParams({ from: start, to: end }), workspace),
    staleTime: 30_000,
  });
  const queue = projects.filter((project) => active(project.status));
  const dates = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - 6 + index);
    return date.toISOString().slice(0, 10);
  });
  const week = dates.map((day) => ({ day, count: summary?.week.find((item) => item.day === day)?.count ?? 0 }));
  const reduceMotion = useReducedMotion();
  return <>
    <section className="hero">
      <div className="hero-visual" aria-hidden="true"><span /><span /><span /><Play size={36} fill="currentColor" /></div>
      <div className="hero-sparks" aria-hidden="true"><i /><i /><i /></div>
      <motion.div initial={reduceMotion ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: reduceMotion ? 0 : 0.24 }} className="hero-copy"><p className="eyebrow">CREATOR WORKSPACE</p><h1>Welcome, {name.split(' ')[0]}</h1><p>Develop a script, review your scenes and render your next video.</p>{editable && <Button asChild variant="primary"><Link href="/create"><Plus size={18} /> Create video <ArrowRight size={17} /></Link></Button>}</motion.div>
    </section>
    <ErrorMessage error={error} />
    {loading && <Skeleton />}
    {summary && <>
      <div className="metrics">
        <div><FolderOpen size={19} /><span>Projects</span><strong>{summary.stats.projects}</strong></div>
        <div><Film size={19} /><span>Final exports</span><strong>{summary.stats.videosGenerated}</strong></div>
        <div><Activity size={19} /><span>Active jobs</span><strong>{summary.stats.queued}</strong></div>
        <div><Play size={19} /><span>Confirmed public uploads</span><strong>{summary.stats.published}</strong></div>
      </div>
      <div className="dashboard-grid">
        <section className="panel"><h2>Render activity</h2><p>Completed previews and exports · last 7 days</p>
          <RenderChart days={week} />
        </section>
        <section className="panel"><h2>Rendering queue</h2>{queue.length ? queue.map((project) => <Link className="queue-row" key={project.id} href={'/projects/' + project.id}><span>{project.title}<small>{human(project.status)}</small></span><strong>{Math.round(project.progress * 100)}%</strong></Link>) : <p>{summary.stats.queued ? 'Open My projects to review workspace activity.' : 'No active jobs.'}</p>}</section>
      </div>
    </>}
    <section className="panel">
      <div className="section-title"><h2>Upcoming content</h2><Link href="/calendar">Open calendar <ArrowRight size={16} /></Link></div>
      {calendar.isPending && <p role="status">Loading the next seven days…</p>}
      <ErrorMessage error={calendar.error} />
      {calendar.isSuccess && (calendar.data.entries.length ? calendar.data.entries.slice(0, 5).map((post) =>
        <Link className="queue-row" key={post.id} href={'/projects/' + post.projectId}>
          <span>{post.title}<small>{post.status}</small></span>
          <time dateTime={post.publishAt}>{new Date(post.publishAt).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
        </Link>) : <p>Nothing is planned for the next seven days.</p>)}
    </section>
    <DashboardYoutube key={workspace} workspace={workspace} admin={admin} editable={editable} />
    {!loading && <section><div className="section-title"><h2>Recent projects</h2><Link href="/projects">View all <ArrowRight size={16} /></Link></div><ProjectList entries={projects.slice(0, 6)} workspace={workspace} /></section>}
  </>;
}

function ProjectList({ entries, workspace }: { entries: Project[]; workspace: string }) {
  if (!entries.length) return <div className="empty"><Film size={23} /><p>No projects in this workspace yet.</p></div>;
  return <div className="project-grid">{entries.map((project) => <Link href={'/projects/' + project.id} key={project.id} className="project-card">
    <div className="thumbnail">{project.latestVideo?.thumbPath ? <img alt="" loading="lazy" src={media('files/video/' + project.latestVideo.id + '/thumb', workspace)} /> : <Clapperboard size={27} />}</div>
    <div><strong>{project.title}</strong><small>{project.aspect} · {human(project.status)}</small></div>
  </Link>)}</div>;
}

function SearchDialog({ entries, close }: { entries: Project[]; close: () => void }) {
  const [term, setTerm] = useState('');
  return <dialog open className="search-dialog panel" aria-label="Find a project"><div className="section-title"><h2>Find a project</h2><button onClick={close}>Close</button></div>
    <input autoFocus value={term} onChange={(event) => setTerm(event.target.value)} placeholder="Search by title or topic" aria-label="Search by title or topic" />
    <div>{entries.filter((project) => (project.title + ' ' + project.topic).toLowerCase().includes(term.trim().toLowerCase())).slice(0, 10).map((project) => <Link className="queue-row" href={'/projects/' + project.id} key={project.id} onClick={close}>{project.title}<ArrowRight size={16} /></Link>)}</div>
  </dialog>;
}

function SelectField({ name, label, values, initial }: { name: string; label: string; values: readonly string[]; initial?: string }) {
  return <label>{label}<select name={name} defaultValue={initial ?? values[0]}>{values.map((value) => <option key={value} value={value}>{human(value)}</option>)}</select></label>;
}

function Create({ workspace, short, scriptMode }: { workspace: string; short: boolean; scriptMode?: boolean }) {
  const [step, setStep] = useState(1);
  const [language, setLanguage] = useState<Language>('English');
  const voices = useNarrationVoices(workspace, step === 2);
  const voiceOptions = rankedVoices(voices.data, language);
  const recommendedVoice = voiceOptions.find((voice) => voice.provider === 'elevenlabs');
  const music = useQuery({
    queryKey: [workspace, 'media', 'soundtracks'], enabled: step === 2,
    queryFn: () => request<{ items: { id: string; title?: string }[] }>('media/library?kind=music', workspace),
  });
  const client = useQueryClient();
  const router = useRouter();
  const save = useMutation({
    mutationFn: (form: FormData) => {
      const { targetDuration, captionStyle, narrationStyle, voice, theme, transition, soundtrack, speed, stability, ...data } = Object.fromEntries(form);
      const choice = voiceOptions.find((item) => voiceKey(item) === voice) ?? recommendedVoice;
      return request<Project>('projects', workspace, 'POST', { ...data, targetDuration: Number(targetDuration), config: { captionStyle, narrationStyle, theme, transition, ...(soundtrack && { musicAssetId: soundtrack }), voiceSettings: { speed: Number(speed), stability: Number(stability) }, ...(choice && { ttsProvider: choice.provider, voiceId: choice.id }) } });
    },
    onSuccess: async (project) => {
      let scriptFailed = false;
      if (scriptMode) {
        try { await request('projects/' + project.id + '/run', workspace, 'POST', { steps: ['script'], preview: true }); }
        catch { scriptFailed = true; }
      }
      void client.invalidateQueries({ queryKey: [workspace] });
      router.push('/projects/' + project.id + (scriptFailed ? '?script=retry' : ''));
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === 1) setStep(2);
    else save.mutate(new FormData(event.currentTarget));
  }

  return <><Heading title={scriptMode ? 'AI Script Writer' : short ? "Create a Short" : "Create a video"} detail={short ? "Start with an original topic or script. Open an existing project to build a Short from its scenes." : "Set the brief and format, then review your scenes before rendering."} />
    <div className="steps"><span aria-current={step === 1 ? 'step' : undefined}>1 · Content idea</span><span aria-current={step === 2 ? 'step' : undefined}>2 · Video configuration</span></div>
    <form className="panel work-form" onSubmit={submit}>
      <div className="form-fields" hidden={step !== 1}>
        <label>Project title<input name="title" required minLength={3} maxLength={200} /></label>
        <label>Video topic<textarea name="topic" required minLength={3} maxLength={2000} rows={2} /></label>
        <label>Target audience<input name="audience" maxLength={200} /></label>
        <SelectField name="category" label="Category" values={CATEGORIES} />
        <label>Reference article text <small>Optional</small><textarea name="referenceArticle" maxLength={20000} rows={3} /></label>
        <label>Custom script <small>Optional · separate scenes with blank lines</small><textarea name="customScript" maxLength={30000} rows={4} /></label>
      </div>
      <div className="form-fields config-grid" hidden={step !== 2}>
        <label>Language<select name="language" value={language} onChange={(event) => setLanguage(event.target.value as Language)}>
          <NarrationLanguageOptions />
        </select></label>
        <SelectField name="format" label="Format" values={short ? ["youtube_shorts", "instagram_reels"] : FORMATS} />
        <SelectField name="aspect" label="Aspect ratio" values={short ? ["9:16"] : ASPECTS} />
        <SelectField name="resolution" label="Resolution" values={RESOLUTIONS} />
        <SelectField name="captionStyle" label="Caption style" values={CAPTION_STYLES} />
        <SelectField name="theme" label="Visual theme" values={VIDEO_THEMES} />
        <SelectField name="transition" label="Scene transition" values={TRANSITIONS} />
        <label>Background music<select name="soundtrack" defaultValue=""><option value="">No soundtrack</option>
          {music.data?.items.map((asset, index) => <option key={asset.id} value={asset.id}>{asset.title || 'Audio asset ' + (index + 1)}</option>)}
        </select></label>
        <ErrorMessage error={music.error} />
        <label>Narration speed<input name="speed" type="number" min={0.7} max={1.2} step={0.05} defaultValue={1} required /></label>
        <label>Narration stability<input name="stability" type="number" min={0} max={1} step={0.05} defaultValue={0.5} required /></label>
        <SelectField name="narrationStyle" label="Narration style" values={NARRATION_STYLES} />
        <label>Narration voice<select name="voice" defaultValue="">
          <option value="">{recommendedVoice ? 'Recommended · ' + voiceLabel(recommendedVoice) : 'Default Piper voice'}</option>
          {voiceOptions.map((voice) => <option key={voiceKey(voice)} value={voiceKey(voice)}>{voiceLabel(voice)}</option>)}
        </select></label>
        <ErrorMessage error={voices.error} />
        <label>Target duration (seconds)<input name="targetDuration" type="number" min={10} max={900} required defaultValue={60} /></label>
      </div>
      <ErrorMessage error={save.error} />
      <div className="button-row">{step === 2 && <button type="button" disabled={save.isPending} onClick={() => setStep(1)}>Back</button>}<button className="primary" disabled={save.isPending}>{step === 1 ? 'Continue' : save.isPending ? 'Saving…' : 'Create project'} <ArrowRight size={17} /></button></div>
    </form>
  </>;
}

function ProjectNarration({ project, workspace, disabled, onSave }: {
  project: Project; workspace: string; disabled: boolean;
  onSave: (config: { voiceLanguage: Language | null; ttsProvider: string; voiceId: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [language, setLanguage] = useState<Language | ''>(project.config?.voiceLanguage ?? '');
  const savedVoice = project.config?.ttsProvider === 'elevenlabs' && project.config?.voiceId
    ? 'elevenlabs:' + project.config.voiceId : 'piper:piper-default';
  const [choice, setChoice] = useState(savedVoice);
  const projectLanguage = project.language ?? 'English';
  const voices = useNarrationVoices(workspace, open);
  const options = rankedVoices(voices.data, language || projectLanguage);
  const changed = language !== (project.config?.voiceLanguage ?? '') || choice !== savedVoice;

  return <details onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Narration settings · {narrationLanguageLabels[project.config?.voiceLanguage ?? projectLanguage]}</summary>
    <form className="form-fields" onSubmit={(event) => {
      event.preventDefault();
      const [ttsProvider, voiceId] = choice.split(':');
      onSave({ voiceLanguage: language || null, ttsProvider, voiceId });
    }}>
      <label>Narration language<select value={language} onChange={(event) => setLanguage(event.target.value as Language | '')} disabled={disabled}>
        <option value="">Use project language · {narrationLanguageLabels[projectLanguage]}</option>
        <NarrationLanguageOptions />
      </select></label>
      <label>Narration voice<select value={choice} onChange={(event) => setChoice(event.target.value)} disabled={disabled}>
        {!options.some((voice) => voice.provider === 'piper') && <option value="piper:piper-default">Default Piper voice</option>}
        {choice.startsWith('elevenlabs:') && !options.some((voice) => voiceKey(voice) === choice) && <option value={choice}>Saved ElevenLabs voice</option>}
        {options.map((voice) => <option key={voiceKey(voice)} value={voiceKey(voice)}>{voiceLabel(voice)}</option>)}
      </select></label>
      <ErrorMessage error={voices.error} />
      <small>Match the language to your scene text, then generate narration again to use the new settings.</small>
      <div><button disabled={disabled || !changed}>Save narration settings</button></div>
    </form>
  </details>;
}

function ProjectStudio({ id, workspace, editable, admin }: { id: string; workspace: string; editable: boolean; admin: boolean }) {
  const client = useQueryClient();
  const [selected, setSelected] = useState('');
  const [focusedScene, focusScene] = useState<string>();
  const [showScriptRetry, setShowScriptRetry] = useState(false);
  useEffect(() => { setShowScriptRetry(new URLSearchParams(window.location.search).get('script') === 'retry'); }, []);

  const player = useRef<HTMLVideoElement>(null);
  const [playback, setPlayback] = useState<{ id: string; current: number; duration: number }>();
  const detail = useQuery({
    queryKey: [workspace, 'project', id],
    queryFn: () => request<Detail>('projects/' + id, workspace),
    refetchInterval: (query) => query.state.data && active(query.state.data.project.status) ? 2000 : false,
  });
  const library = useQuery({ queryKey: [workspace, 'media'], queryFn: () => request<{ items: { id: string; kind: string; title?: string; originalName?: string; provider: string }[] }>('media/library', workspace) });
  const soundtracks = useQuery({
    queryKey: [workspace, 'media', 'soundtracks'],
    queryFn: () => request<{ items: { id: string; title?: string; author?: string }[] }>('media/library?kind=music', workspace),
  });
  const action = useMutation({
    mutationFn: ({ suffix, method = 'POST', data }: { suffix: string; method?: string; data?: unknown }) => request('projects/' + id + suffix, workspace, method, data),
    onSuccess: () => client.invalidateQueries({ queryKey: [workspace] }),
  });
  if (!detail.data) return detail.error ? <ErrorMessage error={detail.error} /> : <Skeleton />;
  const { project, scenes, videos } = detail.data;
  const busy = active(project.status);
  const disabled = busy || action.isPending;
  const complete = videos.filter((item) => item.state === 'completed');
  const video = complete.find((item) => item.id === selected) ?? complete[0];
  const playhead = playback && playback.id === video?.id ? playback : undefined;
  const run = (steps: string[], preview = false) => action.mutate({ suffix: '/run', data: { steps, preview } });

  return <>
    <Link href="/projects" className="back-link">← My projects</Link>
    <Heading title={project.title} detail={project.aspect + ' · ' + project.resolution + ' · ' + human(project.status)} />
    <ErrorMessage error={detail.error ?? action.error ?? project.error} />
    <div className="project-layout">
      <section className="panel">
        <h2>Preview and export</h2>
        {video ? <>
          <video key={video.id} ref={player} controls preload="metadata" src={media('files/video/' + video.id, workspace)}
            onLoadedMetadata={(event) => {
              const clip = event.currentTarget;
              if (Number.isFinite(clip.duration)) setPlayback({ id: video.id, current: clip.currentTime, duration: clip.duration });
            }}
            onTimeUpdate={(event) => {
              const clip = event.currentTarget;
              if (Number.isFinite(clip.duration)) setPlayback({ id: video.id, current: clip.currentTime, duration: clip.duration });
            }} />
          <div className="button-row">
            <select aria-label="Render version" value={video.id} onChange={(event) => setSelected(event.target.value)}>{complete.map((item, index) => <option key={item.id} value={item.id}>{item.preview ? 'Preview' : 'Final export'} {complete.length - index}</option>)}</select>
            <a className="button" href={media('files/video/' + video.id, workspace) + '&download=1'}><ArrowDownToLine size={16} /> Download MP4</a>
            <a className="button" href={media('projects/' + id + '/subtitles.srt', workspace)}>Download latest SRT</a>
          </div>
        </> : <div className="empty preview-empty"><Film size={32} /><p>Render a preview to review your video here.</p></div>}
        {busy && <div className="progress" role="status"><span>{project.statusMessage || human(project.status)} · {Math.round(project.progress * 100)}%</span><progress max={100} value={project.progress * 100} /></div>}
      </section>
      <section className="panel">
        <h2>Generation workflow</h2>
        {project.config?.stockMotion
          ? <details><summary>Video brief</summary><p style={{ whiteSpace: 'pre-wrap' }}>{project.topic}</p></details>
          : <p>{project.topic}</p>}
        {editable && !project.config?.stockMotion && <ProjectNarration
          key={[project.id, project.config?.voiceLanguage, project.config?.ttsProvider, project.config?.voiceId].join(':')}
          project={project} workspace={workspace} disabled={disabled}
          onSave={(config) => action.mutate({ suffix: '', method: 'PATCH', data: { config } })}
        />}
        {editable && <div className="workflow">
          {!project.config?.stockMotion && <button disabled={disabled || scenes.length > 0} onClick={() => run(['script'])}>1 · Generate scenes</button>}
          {!project.config?.stockMotion && <button disabled={disabled || !scenes.length} onClick={() => run(['voice'])}>2 · Generate narration</button>}
          <button disabled={disabled || !scenes.length} onClick={() => run(['assets'])}>{project.config?.stockMotion ? 'Find moving footage' : '3 · Find stock footage'}</button>
          <button disabled={disabled || !scenes.length} onClick={() => run(project.config?.stockMotion ? ['assets', 'render'] : ['render'], true)}>{project.config?.stockMotion ? 'Find footage and render preview' : '4 · Render preview'}</button>
          <button className="primary" disabled={disabled || !scenes.length} onClick={() => run(['render'])}>Export final video <ArrowRight size={16} /></button>
          {busy && <button disabled={action.isPending} onClick={() => action.mutate({ suffix: '/cancel' })}>Cancel job</button>}
          {busy && <button disabled={action.isPending} onClick={() => action.mutate({ suffix: '/recover-queue' })}>Check missing job</button>}
        </div>}
        {project.config?.stockMotion
          ? <p className="small">Review the preview before exporting. If a shot is missing, add a video clip to that scene and retry.</p>
          : <p className="small">Configure narration and stock providers in <Link href="/integrations">Integrations</Link>. A custom script can be rendered without API keys using plain backgrounds and no narration.</p>}
      </section>
    </div>
    {!!scenes.length && <SceneTimeline scenes={scenes} editable={editable && !disabled} focused={focusedScene} playhead={playhead} onSeek={(time) => {
      if (player.current && playhead) {
        player.current.currentTime = time;
        setPlayback({ ...playhead, current: time });
      }
    }} onFocus={(sceneId) => {
      focusScene(sceneId);
      const editor = document.getElementById('scene-' + sceneId) as HTMLDetailsElement | null;
      if (editor) { editor.open = true; editor.querySelector('summary')?.focus(); editor.scrollIntoView({ block: 'nearest' }); }
    }} onReorder={(ids) => action.mutate({ suffix: '/scenes/order', method: 'PUT', data: { ids } })} />}
    {editable && <details className="panel">
      <summary>Project soundtrack</summary>
      <form className="tool-form" key={String(project.config?.musicAssetId) + ':' + project.config?.musicVolume} onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        action.mutate({ suffix: '', method: 'PATCH', data: { config: { musicAssetId: data.get('soundtrack') || null, musicVolume: Number(data.get('volume')) / 100 } } });
      }}>
        <label>Audio asset<select name="soundtrack" defaultValue={project.config?.musicAssetId ?? ''}>
          <option value="">No soundtrack</option>
          {project.config?.musicAssetId && !soundtracks.data?.items.some((item) => item.id === project.config?.musicAssetId) &&
            <option value={project.config.musicAssetId}>Current soundtrack</option>}
          {soundtracks.data?.items.map((item, index) => <option value={item.id} key={item.id}>{item.title || 'Audio asset ' + (index + 1)}</option>)}
        </select></label>
        <label>Soundtrack volume (%)<input type="number" name="volume" min={0} max={100} step={1} required defaultValue={Math.round((project.config?.musicVolume ?? 0.18) * 100)} /></label>
        <button disabled={disabled || action.isPending}>Save soundtrack</button>
      </form>
      <ErrorMessage error={soundtracks.error} />
    </details>}
    {showScriptRetry && <p role="status">The project was saved. Choose Generate scenes to start script generation.</p>}
    {editable && <form className="panel tool-form" key={project.config?.theme ?? 'studio'} onSubmit={(event) => {
      event.preventDefault();
      action.mutate({ suffix: '', method: 'PATCH', data: { config: { theme: new FormData(event.currentTarget).get('theme') } } });
    }}>
      <SelectField name="theme" label="Visual theme" values={VIDEO_THEMES} initial={project.config?.theme ?? 'studio'} />
      <button disabled={disabled || action.isPending}>Save theme</button>
    </form>}
    <TrackEditor workspace={workspace} projectId={id} timeline={project.config?.timeline} editable={editable && !disabled} scenes={scenes} aspect={project.aspect} theme={project.config?.theme} renderVideos={videos.filter((item) => item.preview)} renderBusy={busy} renderError={project.error} music={project.config?.musicAssetId ? { assetId: project.config.musicAssetId, volume: project.config.musicVolume ?? 0.18 } : undefined} />
    <section className="scene-section">
      <div className="section-title"><h2>Scenes</h2>{editable && <button disabled={disabled} onClick={() => action.mutate({ suffix: '/scenes', data: {} })}><Plus size={16} /> Add scene</button>}</div>
      {!scenes.length && <div className="empty">Generate scenes from your brief or add one manually.</div>}
      {scenes.map((scene, index) => {
        const suffix = '/scenes/' + scene.id;
        function move(offset: number) {
          const ids = scenes.map((item) => item.id);
          [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
          action.mutate({ suffix: '/scenes/order', method: 'PUT', data: { ids } });
        }
        return <details key={scene.id} id={"scene-" + scene.id} className="panel scene"><summary><span>{String(index + 1).padStart(2, '0')}</span> {scene.title} <small>{scene.duration}s</small></summary>
          <form key={JSON.stringify(scene)} className="form-fields" onSubmit={(event) => {
            event.preventDefault();
            const { duration, mediaAssetId, mediaIn, narrationVolume, sourceAudio, ...fields } = Object.fromEntries(new FormData(event.currentTarget));
            action.mutate({ suffix, method: 'PATCH', data: { ...fields, mediaAssetId: mediaAssetId || null, duration: Number(duration), mediaIn: Number(mediaIn), narrationVolume: Number(narrationVolume), sourceAudio: sourceAudio === 'on' } });
          }}>
            <fieldset disabled={!editable || busy || action.isPending} className="form-fields">
              <label>Scene title<input name="title" defaultValue={scene.title} maxLength={120} required /></label>
              <label>Narration<textarea name="narration" defaultValue={scene.narration} maxLength={5000} rows={3} /></label>
              <label>Visual direction<textarea name="visual" defaultValue={scene.visual} maxLength={600} rows={2} /></label>
              <label>On-screen text<input name="onScreenText" defaultValue={scene.onScreenText} maxLength={80} /></label>
              <label>Duration (seconds)<input name="duration" type="number" min={1} max={120} step="any" defaultValue={scene.duration} required /></label>
              <SelectField name="transition" label="Transition" values={TRANSITIONS} initial={scene.transition} />
              <label>Scene media<select name="mediaAssetId" defaultValue={scene.mediaAssetId ?? ''}>
                <option value="">Plain background</option>
                {scene.mediaAssetId && !library.data?.items.some((asset) => asset.id === scene.mediaAssetId) && <option value={scene.mediaAssetId}>Current asset</option>}
                {library.data?.items.filter((asset) => asset.kind !== 'music').map((asset) => <option value={asset.id} key={asset.id}>{asset.title || asset.originalName || asset.provider + ' ' + asset.kind}</option>)}
              </select></label>
              <div className="form-fields config-grid">
                <label>Video source start (seconds)<input name="mediaIn" type="number" min={0} max={14400} step="any" defaultValue={scene.mediaIn ?? 0} /></label>
                <label className="workflow-check"><input name="sourceAudio" type="checkbox" defaultChecked={scene.sourceAudio ?? false} /> Keep original video audio</label>
                <label>Scene audio volume (0–1)<input name="narrationVolume" type="number" min={0} max={1} step="any" defaultValue={scene.narrationVolume ?? 1} /></label>
              </div>
            </fieldset>
            {scene.voiceGenerationId && <SceneAudio key={scene.voiceGenerationId} src={media('files/voice/' + scene.voiceGenerationId, workspace)} />}
            {scene.needsVerification && <p className="error">Verify factual claims in this scene.</p>}
            {scene.sources?.length > 0 && <ul>{scene.sources.map((source, sourceIndex) => <li key={sourceIndex}>{source}</li>)}</ul>}
            {editable && <div className="button-row">
              <button className="primary" disabled={disabled}>Save scene</button>
              <button type="button" disabled={disabled || index === 0} onClick={() => move(-1)} aria-label="Move scene earlier"><ArrowUp size={17} /></button>
              <button type="button" disabled={disabled || index === scenes.length - 1} onClick={() => move(1)} aria-label="Move scene later"><ArrowDown size={17} /></button>
              <button type="button" disabled={disabled || scene.duration < 2} onClick={() => { if (!scene.voiceGenerationId || window.confirm("Splitting discards the generated narration for this scene. Continue?")) action.mutate({ suffix: suffix + "/split", data: { at: Math.round(scene.duration * 500) / 1000 } }); }}>Split at midpoint</button>
              <button type="button" disabled={disabled || action.isPending || scene.sourceAudio || !scene.narration.trim()} onClick={() => action.mutate({ suffix: suffix + '/voice' })}>{scene.voiceGenerationId ? 'Regenerate narration' : 'Generate narration'}</button>
              <button type="button" disabled={disabled} onClick={() => { if (window.confirm('Replace this scene with an AI-generated version?')) action.mutate({ suffix: suffix + '/regenerate', data: {} }); }}>Regenerate</button>
              <button type="button" disabled={disabled} onClick={() => { if (window.confirm('Delete this scene?')) action.mutate({ suffix, method: 'DELETE' }); }}>Delete</button>
            </div>}
          </form>
        </details>;
      })}
    </section>
    {editable && scenes.length > 0 && <ShortDraft key={'shorts:' + id} workspace={workspace} project={project} scenes={scenes} busy={busy} />}
    <YoutubePublishing workspace={workspace} project={project} videos={videos} editable={editable} admin={admin} />
    {editable && <SeoAssistant key={'seo:' + id} workspace={workspace} projectId={id} />}
  </>;
}

function Integrations({ workspace, admin }: { workspace: string; admin: boolean }) {
  const list = useQuery({ queryKey: [workspace, 'integrations'], queryFn: () => request<Integration[]>('integrations', workspace) });
  return <><Heading title="API integrations" detail="Manage provider connections and track workspace usage for the current month." /><ErrorMessage error={list.error} />
    <div className="button-row"><button disabled={list.isFetching} onClick={() => void list.refetch()}>Refresh usage</button><Link href="/youtube">Manage YouTube connection</Link></div>
    {list.isPending ? <Skeleton /> : <div className="integration-grid">{list.data?.filter((item) => item.id !== 'youtube').map((item) => <Provider key={item.id} item={item} workspace={workspace} admin={admin} />)}</div>}
  </>;
}

function Provider({ item, workspace, admin }: { item: Integration; workspace: string; admin: boolean }) {
  const client = useQueryClient();
  const [key, setKey] = useState('');
  const mutation = useMutation({
    mutationFn: (operation: 'save' | 'test' | 'remove') => {
      const route = 'integrations/' + item.id;
      return request<{ ok: boolean; message?: string; quota?: ProviderQuota | null; testedAt?: string }>(operation === 'test' ? route + '/test' : route, workspace, operation === 'save' ? 'PUT' : operation === 'test' ? 'POST' : 'DELETE', operation === 'save' ? { key } : undefined);
    },
    onSuccess: (_, operation) => {
      if (operation === 'save') setKey('');
      return client.invalidateQueries({ queryKey: [workspace, 'integrations'] });
    },
  });

  const quota = mutation.variables === 'test' && mutation.data?.ok ? mutation.data.quota : item.credential?.quota;
  const checkedAt = mutation.variables === 'test' && mutation.data?.ok ? mutation.data.testedAt : item.credential?.lastTestedAt;
  const status = item.credential?.status;
  const usage = item.usage;
  const quotaUnit = quota?.unit ?? 'characters';
  return <section className="panel provider"><div className="section-title"><h2>{item.name}</h2><span className="tag">{item.configured ? 'Configured' : 'Setup required'}</span></div>
    <p>{human(item.tier)} · {item.note}</p>
    {item.credential ? <p>Saved key ending in {item.credential.last4}</p> : item.needsKey && item.configured && <p>Configured on the server</p>}
    {status && <p>Connection · {human(status)}{checkedAt && ' · Last tested ' + new Date(checkedAt).toLocaleString()}</p>}
    <div className="form-fields">
      <h3>Workspace usage this month</h3>
      <p>{(usage?.calls ?? 0).toLocaleString()} recorded operations · {(usage?.cacheHits ?? 0).toLocaleString()} cache hits · {(usage?.credits ?? 0).toLocaleString()} estimated credits</p>
      {quota ? <>
        <h3>Provider-reported quota</h3>
        {quota.limit > 0 && <progress aria-label="Provider quota used" value={Math.min(quota.used, quota.limit)} max={quota.limit} />}
        <p>{quota.used.toLocaleString()} of {quota.limit.toLocaleString()} {quotaUnit} used · {Math.max(0, quota.limit - quota.used).toLocaleString()} remaining</p>
        <p>Snapshot from {new Date(quota.observedAt).toLocaleString()}</p>
      </> : item.needsKey && <p>Provider quota unavailable.</p>}
    </div>
    {admin && item.needsKey && <form onSubmit={(event) => { event.preventDefault(); mutation.mutate('save'); }}>
      <label>API key<input type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} minLength={8} maxLength={400} required /></label>
      <div className="button-row"><button className="primary" disabled={mutation.isPending}>Save key</button>{item.configured && <>
        <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate('test')}>Test</button>
        <button type="button" disabled={mutation.isPending} onClick={() => { if (window.confirm('Remove the saved key for ' + item.name + '?')) mutation.mutate('remove'); }}>Remove</button>
      </>}</div>
    </form>}
    <ErrorMessage error={mutation.error ?? (mutation.data?.ok === false ? mutation.data.message : null)} />
    {mutation.data?.ok && <p role="status">{mutation.variables === 'test' ? 'Connection verified.' : mutation.variables === 'remove' ? 'Key removed.' : 'Key saved.'}</p>}
  </section>;
}

