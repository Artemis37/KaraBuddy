// The web servers: pages, the song API, and media streaming. There are two entrances, on separate
// ports: `local` for this computer, and `online` for the internet, which always needs the password.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { openAccess } from './access.js';
import { openLibrary } from './library.js';
import { lrclib } from './lrclib.js';
import { UserError } from './media.js';

const ROOT = path.join(import.meta.dirname, '..');
const PAGES = {
  '/': 'public/index.html',
  '/app.js': 'public/app.js',
  '/home.js': 'public/home.js',
  '/find.js': 'public/find.js',
  '/style.css': 'public/style.css',
  '/icon.svg': 'public/icon.svg',
  '/music.js': 'lib/music.js',
};
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg',
};
const LOGIN_PAGES = { '/login': 'public/login.html', '/style.css': 'public/style.css', '/icon.svg': 'public/icon.svg' };
const COOKIE = 'karabuddy';
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

export async function createApp({ dataDir, accessFile, media, lyricsSource = lrclib }) {
  const library = await openLibrary(dataDir, media, lyricsSource);
  const access = await openAccess(accessFile);

  async function local(req, res) {
    const url = new URL(req.url, 'http://localhost');
    // There is no login here, so only pages this app served itself may talk to it.
    const host = req.headers.host ?? '';
    const sameSite = !req.headers.origin || req.headers.origin === `http://${host}`;
    if (!LOCAL.has(host.replace(/:\d+$/, '')) || !sameSite) return json(res, 403, { error: 'Not allowed.' });

    if (url.pathname === '/api/access') {
      if (req.method === 'POST') await access.setPassword((await body(req)).password);
      return json(res, 200, { passwordSet: access.isSet() });
    }
    return song(req, res, url);
  }

  async function online(req, res) {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-robots-tag', 'noindex');
    const from = req.headers['sec-fetch-site'];
    const opening = req.method === 'GET' && ['/', '/login'].includes(url.pathname); // following a link is fine
    if (from && !['same-origin', 'none'].includes(from) && !opening) return json(res, 403, { error: 'Not allowed.' });

    if (url.pathname === '/login' && req.method === 'POST') {
      const { token, maxAge, wait } = await access.signIn(new URLSearchParams(await text(req)).get('password'));
      if (token) res.setHeader('set-cookie', `${COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`);
      return redirect(res, token ? '/' : wait ? '/login?wait' : '/login?wrong');
    }
    if (req.method === 'GET' && LOGIN_PAGES[url.pathname]) return sendFile(req, res, path.join(ROOT, LOGIN_PAGES[url.pathname]));

    const cookie = req.headers.cookie?.split('; ').find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    if (!access.isSignedIn(cookie)) {
      if (req.method === 'GET' && url.pathname === '/') return redirect(res, '/login');
      res.setHeader('connection', 'close'); // don't wait for an upload that won't be used
      return json(res, 401, { error: 'Please sign in.' });
    }
    return song(req, res, url);
  }

  /** Everything both entrances share. */
  async function song(req, res, url) {
    const at = `${req.method} ${url.pathname}`;
    if (req.method === 'GET' && PAGES[url.pathname]) return sendFile(req, res, path.join(ROOT, PAGES[url.pathname]));
    if (at === 'GET /api/songs') return json(res, 200, library.list());
    if (at === 'POST /api/songs') return json(res, 201, await library.addUpload(url.searchParams.get('name') ?? '', req));
    if (at === 'POST /api/songs/link') return json(res, 201, await library.addLink((await body(req)).url));

    let m = /^\/api\/songs\/([\w-]+)$/.exec(url.pathname);
    if (m && req.method === 'GET') return json(res, 200, library.get(m[1]));
    if (m && req.method === 'PATCH') return json(res, 200, await library.setKey(m[1], await body(req)));
    if (m && req.method === 'DELETE') return json(res, 200, { removed: (await library.remove(m[1]), true) });

    m = /^\/api\/songs\/([\w-]+)\/key$/.exec(url.pathname);
    if (m && req.method === 'POST') return json(res, 200, await library.findKeyAgain(m[1]));

    m = /^\/api\/songs\/([\w-]+)\/versions$/.exec(url.pathname);
    if (m && req.method === 'POST') return json(res, 200, await library.version(m[1], await body(req)));

    m = /^\/api\/songs\/([\w-]+)\/wave$/.exec(url.pathname);
    if (m && req.method === 'GET') return json(res, 200, await library.wave(m[1]));

    m = /^\/api\/songs\/([\w-]+)\/lyrics$/.exec(url.pathname);
    if (m && req.method === 'GET') return json(res, 200, await library.lyrics(m[1]));
    if (m && req.method === 'POST') return json(res, 200, await library.chooseLyrics(m[1], (await body(req)).choice));
    if (m && req.method === 'PATCH') return json(res, 200, await library.moveLyrics(m[1], (await body(req)).offset));
    if (at === 'GET /api/lyrics') return json(res, 200, await library.searchLyrics(url.searchParams.get('q') ?? ''));

    m = /^\/media\/([\w-]+)\/([\w+.-]+)$/.exec(url.pathname);
    const file = m && req.method === 'GET' && await library.mediaFile(m[1], m[2]);
    if (file) return sendFile(req, res, file.path, url.searchParams.has('download') && file.name);

    json(res, 404, { error: 'Not found.' });
  }

  const serve = (route) => http.createServer({ requestTimeout: 2 * 60 * 60 * 1000 }, (req, res) => {
    route(req, res).catch((e) => {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (e instanceof UserError) return json(res, e.status ?? 400, { error: e.message });
      console.error(e);
      json(res, 500, { error: 'Something went wrong.' });
    });
  });
  return { local: serve(local), online: serve(online) };
}

function redirect(res, location) {
  res.writeHead(303, { location, 'cache-control': 'no-store' });
  res.end();
}

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function text(req) {
  let all = '';
  for await (const chunk of req) {
    all += chunk;
    if (all.length > 10_000) throw new UserError('That request is too long.');
  }
  return all;
}

async function body(req) {
  try {
    const value = JSON.parse(await text(req));
    if (value && typeof value === 'object') return value;
  } catch (e) {
    if (e instanceof UserError) throw e;
  }
  throw new UserError('That request could not be understood.');
}

/** Supports byte ranges, which browsers need for seeking. */
async function sendFile(req, res, file, downloadName) {
  const { size } = await stat(file);
  const headers = { 'content-type': TYPES[path.extname(file)], 'accept-ranges': 'bytes', 'cache-control': 'no-cache' };
  if (downloadName) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(downloadName).replace(/['()]/g, escape)}`;
  let start = 0, end = size - 1, status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
    if (start > end) {
      res.writeHead(416, { 'content-range': `bytes */${size}` });
      return res.end();
    }
    status = 206;
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['content-length'] = end - start + 1;
  res.writeHead(status, headers);
  const stream = createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
