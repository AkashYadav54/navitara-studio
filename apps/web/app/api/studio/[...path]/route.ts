import { NextRequest, NextResponse } from 'next/server';

const api = process.env.STUDIO_API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4100';
const sessionRoutes = new Set(['auth/login', 'auth/register', 'auth/refresh', 'auth/logout']);
const studioRoutes = new Set(['projects', 'files', 'integrations', 'workspace', 'voice', 'media', 'youtube', 'automation']);
const allowedHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition'];

async function proxy(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const route = path.join('/');
  const session = sessionRoutes.has(route);
  const writing = req.method !== 'GET';
  const host = req.headers.get('host');
  const origin = process.env.STUDIO_WEB_ORIGIN ?? (host ? req.nextUrl.protocol + '//' + host : req.nextUrl.origin);

  if ((!session && route !== 'auth/me' && (!studioRoutes.has(path[0]) || route === 'media/ingest')) || path.some((segment) => !/^[\w.-]+$/.test(segment) || segment === '.' || segment === '..')) {
    return NextResponse.json({ message: 'Unknown studio endpoint' }, { status: 404 });
  }
  if (writing && req.headers.get('origin') !== origin) {
    return NextResponse.json({ message: 'Request origin is not allowed' }, { status: 403 });
  }

  const access = req.cookies.get('studio_access')?.value;
  const refresh = req.cookies.get('studio_refresh')?.value;
  const rotating = route === 'auth/refresh';
  const logout = route === 'auth/logout';
  const headers = new Headers();
  if (access && !session) headers.set('authorization', 'Bearer ' + access);
  const search = new URLSearchParams(req.nextUrl.searchParams);
  const workspace = req.headers.get('x-workspace-id') ?? search.get('workspace');
  if (workspace) headers.set('x-workspace-id', workspace);
  search.delete('workspace');
  search.delete('token');
  const range = req.headers.get('range');
  if (range) headers.set('range', range);
  const uploading = route === 'media/upload' && req.method === 'POST';
  const contentType = req.headers.get('content-type') ?? '';
  if (uploading && (!contentType.startsWith('multipart/form-data;') || Number(req.headers.get('content-length')) > 201 * 1024 * 1024)) {
    return NextResponse.json({ message: 'Choose an image, audio, or video file up to 200 MB.' }, { status: 400 });
  }
  if (writing) headers.set('content-type', uploading ? contentType : 'application/json');

  try {
    const upstream = await fetch(new URL('/' + path.map(encodeURIComponent).join('/') + '?' + search, api), {
      method: req.method,
      headers,
      cache: 'no-store',
      redirect: 'manual',
      signal: req.signal,
      ...(uploading && { duplex: 'half' as const }),
      body: uploading ? req.body : rotating || logout ? JSON.stringify({ refreshToken: refresh ?? '' }) : writing ? (await req.text() || undefined) : undefined,
    });

    if (session) {
      const data = await upstream.json();
      const cookie = { httpOnly: true, sameSite: 'lax' as const, secure: origin.startsWith('https:') };
      if (upstream.ok && !logout) {
        const response = NextResponse.json({ user: data.user, workspaces: data.workspaces }, { headers: { 'cache-control': 'no-store' } });
        response.cookies.set('studio_access', data.accessToken, { ...cookie, path: '/api/studio', maxAge: data.expiresIn });
        response.cookies.set('studio_refresh', data.refreshToken, { ...cookie, path: '/api/studio/auth', maxAge: 14 * 86400 });
        return response;
      }
      const response = NextResponse.json(data, { status: upstream.status, headers: { 'cache-control': 'no-store' } });
      if (logout || (rotating && upstream.status === 401)) {
        response.cookies.set('studio_access', '', { ...cookie, path: '/api/studio', maxAge: 0 });
        response.cookies.set('studio_refresh', '', { ...cookie, path: '/api/studio/auth', maxAge: 0 });
      }
      return response;
    }

    const result = new Headers({ 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
    for (const name of allowedHeaders) {
      const value = upstream.headers.get(name);
      if (value) result.set(name, value);
    }
    if (upstream.headers.get('content-encoding')) result.delete('content-length');
    return new NextResponse(upstream.body, { status: upstream.status, headers: result });
  } catch {
    return NextResponse.json({ message: 'Studio API is unavailable. Check that the API service is running.' }, { status: 502 });
  }
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };





