export type Session = { user: { name: string }; workspaces: { id: string; name: string; role: string }[] };

const endpoint = '/api/studio/';
export const media = (path: string, workspace: string) => endpoint + path + '?workspace=' + encodeURIComponent(workspace);

export class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function request<T>(path: string, workspace = '', method = 'GET', data?: unknown, retry = true): Promise<T> {
  const res = await fetch(endpoint + path, {
    method,
    headers: { ...(workspace ? { 'x-workspace-id': workspace } : {}), ...(data !== undefined && !(data instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
    body: data instanceof FormData ? data : JSON.stringify(data),
    cache: 'no-store',
  });
  if (res.status === 401 && retry && (!path.startsWith('auth/') || path === 'auth/me')) {
    await restoreSession();
    return request<T>(path, workspace, method, data, false);
  }
  const result = await res.json();
  if (!res.ok) throw new RequestError(result.message?.join?.(', ') ?? result.message ?? 'Request failed', res.status);
  return result as T;
}

let refreshing: Promise<Session> | undefined;
export function restoreSession() {
  if (!refreshing) {
    const rotate = () => request<Session>('auth/refresh', '', 'POST');
    async function rotateWithLock() {
      return navigator.locks ? await navigator.locks.request('navitara-session', rotate) : await rotate();
    }
    refreshing = rotateWithLock().finally(() => { refreshing = undefined; });
  }
  return refreshing;
}
