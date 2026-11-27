'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorMessage } from './error-message';
import { request } from './studio-api';

type Profile = { id: string; name: string; role: string };
type Settings = { name: string; settings: { monthlyBudgetCredits?: number; dailyGenerationLimit?: number } };

export default function StudioSettings({ workspace, user, theme, onTheme, onRename, onProfile }: {
  workspace: Profile; user: string; theme: 'dark' | 'light'; onTheme: (theme: 'dark' | 'light') => void; onRename: (name: string) => void; onProfile: (name: string) => void;
}) {
  const admin = ['owner', 'admin'].includes(workspace.role);
  const client = useQueryClient();
  const info = useQuery({ queryKey: [workspace.id, 'summary'], queryFn: () => request<{ workspace: Settings }>('workspace/summary', workspace.id) });
  const settings = info.data?.workspace;
  const [saved, setSaved] = useState(false);
  const profile = useMutation({
    mutationFn: (name: string) => request<{ name: string }>('auth/me', '', 'PATCH', { name }),
    onSuccess: (result) => onProfile(result.name),
  });
  const update = useMutation({
    mutationFn: (form: FormData) => request<Settings>('workspace/settings', workspace.id, 'PATCH', {
      name: String(form.get('name') ?? '').trim(), monthlyBudgetCredits: Number(form.get('monthly')), dailyGenerationLimit: Number(form.get('daily')),
    }),
    onSuccess: (result) => { onRename(result.name); setSaved(true); return client.invalidateQueries({ queryKey: [workspace.id, 'summary'] }); },
  });

  return <>
    <div className="heading"><h1>Settings</h1><p>Manage workspace settings and your appearance preference.</p></div>
    <section className="panel form-fields">
      <h2>Profile</h2><p>Workspace role · {workspace.role}</p>
      <form className="tool-form" key={user} onSubmit={(event) => {
        event.preventDefault();
        profile.mutate(String(new FormData(event.currentTarget).get('displayName') ?? ''));
      }}>
        <label>Display name<input name="displayName" disabled={profile.isPending} required maxLength={80} defaultValue={user} onInput={() => profile.reset()} /></label>
        <button disabled={profile.isPending}>Save profile</button>
      </form>
      <ErrorMessage error={profile.error} />
      {profile.isSuccess && <p role="status">Profile saved.</p>}
      <label>Appearance<select value={theme} onChange={(event) => onTheme(event.target.value as 'dark' | 'light')}>
        <option value="dark">Dark</option><option value="light">Light</option>
      </select></label>
    </section>
    <section className="panel">
      <h2>Workspace limits</h2>
      <ErrorMessage error={info.error ?? update.error} />
      {info.isPending && <p role="status">Loading workspace settings…</p>}
      {settings && <form className="form-fields seo-fields" onInput={() => setSaved(false)} onSubmit={(event) => {
        event.preventDefault(); update.mutate(new FormData(event.currentTarget));
      }}>
        <fieldset disabled={!admin || update.isPending} className="form-fields">
          <label>Workspace name<input name="name" required maxLength={80} defaultValue={settings.name} /></label>
          <label>Monthly credit budget<input name="monthly" type="number" required min={0} max={1_000_000_000} step={1} defaultValue={settings.settings.monthlyBudgetCredits ?? 0} /></label>
          <label>Daily final-export limit<input name="daily" type="number" required min={0} max={10000} step={1} defaultValue={settings.settings.dailyGenerationLimit ?? 0} /></label>
        </fieldset>
        <p>Enter zero to leave a limit unset.</p>
        {admin && <div><button className="primary" disabled={update.isPending}>Save workspace settings</button></div>}
        {saved && <p role="status">Workspace settings saved.</p>}
      </form>}
    </section>
  </>;
}
