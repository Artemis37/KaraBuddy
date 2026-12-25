// The entrance used by visitors from the internet.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createApp } from '../lib/app.js';
import { createMedia } from '../lib/media.js';
import { tempDir } from './helpers.js';

const PASSWORD = 'only-for-this-test';

async function start(t, dir = tempDir()) {
  const servers = await createApp({ dataDir: path.join(dir, 'data'), accessFile: path.join(dir, 'access.json'), media: createMedia() });
  const at = {};
  for (const [name, server] of Object.entries(servers)) {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    at[name] = `http://127.0.0.1:${server.address().port}`;
    t.after(() => { server.closeAllConnections(); server.close(); });
  }
  const setPassword = (password, where = at.local) => fetch(`${where}/api/access`, { method: 'POST', body: JSON.stringify({ password }) });
  const login = (password) => fetch(`${at.online}/login`, { method: 'POST', body: new URLSearchParams({ password }), redirect: 'manual' });
  const cookieFrom = (res) => res.headers.get('set-cookie')?.split(';')[0];
  const songs = (cookie, headers = {}) => fetch(`${at.online}/api/songs`, { headers: { ...(cookie && { cookie }), ...headers } });
  return { ...at, dir, setPassword, login, cookieFrom, songs };
}

test('nobody gets in from the internet until a password is set', async (t) => {
  const app = await start(t);
  assert.equal((await app.songs()).status, 401);
  assert.equal((await app.login('')).headers.get('set-cookie'), null);
  assert.equal((await fetch(`${app.local}/api/songs`)).status, 200);
});

test('visitors need the password; the right one lets them in', async (t) => {
  const app = await start(t);
  assert.equal((await app.setPassword(PASSWORD)).status, 200);

  const front = await fetch(`${app.online}/`, { redirect: 'manual' });
  assert.deepEqual([front.status, front.headers.get('location')], [303, '/login']);
  assert.equal((await fetch(`${app.online}/login`)).status, 200);
  for (const [method, url] of [['GET', '/api/songs'], ['POST', '/api/songs?name=x'], ['POST', '/api/songs/link'], ['DELETE', '/api/songs/x'], ['GET', '/media/x/base.mp4'], ['GET', '/app.js'], ['GET', '/home.js']]) {
    assert.equal((await fetch(app.online + url, { method })).status, 401, `${method} ${url}`);
  }

  const wrong = await app.login('not the password');
  assert.equal(app.cookieFrom(wrong), undefined);
  const right = await app.login(PASSWORD);
  assert.match(right.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
  assert.equal((await app.songs(app.cookieFrom(right))).status, 200);
});

test('pretending to be a local or trusted visitor does not help', async (t) => {
  const app = await start(t);
  await app.setPassword(PASSWORD);
  const status = (headers) => new Promise((resolve) => http.get(`${app.online}/api/songs`, { headers }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(await status({ host: 'localhost' }), 401);
  assert.equal(await status({ host: '127.0.0.1', 'x-forwarded-for': '127.0.0.1', 'tailscale-user-login': 'owner@example.com' }), 401);
  assert.equal((await app.songs('karabuddy=9999999999999.AAAA')).status, 401);
  assert.equal((await app.songs('karabuddy=')).status, 401);
});

test('the password can only be set on this computer, and changing it signs everyone out', async (t) => {
  const app = await start(t);
  await app.setPassword(PASSWORD);
  const cookie = app.cookieFrom(await app.login(PASSWORD));
  const tried = await fetch(`${app.online}/api/access`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ password: 'taken-over-by-visitor' }) });
  assert.equal(tried.status, 404);
  assert.equal((await app.setPassword('short')).status, 400);
  assert.equal((await app.songs(cookie)).status, 200);
  await app.setPassword('another-good-password');
  assert.equal((await app.songs(cookie)).status, 401);
});

test('the password survives a restart but is never stored readable', async (t) => {
  const first = await start(t);
  await first.setPassword(PASSWORD);
  const cookie = first.cookieFrom(await first.login(PASSWORD));
  assert.ok(!readFileSync(path.join(first.dir, 'access.json'), 'utf8').includes(PASSWORD));
  const second = await start(t, first.dir);
  assert.equal((await second.songs(cookie)).status, 200);
});

test('guessing is cut off, without signing out people already in', async (t) => {
  const app = await start(t);
  await app.setPassword(PASSWORD);
  const cookie = app.cookieFrom(await app.login(PASSWORD));
  await Promise.all(Array.from({ length: 25 }, (_, i) => app.login(`guess number ${i}`)));
  const late = await app.login(PASSWORD);
  assert.equal(app.cookieFrom(late), undefined);
  assert.equal(late.headers.get('location'), '/login?wait');
  assert.equal((await app.songs(cookie)).status, 200);
});

test('another website cannot act through a signed-in visitor', async (t) => {
  const app = await start(t);
  await app.setPassword(PASSWORD);
  const cookie = app.cookieFrom(await app.login(PASSWORD));
  assert.equal((await app.songs(cookie, { 'sec-fetch-site': 'cross-site' })).status, 403);
});
