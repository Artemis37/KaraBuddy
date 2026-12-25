import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createApp } from '../lib/app.js';
import { createMedia } from '../lib/media.js';
import { tempDir, makeAudio, makeVideo, makeSungVideo, makeSungAudio, samplesOf, frequency, level, onset } from './helpers.js';

const fake = [process.execPath, path.join(import.meta.dirname, 'fake-ytdlp.js')];

const fakeSeparator = [process.execPath, path.join(import.meta.dirname, 'fake-separate.js')];

const fakeAligner = [process.execPath, path.join(import.meta.dirname, 'fake-align.js')];

const fakeKey = [process.execPath, path.join(import.meta.dirname, 'fake-key.js')];

const noLyrics = { search: async () => [], get: async () => null };

async function start(t, dataDir, separator = fakeSeparator, lyricsSource = noLyrics, keyFinder = fakeKey) {
  const { local: app } = await createApp({ dataDir, accessFile: path.join(dataDir, '..', 'access.json'), lyricsSource, media: createMedia({ ytdlp: fake, separator, aligner: fakeAligner, keyFinder }) });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  let open = true;
  const stop = () => open && (open = false, app.closeAllConnections(), new Promise((r) => app.close(r)));
  t.after(stop);
  const origin = `http://127.0.0.1:${app.address().port}`;
  const call = async (method, url, body) => {
    const raw = body instanceof Uint8Array;
    const r = await fetch(origin + url, { method, body: raw || !body ? body : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const until = async (fn) => {
    for (let i = 0; i < 300; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); }
    throw new Error('timed out');
  };
  const settled = (id) => until(async () => { const { body } = await call('GET', `/api/songs/${id}`); return body.status !== 'working' && body; });
  const version = (id, want) => until(async () => { const { body } = await call('POST', `/api/songs/${id}/versions`, want); return body.status === 'ready' && body; });
  const add = async (file, name) => (await call('POST', `/api/songs?name=${encodeURIComponent(name)}`, readFileSync(file))).body;
  return { origin, until, call, settled, version, add, stop };
}

test('upload a video, move it up 3 semitones, play and save it', async (t) => {
  const dir = tempDir();
  const app = await start(t, path.join(dir, 'data'));
  const song = await app.settled((await app.add(makeVideo(path.join(dir, 'a.mp4')), 'Trái Tim.mp4')).id);
  assert.equal(song.status, 'ready');
  assert.equal(song.title, 'Trái Tim');
  assert.equal(song.hasVideo, true);
  assert.ok(song.key.tonic >= 0 && song.key.tonic < 12);
  await app.call('PATCH', `/api/songs/${song.id}`, { tonic: 9, mode: 'major' });

  const v = await app.version(song.id, { semitones: 3 });
  const part = await fetch(app.origin + v.url, { headers: { range: 'bytes=0-99' } });
  assert.equal(part.status, 206);
  assert.equal((await part.arrayBuffer()).byteLength, 100);

  const mp3 = await app.version(song.id, { semitones: 3, format: 'mp3' });
  const saved = await fetch(`${app.origin}${mp3.url}?download=1`);
  assert.match(decodeURIComponent(saved.headers.get('content-disposition')), /Trái Tim \(C, \+3\)\.mp3/);
  const file = path.join(dir, 'saved.mp3');
  writeFileSync(file, Buffer.from(await saved.arrayBuffer()));
  assert.ok(Math.abs(frequency(samplesOf(file), 1.5, 3.5) - 523.25) < 2);
});

test('a video song can be played as sound only, in every key, with the same sound', async (t) => {
  const dir = tempDir();
  const data = path.join(dir, 'data');
  const app = await start(t, data);
  const { id } = await app.settled((await app.add(makeVideo(path.join(dir, 'a.mp4')), 'a.mp4')).id);
  const media = createMedia();
  const fetched = async ({ url }) => {
    const file = path.join(dir, `got-${path.basename(url)}`);
    writeFileSync(file, Buffer.from(await (await fetch(app.origin + url)).arrayBuffer()));
    return { file, hasVideo: (await media.probe(file)).hasVideo };
  };
  // Made after the video (0, 3), before it (-2), and with nothing to start from but the song.
  for (const [semitones, order] of [[0, ['play', 'sound']], [3, ['play', 'sound']], [-2, ['sound', 'play']]]) {
    const got = {};
    for (const format of order) got[format] = await fetched(await app.version(id, { semitones, format }));
    assert.deepEqual([got.play.hasVideo, got.sound.hasVideo], [true, false]);
    const [video, sound] = [samplesOf(got.play.file), samplesOf(got.sound.file)];
    assert.ok(Math.abs(onset(video) - onset(sound)) < 0.005, `${semitones}: ${onset(video)} and ${onset(sound)}`);
    assert.ok(Math.abs(frequency(video, 1.5, 3.5) - frequency(sound, 1.5, 3.5)) < 0.5);
  }

  const audio = await app.settled((await app.add(makeAudio(path.join(dir, 'b.mp3')), 'b.mp3')).id);
  const [play, sound] = [await app.version(audio.id, { semitones: 0 }), await app.version(audio.id, { semitones: 0, format: 'sound' })];
  assert.equal(sound.url, play.url, 'a song without video needs no second file');
});

test('saving a video goes on while other keys are tried', async (t) => {
  const dir = tempDir();
  const app = await start(t, path.join(dir, 'data'));
  const { id } = await app.settled((await app.add(makeVideo(path.join(dir, 'a.mp4')), 'a.mp4')).id);
  const [saved, played] = await Promise.all([
    app.version(id, { semitones: 1, format: 'video' }), app.version(id, { semitones: 2, format: 'sound' }),
  ]);
  assert.match(saved.url, /\+1\.mp4$/);
  assert.match(played.url, /\+2\.m4a$/);
});

test('add a song from a YouTube link; a bad link is refused immediately', async (t) => {
  const app = await start(t, path.join(tempDir(), 'data'));
  const { body } = await app.call('POST', '/api/songs/link', { url: 'https://youtu.be/abc123' });
  assert.equal((await app.settled(body.id)).title, 'Trái Tim (Karaoke)');
  const bad = await app.call('POST', '/api/songs/link', { url: 'https://example.com/x' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /YouTube link/);
});

test('a file that is not music ends as a failed song with a reason', async (t) => {
  const dir = tempDir();
  const app = await start(t, path.join(dir, 'data'));
  writeFileSync(path.join(dir, 'x.mp3'), 'junk');
  const song = await app.settled((await app.add(path.join(dir, 'x.mp3'), 'x.mp3')).id);
  assert.equal(song.status, 'failed');
  assert.match(song.error, /can't be read/);
});

test('songs and a corrected key survive a restart, and can be deleted', async (t) => {
  const dir = tempDir();
  const first = await start(t, path.join(dir, 'data'));
  const { id } = await first.settled((await first.add(makeAudio(path.join(dir, 'a.mp3')), 'a.mp3')).id);
  await first.call('PATCH', `/api/songs/${id}`, { tonic: 1, mode: 'major' });
  await first.stop();

  const second = await start(t, path.join(dir, 'data'));
  const songs = (await second.call('GET', '/api/songs')).body;
  assert.deepEqual(songs.map((s) => [s.id, s.key.tonic, s.key.mode]), [[id, 1, 'major']]);
  await second.call('DELETE', `/api/songs/${id}`);
  assert.deepEqual((await second.call('GET', '/api/songs')).body, []);
});

test('a second listener helps to find the key, but never replaces the key you set', async (t) => {
  const dir = tempDir();
  process.env.FAKE_KEY = JSON.stringify({ tonic: 6, mode: 'minor' });
  t.after(() => { delete process.env.FAKE_KEY; });
  const data = path.join(dir, 'data'), file = makeAudio(path.join(dir, 'a.mp3'));
  const app = await start(t, data);
  const song = await app.settled((await app.add(file, 'a.mp3')).id);
  assert.deepEqual([song.key, song.keySource], [{ tonic: 6, mode: 'minor' }, 'unsure']);
  await app.call('PATCH', `/api/songs/${song.id}`, { tonic: 9, mode: 'major' });
  await app.stop();
  const { body } = await (await start(t, data)).call('GET', `/api/songs/${song.id}`);
  assert.deepEqual([body.key, body.keySource], [{ tonic: 9, mode: 'major' }, 'you']);
});

test('asked to listen again, the second listener sets the key, even one you set before', async (t) => {
  const dir = tempDir();
  t.after(() => { delete process.env.FAKE_KEY; });
  const app = await start(t, path.join(dir, 'data'));
  const { id } = await app.settled((await app.add(makeAudio(path.join(dir, 'a.mp3')), 'a.mp3')).id);
  await app.call('PATCH', `/api/songs/${id}`, { tonic: 2, mode: 'major' });
  const again = () => app.call('POST', `/api/songs/${id}/key`);

  const missing = await again();
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /setup-vocals\.bat/);
  assert.deepEqual((await app.call('GET', `/api/songs/${id}`)).body.key, { tonic: 2, mode: 'major' }, 'kept');

  process.env.FAKE_KEY = JSON.stringify({ tonic: 2, mode: 'major' });
  assert.equal((await again()).body.keySource, 'you', 'it agrees with you');

  process.env.FAKE_KEY = JSON.stringify({ tonic: 6, mode: 'minor' });
  const both = await Promise.all([again(), again()]);
  for (const { body } of both) assert.deepEqual([body.key, body.keySource], [{ tonic: 6, mode: 'minor' }, 'unsure']);
  assert.deepEqual((await app.call('GET', `/api/songs/${id}`)).body.key, { tonic: 6, mode: 'minor' });
  assert.equal((await app.call('POST', '/api/songs/nope/key')).status, 404);
});

test('without the second listener, or if it breaks, songs still get a key', async (t) => {
  const dir = tempDir(), file = makeAudio(path.join(dir, 'a.mp3'));
  for (const [i, finder] of [[path.join(dir, 'missing.exe')], [process.execPath, '-e', 'process.exit(1)']].entries()) {
    const app = await start(t, path.join(dir, `data${i}`), undefined, undefined, finder);
    const song = await app.settled((await app.add(file, 'a.mp3')).id);
    assert.equal(song.status, 'ready');
    assert.ok(song.key.tonic >= 0);
  }
});

test('nonsense shifts, unknown songs and escaping paths are refused', async (t) => {
  const dir = tempDir();
  const app = await start(t, path.join(dir, 'data'));
  const { id } = await app.settled((await app.add(makeAudio(path.join(dir, 'a.mp3')), 'a.mp3')).id);
  for (const semitones of [13, 1.5, '3', null]) {
    assert.equal((await app.call('POST', `/api/songs/${id}/versions`, { semitones })).status, 400);
  }
  assert.equal((await app.call('GET', '/api/songs/nope')).status, 404);
  assert.equal((await fetch(`${app.origin}/media/${id}/song.json`)).status, 404);
  assert.equal((await fetch(`${app.origin}/media/${id}/..%2f..%2fpackage.json`)).status, 404);
});

test('the page and every file it loads are there', async (t) => {
  const { origin } = await start(t, path.join(tempDir(), 'data'));
  const text = async (url) => { const r = await fetch(origin + url); assert.equal(r.status, 200, url); return r.text(); };
  const page = await text('/');
  for (const [, url] of page.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    for (const [, from] of (await text(url)).matchAll(/from '(\/[^']+)'/g)) await text(from);
  }
});

test('other websites cannot reach the app', async (t) => {
  const app = await start(t, path.join(tempDir(), 'data'));
  const cross = await fetch(`${app.origin}/api/songs/link`, { method: 'POST', headers: { origin: 'https://evil.test' }, body: '{}' });
  assert.equal(cross.status, 403);
  const status = await new Promise((resolve) => http.get(`${app.origin}/api/songs`, { headers: { host: 'evil.test' } }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(status, 403);
});

test('vocals can be removed, in any key, and the removal is only done once per song', async (t) => {
  const dir = tempDir();
  const log = process.env.FAKE_SEPARATE_LOG = path.join(dir, 'log.txt');
  t.after(() => { delete process.env.FAKE_SEPARATE_LOG; });
  const app = await start(t, path.join(dir, 'data'));
  const { id } = await app.settled((await app.add(makeSungVideo(path.join(dir, 'a.mp4')), 'Song.mp4')).id);
  await app.call('PATCH', `/api/songs/${id}`, { tonic: 9, mode: 'major' });
  const heard = async (want) => {
    const v = await app.version(id, want);
    const file = path.join(dir, path.basename(v.url));
    writeFileSync(file, Buffer.from(await (await fetch(app.origin + v.url)).arrayBuffer()));
    return { file, samples: samplesOf(file) };
  };

  const first = await app.call('POST', `/api/songs/${id}/versions`, { semitones: 0, vocals: false });
  assert.deepEqual([first.body.status, first.body.stage], ['working', 'vocals']);

  const same = await heard({ semitones: 0, vocals: false });
  assert.ok(level(same.samples, 440, 1.5, 3.5) > 0.3, 'music kept');
  assert.ok(level(same.samples, 2000, 1.5, 3.5) < 0.01, 'voice gone');
  assert.equal((await createMedia().probe(same.file)).hasVideo, true);

  const up = await heard({ semitones: 3, vocals: false });
  assert.ok(Math.abs(frequency(up.samples, 1.5, 3.5) - 523.25) < 2);

  const sung = await heard({ semitones: 0 });
  assert.ok(level(sung.samples, 2000, 1.5, 3.5) > 0.05, 'the version with vocals is untouched');

  const mp3 = await app.version(id, { semitones: 3, vocals: false, format: 'mp3' });
  const saved = await fetch(`${app.origin}${mp3.url}?download=1`, { method: 'GET' });
  await saved.arrayBuffer();
  assert.match(decodeURIComponent(saved.headers.get('content-disposition')), /Song \(C, \+3, no vocals\)\.mp3/);
  assert.equal(readFileSync(log, 'utf8'), 'ran\n');
});

test('trying other keys does not restart vocal removal', async (t) => {
  const dir = tempDir();
  const log = process.env.FAKE_SEPARATE_LOG = path.join(dir, 'log.txt');
  t.after(() => { delete process.env.FAKE_SEPARATE_LOG; });
  const app = await start(t, path.join(dir, 'data'));
  const { id } = await app.settled((await app.add(makeSungVideo(path.join(dir, 'a.mp4')), 'Song.mp4')).id);
  for (const semitones of [1, 2, 0]) await app.call('POST', `/api/songs/${id}/versions`, { semitones, vocals: false });
  await app.call('POST', `/api/songs/${id}/versions`, { semitones: 4 });
  await app.version(id, { semitones: 5, vocals: false });
  assert.equal(readFileSync(log, 'utf8'), 'ran\n');
});

test('without the vocal tool, the app says how to set it up and can be asked again', async (t) => {
  const dir = tempDir();
  const app = await start(t, path.join(dir, 'data'), [path.join(dir, 'missing.exe')]);
  const { id } = await app.settled((await app.add(makeAudio(path.join(dir, 'a.mp3')), 'a.mp3')).id);
  const failure = () => app.until(async () => {
    const r = await app.call('POST', `/api/songs/${id}/versions`, { semitones: 0, vocals: false });
    return r.status !== 200 && r;
  });
  assert.match((await failure()).body.error, /setup-vocals\.bat/);
  assert.match((await failure()).body.error, /setup-vocals\.bat/);
  await app.version(id, { semitones: 2 }); // everything else still works
});

/** A pretend lyrics site with one song, timed for a recording that starts 3 seconds earlier. */
function lyricsSite() {
  const starts = [2, 5, 9.5, 12, 16, 21, 23.5, 28, 31];
  const songs = [
    { id: 7, track: 'My Song', artist: 'Singer', duration: 36, synced: true, timed: starts.map((t, i) => `[00:${String(t).padStart(2, '0')}] line ${i + 1}`).join('\n'), plain: '' },
    { id: 8, track: 'My Song (words only)', artist: 'Singer', duration: 36, synced: false, timed: '', plain: 'first\n\nsecond' },
    { id: 9, track: 'Other words', artist: 'Singer', duration: 36, synced: false, timed: '', plain: 'unclear 1\nunclear 2\nthird' },
  ];
  const site = {
    searches: 0, down: false,
    async search(q) {
      site.searches++;
      if (site.down) throw new Error('offline');
      return /my song/i.test(q) ? songs : [];
    },
    get: async (id) => songs.find((s) => s.id === id) ?? null,
  };
  return { site, sung: starts.map((t) => [t + 3, t + 4.6]) };
}

test('lyrics are found by themselves, timed to the singing, and remembered', async (t) => {
  const dir = tempDir();
  const { site, sung } = lyricsSite();
  const app = await start(t, path.join(dir, 'data'), undefined, site);
  const { id } = await app.settled((await app.add(makeSungAudio(path.join(dir, 'a.mp3'), 40, sung), 'Singer - My Song (Karaoke).mp3')).id);
  const url = `/api/songs/${id}/lyrics`;
  const ready = () => app.until(async () => { const { body } = await app.call('GET', url); return body.status !== 'working' && body; });

  const found = await ready();
  assert.deepEqual([found.status, found.track, found.artist, found.lines.length, found.timing], ['ready', 'My Song', 'Singer', 9, 'matched']);
  assert.ok(Math.abs(found.offset - 3) < 0.15, `offset ${found.offset}`);

  assert.equal((await app.call('PATCH', url, { offset: 2.5 })).body.offset, 2.5);
  assert.equal((await app.call('PATCH', url, { offset: 'x' })).status, 400);
  const before = site.searches;
  assert.deepEqual([(await ready()).offset, (await ready()).timing, site.searches], [2.5, 'you', before]);

  assert.deepEqual((await app.call('GET', '/api/lyrics?q=my%20song')).body.map((r) => [r.id, r.timed]), [[7, undefined], [8, undefined], [9, undefined]]);
});

test('only lyrics without times are timed by listening, once', async (t) => {
  const dir = tempDir();
  const log = process.env.FAKE_ALIGN_LOG = path.join(dir, 'log.txt');
  t.after(() => { delete process.env.FAKE_ALIGN_LOG; });
  const listened = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').length - 1 : 0);
  const { site, sung } = lyricsSite();
  const app = await start(t, path.join(dir, 'data'), undefined, site);
  const { id } = await app.settled((await app.add(makeSungAudio(path.join(dir, 'a.mp3'), 40, sung), 'Singer - My Song.mp3')).id);
  const url = `/api/songs/${id}/lyrics`;
  const ready = () => app.until(async () => { const { body } = await app.call('GET', url); return body.status !== 'working' && body; });
  const choose = async (choice) => { await app.call('POST', url, { choice }); return ready(); };

  assert.equal((await ready()).source, 7);
  assert.equal(listened(), 0, 'timed lyrics are used as they are');

  const words = await choose(8);
  assert.deepEqual([words.lines, words.offset, words.timing], [[{ t: 2, text: 'first' }, { t: 6, text: 'second' }], 0, 'heard']);
  await ready();
  assert.equal(listened(), 1);

  const unclear = await choose(9);
  assert.deepEqual([unclear.lines, unclear.plain, unclear.timing], [[], 'unclear 1\nunclear 2\nthird', 'words']);
  await ready();
  assert.equal(listened(), 2, 'not tried again and again');

  // Words saved before KaraBuddy could do this.
  writeFileSync(path.join(dir, 'data', id, 'lyrics.json'), JSON.stringify({ status: 'ready', source: 8, track: 'My Song', artist: 'Singer', lines: [], plain: 'one\ntwo', offset: 0, timing: 'unsure' }));
  assert.deepEqual((await ready()).lines.map((l) => l.text), ['one', 'two']);
});

test('no lyrics, or no internet, is said plainly and can be tried again', async (t) => {
  const dir = tempDir();
  const { site, sung } = lyricsSite();
  const app = await start(t, path.join(dir, 'data'), [path.join(dir, 'missing.exe')], site);
  const file = makeSungAudio(path.join(dir, 'a.mp3'), 40, sung);
  const other = await app.settled((await app.add(file, 'Something Else.mp3')).id);
  const lyrics = (id) => app.until(async () => { const r = await app.call('GET', `/api/songs/${id}/lyrics`); return r.body.status !== 'working' && r; });
  assert.equal((await lyrics(other.id)).body.status, 'none');

  const song = await app.settled((await app.add(file, 'My Song.mp3')).id);
  site.down = true;
  const failed = await lyrics(song.id);
  assert.equal(failed.status, 400);
  assert.match(failed.body.error, /lyrics site/);
  site.down = false;
  const found = (await lyrics(song.id)).body; // works even without the vocal tool, just untimed for this recording
  assert.deepEqual([found.status, found.offset, found.timing], ['ready', 0, 'unsure']);
});

test('quick clicks on timing and key are all saved without colliding', async (t) => {
  const dir = tempDir();
  const { site } = lyricsSite();
  const app = await start(t, path.join(dir, 'data'), [path.join(dir, 'missing.exe')], site);
  const { id } = await app.settled((await app.add(makeAudio(path.join(dir, 'a.mp3')), 'My Song.mp3')).id);
  await app.until(async () => (await app.call('GET', `/api/songs/${id}/lyrics`)).body.status === 'ready');
  const clicks = Array.from({ length: 12 }, (_, i) => [
    app.call('PATCH', `/api/songs/${id}/lyrics`, { offset: i / 2 }),
    app.call('PATCH', `/api/songs/${id}`, { tonic: i, mode: 'major' }),
  ]).flat();
  assert.deepEqual([...new Set((await Promise.all(clicks)).map((r) => r.status))], [200]);
  assert.equal((await app.call('GET', `/api/songs/${id}/lyrics`)).body.timing, 'you');
});

test('the sound diagram shows where the song is quiet and loud', async (t) => {
  const dir = tempDir();
  const app = await start(t, path.join(dir, 'data'));
  const { id } = await app.settled((await app.add(makeVideo(path.join(dir, 'a.mp4')), 'a.mp4')).id); // 1 s of silence, then 3 s of sound
  const [first, again] = await Promise.all([1, 2].map(() => app.call('GET', `/api/songs/${id}/wave`)));
  assert.equal(first.status, 200);
  assert.deepEqual(again.body, first.body);
  const { peaks } = first.body;
  const part = (from, to) => peaks.slice(Math.ceil((from / 4) * peaks.length), Math.floor((to / 4) * peaks.length));
  assert.ok(peaks.length >= 500);
  assert.ok(Math.max(...part(0, 0.9)) < 0.05, 'silence is flat');
  assert.ok(Math.min(...part(1.1, 3.8)) > 0.8, 'sound fills the height, however quiet the recording is');
  assert.ok(peaks.every((p) => p >= 0 && p <= 1));
  assert.equal((await app.call('GET', '/api/songs/nope/wave')).status, 404);
});
