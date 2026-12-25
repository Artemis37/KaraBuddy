import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { createMedia } from '../lib/media.js';
import { tempDir, ffmpeg, makeAudio, makeVideo, samplesOf, frequency, onset } from './helpers.js';

const media = createMedia();

test('shifting changes the pitch but not the length or timing', async (t) => {
  const dir = tempDir();
  const base = await media.prepare(makeAudio(path.join(dir, 'in.mp3')), dir);
  for (const [semitones, hz] of [[-5, 329.63], [3, 523.25], [12, 880]]) {
    const out = path.join(dir, `s${semitones}.m4a`);
    await media.shift({ input: base.file, output: out, semitones, hasVideo: false });
    const s = samplesOf(out);
    assert.ok(Math.abs(frequency(s, 1.5, 3.5) - hz) < hz * 0.003, `${semitones}: ${frequency(s, 1.5, 3.5)} Hz`);
    assert.ok(Math.abs(s.length / 44100 - 4) < 0.1, `length ${s.length / 44100}`);
    assert.ok(Math.abs(onset(s) - onset(samplesOf(base.file))) < 0.04, `${semitones}: onset ${onset(s)}`);
  }
});

test('a video keeps its picture', async (t) => {
  const dir = tempDir();
  const base = await media.prepare(makeVideo(path.join(dir, 'in.mp4')), dir);
  assert.equal(base.hasVideo, true);
  const out = path.join(dir, 'up.mp4');
  await media.shift({ input: base.file, output: out, semitones: 2, hasVideo: true });
  assert.equal((await media.probe(out)).hasVideo, true);
});

test('cover art on an MP3 is not mistaken for a video', async (t) => {
  const dir = tempDir();
  const plain = makeAudio(path.join(dir, 'plain.mp3'));
  const cover = path.join(dir, 'cover.png');
  ffmpeg('-f', 'lavfi', '-i', 'color=red:s=64x64', '-frames:v', '1', cover);
  const tagged = path.join(dir, 'tagged.mp3');
  ffmpeg('-i', plain, '-i', cover, '-map', '0:a', '-map', '1:v', '-c:a', 'copy', '-c:v', 'copy', '-disposition:v', 'attached_pic', tagged);
  assert.equal((await media.prepare(tagged, dir)).hasVideo, false);
});

test('files without usable sound are refused in plain words', async (t) => {
  const dir = tempDir();
  const junk = path.join(dir, 'junk.mp3');
  writeFileSync(junk, 'not audio at all');
  await assert.rejects(media.prepare(junk, dir), /can't be read/i);
  const mute = path.join(dir, 'mute.mp4');
  ffmpeg('-f', 'lavfi', '-i', 'testsrc=s=160x90:d=1', '-pix_fmt', 'yuv420p', mute);
  await assert.rejects(media.prepare(mute, dir), /no sound/i);
});

test('only YouTube links are accepted', async (t) => {
  const dir = tempDir();
  for (const bad of ['https://example.com/watch?v=x', 'https://youtube.com.evil.test/x', 'file:///c:/a.mp3', '--exec calc', '']) {
    await assert.rejects(media.download(bad, dir), /YouTube link/);
  }
});

test('a YouTube download returns the file and its title', async (t) => {
  const dir = tempDir();
  const stub = createMedia({ ytdlp: [process.execPath, path.join(import.meta.dirname, 'fake-ytdlp.js')] });
  const seen = [];
  const got = await stub.download('https://youtu.be/abc123', dir, { onProgress: (p) => seen.push(p) });
  assert.equal(got.title, 'Trái Tim (Karaoke)');
  assert.equal((await media.probe(got.file)).hasVideo, true);
  assert.ok(seen.includes(0.5));
  await assert.rejects(stub.download('https://youtu.be/unavailable', dir), /Video unavailable/);
});

test('a download that YouTube refuses is tried again, but not forever', async () => {
  const stub = createMedia({ ytdlp: [process.execPath, path.join(import.meta.dirname, 'fake-ytdlp.js')], retryPause: 1 });
  const tries = (dir) => readFileSync(path.join(dir, 'tries.txt'), 'utf8').length;
  const dir = tempDir();
  assert.equal((await stub.download('https://youtu.be/refused3', dir)).title, 'Trái Tim (Karaoke)');
  assert.equal(tries(dir), 4);
  const never = tempDir();
  await assert.rejects(stub.download('https://youtu.be/refused99', never), /YouTube refused.*winget upgrade yt-dlp/);
  assert.equal(tries(never), 6);
});
