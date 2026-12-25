import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const made = [];
// Cleaned up at exit, once every server and ffmpeg process a test started has stopped.
process.on('exit', () => made.forEach((dir) => {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp folder */ }
}));

export function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'karabuddy-'));
  made.push(dir);
  return dir;
}

export function ffmpeg(...args) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { maxBuffer: 1e9 });
  if (r.status !== 0) throw new Error(String(r.stderr));
  return r.stdout;
}

/** One second of silence, then a steady A (440 Hz) until `seconds`. */
const beep = (seconds) => ['-f', 'lavfi', '-i', `aevalsrc='if(gte(t,1),0.4*sin(2*PI*440*t),0)':s=44100:d=${seconds}`];

export const makeAudio = (file, seconds = 4) => (ffmpeg(...beep(seconds), file), file);

export const makeVideo = (file, seconds = 4) => (ffmpeg(
  '-f', 'lavfi', '-i', `testsrc=s=160x90:r=25:d=${seconds}`, ...beep(seconds),
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file), file);

export function samplesOf(file) {
  const b = ffmpeg('-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '44100', '-f', 'f32le', '-');
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

/** Frequency of a clean tone, from upward zero crossings between two times. */
export function frequency(samples, from, to) {
  let first = -1, last = -1, n = 0;
  for (let i = Math.floor(from * 44100) + 1; i < to * 44100; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) { if (first < 0) first = i; last = i; n++; }
  }
  return ((n - 1) * 44100) / (last - first);
}

export const onset = (samples) => samples.findIndex((v) => Math.abs(v) > 0.1) / 44100;

/** Like makeVideo, plus a 2 kHz tone playing the part of the singer. */
export const makeSungVideo = (file, seconds = 4) => (ffmpeg(
  '-f', 'lavfi', '-i', `testsrc=s=160x90:r=25:d=${seconds}`, ...beep(seconds),
  '-f', 'lavfi', '-i', `sine=f=2000:r=44100:d=${seconds}`,
  '-filter_complex', '[1:a][2:a]amix=normalize=0[a]', '-map', '0:v', '-map', '[a]',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', file), file);

/** Steady 440 Hz music with a 2 kHz "voice" that is heard only during the given [from, to] seconds. */
export const makeSungAudio = (file, seconds, sung) => (ffmpeg(
  '-f', 'lavfi', '-i', `aevalsrc='0.3*sin(2*PI*440*t)+0.3*sin(2*PI*2000*t)*(${sung.map(([a, b]) => `between(t,${a},${b})`).join('+')})':s=44100:d=${seconds}`, file), file);

/** How strongly one frequency sounds between two times (0..1). */
export function level(samples, hz, from, to) {
  let a = 0, b = 0;
  const start = Math.floor(from * 44100), n = Math.floor((to - from) * 44100);
  for (let i = 0; i < n; i++) {
    const w = (2 * Math.PI * hz * i) / 44100;
    a += samples[start + i] * Math.cos(w);
    b += samples[start + i] * Math.sin(w);
  }
  return (2 * Math.hypot(a, b)) / n;
}
