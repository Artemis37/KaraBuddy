// Everything that touches ffmpeg and yt-dlp.
import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pitchRatio } from './music.js';

export const ANALYSIS_RATE = 11025;
const MAX_MINUTES = 30;
const DOWNLOAD_TRIES = 6;
const VOCAL_TOOL = path.join(import.meta.dirname, '..', 'vocal-tool');
const PYTHON = path.join(VOCAL_TOOL, 'env', 'Scripts', 'python.exe');
// Everything was downloaded at setup, so these work without internet.
const toolEnv = () => ({ ...process.env, HF_HOME: path.join(VOCAL_TOOL, 'models'), TORCH_HOME: path.join(VOCAL_TOOL, 'models'), HF_HUB_OFFLINE: '1', PYTHONUTF8: '1' });
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);

/** An error whose message is meant for the person using the app. */
export class UserError extends Error {}
class MissingProgram extends UserError {}
const isRefusal = (e) => /ERROR:.*HTTP Error 403/.test(e.message);

export function createMedia({
  ffmpeg = ['ffmpeg'], ffprobe = ['ffprobe'], ytdlp = ['yt-dlp'],
  separator = [PYTHON, path.join(import.meta.dirname, 'separate.py')],
  aligner = [PYTHON, path.join(import.meta.dirname, 'align.py')],
  keyFinder = [PYTHON, path.join(import.meta.dirname, 'key.py')],
  retryPause = 1000,
} = {}) {
  const runFfmpeg = (args, { seconds, onProgress, signal } = {}) =>
    run(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-progress', 'pipe:1', ...args], {
      signal,
      onLine(line) {
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m && seconds) onProgress?.(Math.min(1, m[1] / 1e6 / seconds));
      },
    });

  async function probe(file) {
    let info;
    try {
      info = JSON.parse(await run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
    } catch (e) {
      if (e instanceof UserError) throw e;
      throw new UserError("This file can't be read as audio or video.");
    }
    const audio = info.streams.find((s) => s.codec_type === 'audio');
    const video = info.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
    return {
      hasAudio: !!audio, hasVideo: !!video,
      audioCodec: audio?.codec_name, videoCodec: video?.codec_name, videoIndex: video?.index,
      pixelFormat: video?.pix_fmt,
      duration: Number(info.format?.duration) || 0,
    };
  }

  /** Turn any input into one browser-playable file that later shifts start from. */
  async function prepare(input, dir, options = {}) {
    const p = await probe(input);
    if (!p.hasAudio) throw new UserError('This file has no sound in it.');
    const file = path.join(dir, p.hasVideo ? 'base.mp4' : 'base.m4a');
    const playable = p.videoCodec === 'h264' && p.pixelFormat === 'yuv420p';
    const video = !p.hasVideo ? ['-vn'] : playable
      ? ['-map', `0:${p.videoIndex}`, '-c:v', 'copy']
      : ['-map', `0:${p.videoIndex}`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2'];
    const audio = p.audioCodec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '256k'];
    await runFfmpeg(['-i', input, ...video, '-map', '0:a:0', ...audio, '-movflags', '+faststart', file], { ...options, seconds: p.duration });
    return { file, hasVideo: p.hasVideo, duration: p.duration };
  }

  /**
   * Write a copy of `input` in another key. The output extension picks the format.
   * `audio` optionally replaces the sound, e.g. with a version without vocals.
   */
  async function shift({ input, audio, output, semitones, style = 'punchy', hasVideo, title, seconds, onProgress, signal }) {
    const mp3 = output.endsWith('.mp3');
    const picture = hasVideo && !mp3;
    // Rubber Band restarts the sound at drum hits, which keeps drums sharp but disturbs held notes.
    // Measured on real music: "mixed" keeps drums as sharp as the default with better tuning;
    // "smooth" never restarts, so notes are the most accurate but drums get softer.
    const filter = semitones
      ? ['-af', `rubberband=pitch=${pitchRatio(semitones)}:pitchq=quality:transients=${style === 'smooth' ? 'smooth' : 'mixed'}:channels=together`] : [];
    await runFfmpeg([
      ...(picture || !audio ? ['-i', input] : []), ...(audio ? ['-i', audio] : []),
      ...(picture ? ['-map', '0:v:0', '-c:v', 'copy'] : ['-vn']),
      '-map', picture && audio ? '1:a:0' : '0:a:0', ...filter,
      ...(mp3 ? ['-c:a', 'libmp3lame', '-b:a', '320k'] : ['-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart']),
      ...(title ? ['-metadata', `title=${title}`] : []),
      output,
    ], { seconds, onProgress, signal });
  }

  /** Put finished sound in a new file as it is, alone or with the picture of `video`. */
  async function repack({ sound, video, output, title }) {
    await runFfmpeg([
      '-i', sound, ...(video ? ['-i', video, '-map', '1:v:0'] : ['-vn']), '-map', '0:a:0', '-c', 'copy',
      ...(title ? ['-metadata', `title=${title}`] : []), '-movflags', '+faststart', output,
    ]);
  }

  /** Mono samples for analysis, starting exactly where the file starts. */
  async function samples(file) {
    const b = await run(ffmpeg, ['-v', 'error', '-nostdin', '-i', file, '-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', String(ANALYSIS_RATE), '-f', 'f32le', '-'], { binary: true });
    return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - (b.length % 4)));
  }

  /** Write the music without the singer to `output` (.flac). */
  async function removeVocals({ input, output, onProgress, signal }) {
    try {
      await run(separator, [input, output, ffmpeg[0]], {
        signal,
        env: toolEnv(),
        onLine(line) {
          const p = /^PROGRESS ([\d.]+)/.exec(line);
          if (p) onProgress?.(Number(p[1]));
        },
      });
    } catch (e) {
      if (e instanceof MissingProgram) throw new UserError('Vocal removal is not set up yet. Run setup-vocals.bat in the KaraBuddy folder, then try again.');
      if (/out of memory/i.test(e.message)) throw new UserError('The graphics card ran out of memory. Close games or other heavy programs, then try again.');
      throw e;
    }
  }

  /** When each line is sung. `music` is the song without its singer. Answers like lib/align.py. */
  async function hearLines({ song, music, lines }) {
    return JSON.parse(await run(aligner, [song, music, ffmpeg[0]], { env: toolEnv(), input: JSON.stringify(lines) }));
  }

  /** A second opinion on the key, or null without one. Songs do fine without it, so it never fails. */
  async function hearKey(file, { signal } = {}) {
    try {
      return JSON.parse(await run(keyFinder, [file, ffmpeg[0]], { env: toolEnv(), signal }));
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (!(e instanceof MissingProgram)) console.error(e);
      return null;
    }
  }

  async function download(link, dir, { onProgress, signal } = {}) {
    const url = youtubeUrl(link);
    let title = 'YouTube song';
    const attempt = () => run(ytdlp, [
      '--no-playlist', '--newline', '--progress', '--no-simulate',
      '--match-filters', `!is_live & duration<=${MAX_MINUTES * 60}`,
      '-f', 'bv*[vcodec^=avc1][height<=720]+ba[ext=m4a]/b[ext=mp4]/bv*[height<=720]+ba/b',
      '--merge-output-format', 'mp4',
      '--progress-template', 'download:PROGRESS %(progress._percent_str)s',
      '--print', 'after_move:TITLE %(title)j',
      '-o', path.join(dir, 'source.%(ext)s'),
      '--', url,
    ], {
      signal,
      onLine(line) {
        const p = /^PROGRESS\s+([\d.]+)%/.exec(line);
        if (p) onProgress?.(p[1] / 100);
        if (line.startsWith('TITLE ')) title = JSON.parse(line.slice(6));
      },
    });
    try {
      for (let tries = 1; ; tries++) {
        try {
          await attempt();
          break;
        } catch (e) {
          // YouTube turns away some download links at random. A new try gets new links.
          if (!isRefusal(e) || tries === DOWNLOAD_TRIES) throw e;
          await sleep(retryPause, undefined, { signal });
        }
      }
    } catch (e) {
      if (e instanceof UserError || e.name === 'AbortError') throw e;
      if (isRefusal(e)) throw new UserError('YouTube refused the download several times. Try again in a few minutes. If it keeps happening, update yt-dlp: winget upgrade yt-dlp.yt-dlp');
      const reason = /ERROR: (?:\[[^\]]+\] )?(?:[\w-]+: )?(.+)/.exec(e.message)?.[1] ?? 'unknown problem';
      throw new UserError(`YouTube download failed: ${reason}`);
    }
    const name = (await readdir(dir)).find((f) => /^source\.(mp4|mkv|webm|m4a|mp3)$/.test(f));
    if (!name) throw new UserError(`Live streams and videos over ${MAX_MINUTES} minutes aren't supported.`);
    return { file: path.join(dir, name), title };
  }

  return { probe, prepare, shift, repack, samples, removeVocals, hearLines, hearKey, download, checkLink: youtubeUrl };
}

function youtubeUrl(link) {
  let url;
  try { url = new URL(link); } catch { /* handled below */ }
  if (!url || !/^https?:$/.test(url.protocol) || !YOUTUBE_HOSTS.has(url.hostname)) {
    throw new UserError("That doesn't look like a YouTube link.");
  }
  return url.href;
}

function run([command, ...prefix], args, { onLine, signal, binary, env, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...prefix, ...args], { signal, env, windowsHide: true });
    const chunks = [];
    let errors = '', rest = '';
    child.stdin.on('error', () => {}); // it stopped early; its exit code says why
    if (input !== undefined) child.stdin.end(input);
    child.stdout.on('data', (d) => {
      if (!onLine) return chunks.push(d);
      const lines = (rest + d).split(/\r?\n/);
      rest = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.on('data', (d) => { errors = (errors + d).slice(-4000); });
    child.on('error', (e) => reject(e.code === 'ENOENT' ? new MissingProgram(`${command} isn't installed or can't be found.`) : e));
    child.on('close', (code) => {
      if (rest) onLine?.(rest);
      if (code !== 0) return reject(new Error(errors || `${command} stopped with code ${code}`));
      const out = Buffer.concat(chunks);
      resolve(binary ? out : out.toString('utf8'));
    });
  });
}
