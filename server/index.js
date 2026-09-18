import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSocialPreviewResponse } from '../functions/_lib/socialPreview.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DIST = join(ROOT, 'dist');
const INDEX_HTML = join(DIST, 'index.html');

if (!existsSync(DIST)) {
  console.error(`[server] dist/ introuvable (${DIST}). Lance "npm run build" avant "npm start".`);
  process.exit(1);
}

const app = new Hono();

app.use('/*', async (c, next) => {
  await next();
  if (c.res.headers.has('cache-control')) return;
  const path = new URL(c.req.url).pathname;
  const isAssetHit = path.startsWith('/assets/') && c.res.status === 200;
  if (isAssetHit) {
    c.header('Cache-Control', 'public, max-age=31536000, immutable');
  } else {
    c.header('Cache-Control', 'no-cache, must-revalidate');
  }
});

app.get('/health', (c) => c.json({ ok: true, runtime: 'node', app: 'movix-hono' }));

const TMDB_API_BASE = 'https://api.themoviedb.org/3';
const TMDB_API_KEY = process.env.TMDB_API_KEY || '';

app.get('/api/motn/:type/:id', async (c) => {
  const type = c.req.param('type');
  const id = c.req.param('id');
  const country = c.req.query('country') || 'fr';
  if (type !== 'movie' && type !== 'tv') {
    return c.json({ error: 'invalid type' }, 400);
  }
  if (!TMDB_API_KEY) {
    return c.json({ error: 'TMDB_API_KEY is not configured' }, 503);
  }
  try {
    const url = new URL(
      `${TMDB_API_BASE}/${type}/${encodeURIComponent(id)}`,
    );
    url.searchParams.set('api_key', TMDB_API_KEY);
    url.searchParams.set('language', c.req.query('language') || 'fr-FR');
    const response = await fetch(url);
    return c.json(await response.json(), response.status);
  } catch (error) {
    console.error('[server] TMDB proxy failed:', error);
    return c.json({ error: 'Streaming availability temporarily unavailable' }, 502);
  }
});

const WATCHMODE_API_KEY = process.env.WATCHMODE_API_KEY || '';
const WATCHMODE_API_BASE = 'https://api.watchmode.com/v1';

app.get('/api/watchmode/:type/:id', async (c) => {
  const type = c.req.param('type');
  const id = c.req.param('id');
  const region = (c.req.query('region') || '').toUpperCase();

  if (type !== 'movie' && type !== 'tv') {
    return c.json({ error: 'invalid type' }, 400);
  }
  if (!WATCHMODE_API_KEY) {
    return c.json({ error: 'WATCHMODE_API_KEY is not configured' }, 503);
  }

  try {
    let imdbId = /^tt\d+$/.test(id) ? id : null;

    if (!imdbId) {
      if (!TMDB_API_KEY) {
        return c.json({ error: 'TMDB_API_KEY is not configured' }, 503);
      }
      const tmdbPath = type === 'tv'
        ? `tv/${encodeURIComponent(id)}/external_ids`
        : `movie/${encodeURIComponent(id)}`;
      const tmdbUrl = new URL(`${TMDB_API_BASE}/${tmdbPath}`);
      tmdbUrl.searchParams.set('api_key', TMDB_API_KEY);
      const tmdbResponse = await fetch(tmdbUrl);
      if (!tmdbResponse.ok) {
        return c.json({ error: 'Title not found' }, 404);
      }
      const tmdbData = await tmdbResponse.json();
      imdbId = tmdbData.imdb_id || null;
      if (!imdbId) {
        return c.json({ error: 'No IMDb id for this title' }, 404);
      }
    }

    const wmUrl = new URL(`${WATCHMODE_API_BASE}/title/${encodeURIComponent(imdbId)}/sources/`);
    wmUrl.searchParams.set('apiKey', WATCHMODE_API_KEY);
    const wmResponse = await fetch(wmUrl);
    if (!wmResponse.ok) {
      return c.json({ error: 'Watchmode request failed' }, wmResponse.status === 404 ? 404 : 502);
    }
    const sources = await wmResponse.json();
    const filtered = Array.isArray(sources) && region
      ? sources.filter((source) => String(source.region || '').toUpperCase() === region)
      : sources;

    return c.json(filtered, 200, { 'Cache-Control': 'public, max-age=3600' });
  } catch (error) {
    console.error('[server] Watchmode proxy failed:', error);
    return c.json({ error: 'Streaming availability temporarily unavailable' }, 502);
  }
});

const API_UPSTREAM = (process.env.API_UPSTREAM || 'http://api:25565').replace(/\/+$/, '');

app.all('/api/*', async (c) => {
  const requestUrl = new URL(c.req.url);
  const upstreamUrl = `${API_UPSTREAM}${requestUrl.pathname}${requestUrl.search}`;
  const method = c.req.method.toUpperCase();
  const headers = new Headers(c.req.raw.headers);

  headers.delete('host');
  headers.delete('connection');
  headers.delete('content-length');

  try {
    const response = await fetch(upstreamUrl, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : await c.req.arrayBuffer(),
      redirect: 'manual',
    });

    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete('connection');
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
    responseHeaders.delete('transfer-encoding');

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    console.error(`[server] API proxy failed for ${requestUrl.pathname}:`, error);
    return c.json({ error: 'API temporarily unavailable' }, 502);
  }
});

const toCloudflareCtx = (c) => ({
  request: new Request(c.req.url, { method: c.req.method, headers: c.req.raw.headers }),
  env: process.env,
  next: async () => {
    const html = await readFile(INDEX_HTML, 'utf8');
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  },
});

const socialPreviewHandler = async (c) => {
  const res = await buildSocialPreviewResponse(toCloudflareCtx(c));
  return res;
};

app.get('/movie/:id', socialPreviewHandler);
app.get('/tv/:id', socialPreviewHandler);

app.use('/*', serveStatic({ root: './dist' }));

app.get('*', async (c) => {
  const path = new URL(c.req.url).pathname;
  if (/\.[^/]+$/.test(path)) {
    return c.text('Not Found', 404);
  }
  const html = await readFile(INDEX_HTML, 'utf8');
  return c.html(html);
});

const port = Number(process.env.PORT) || 3001;
serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`[server] GFlyStreamTV Hono → http://0.0.0.0:${info.port}`);
});
