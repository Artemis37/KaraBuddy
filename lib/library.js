// The song collection: adds songs, finds their key, and makes copies in other keys.
// Each song is a folder holding song.json, base.mp4/.m4a, its generated copies,
// instrumental.flac once its vocals have been removed, lyrics.json once they were looked up,
// and wave.json once its sound diagram was drawn.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { detectKey, settleKey } from './key.js';
import { findOffset, parseLines, pickBest, placeLines, searchTerms, voiceActivity } from './lyrics.js';
import { ANALYSIS_RATE, UserError } from './media.js';
import { NOTES, transpose } from './music.js';
import { loudness } from './wave.js';

const KEEP_COPIES = 6; // per song; older copies are remade on demand
const MAX_SHIFT = 12;
const SOUND = 'sound.m4a'; // the original sound of a video, without the picture
const COPY_NAME = /^(novocals-)?(punchy|smooth)([+-]\d{1,2})\.(mp4|m4a|mp3)$/;
const INSTRUMENTAL = 'instrumental.flac';
const WAVE_POINTS = 1200;
const signed = (n) => (n < 0 ? String(n) : `+${n}`);

export async function openLibrary(dataDir, media, lyricsSource) {
  await mkdir(dataDir, { recursive: true });
  const songs = new Map();
  const jobs = new Map(); // `${id}/${file}` -> { progress, abort, error }
  const removals = new Map(); // id -> { progress, abort, error } for vocal removal
  let lastGpuJob = Promise.resolve(); // one at a time: the graphics card has room for one
  const lyricJobs = new Map(); // id -> { stage, error }
  const unheard = new Set(); // ids whose words could not be timed because something went wrong; tried again after a restart
  const imports = new Map(); // id -> AbortController
  const keyChecks = new Map(); // id -> promise, while a song's key is being checked again
  const waves = new Map(); // id -> promise, while a sound diagram is being measured
  const dirOf = (id) => path.join(dataDir, id);

  for (const id of await readdir(dataDir)) {
    try {
      const song = JSON.parse(await readFile(path.join(dirOf(id), 'song.json'), 'utf8'));
      if (song.status === 'working') Object.assign(song, { status: 'failed', error: 'KaraBuddy was closed before this song was ready.' });
      songs.set(id, song);
      // Left over if KaraBuddy was closed while working.
      for (const f of await readdir(dirOf(id))) if (f.startsWith('partial-')) await rm(path.join(dirOf(id), f), { force: true });
    } catch { /* not a song folder */ }
  }

  /** Replaces a file in one step. Saves run one after another, so quick changes can't collide. */
  let lastSave = Promise.resolve();
  function writeJson(file, value) {
    const text = JSON.stringify(value, null, 2);
    const saved = lastSave.then(async () => {
      await writeFile(`${file}.tmp`, text);
      await rename(`${file}.tmp`, file);
    });
    lastSave = saved.catch(() => {});
    return saved;
  }

  const save = (song) => writeJson(path.join(dirOf(song.id), 'song.json'), song);

  function get(id) {
    const song = songs.get(id);
    if (!song) throw Object.assign(new UserError('That song is not here any more.'), { status: 404 });
    return song;
  }

  async function create(title, stage) {
    const song = { id: randomUUID(), title, status: 'working', stage, progress: 0, addedAt: Date.now() };
    await mkdir(dirOf(song.id));
    songs.set(song.id, song);
    await save(song);
    return song;
  }

  /** Runs in the background; the outcome is recorded on the song itself. */
  async function finish(song, getSource) {
    const control = new AbortController();
    imports.set(song.id, control);
    const options = { onProgress: (p) => { song.progress = p; }, signal: control.signal };
    let outcome;
    try {
      const source = await getSource(options);
      Object.assign(song, { stage: 'Getting it ready', progress: 0 });
      const base = await media.prepare(source, dirOf(song.id), options);
      Object.assign(song, { stage: 'Finding the key', progress: 1 });
      const found = detectKey(await media.samples(base.file), ANALYSIS_RATE);
      await rm(source, { force: true });
      outcome = {
        status: 'ready', hasVideo: base.hasVideo, duration: base.duration,
        ...settleKey(found, await media.hearKey(base.file, options)),
      };
    } catch (e) {
      if (!(e instanceof UserError) && e.name !== 'AbortError') console.error(e);
      outcome = { status: 'failed', error: e instanceof UserError ? e.message : 'Something went wrong while preparing this song.' };
    }
    imports.delete(song.id);
    if (!songs.has(song.id)) return; // deleted meanwhile
    const { stage, progress, ...rest } = song;
    // Saved first, so a song only shows as ready once it is safely on disk.
    await save({ ...rest, ...outcome }).catch(console.error);
    delete song.stage;
    delete song.progress;
    Object.assign(song, outcome);
  }

  async function addUpload(name, stream) {
    const song = await create(path.parse(name).name.trim() || 'Untitled', 'Getting it ready');
    const source = path.join(dirOf(song.id), 'upload');
    try {
      await pipeline(stream, createWriteStream(source));
    } catch (e) {
      await remove(song.id);
      throw e;
    }
    finish(song, async () => source);
    return song;
  }

  async function addLink(link) {
    const url = media.checkLink(link);
    const song = await create('YouTube song', 'Downloading');
    finish(song, async (options) => {
      const got = await media.download(url, dirOf(song.id), options);
      song.title = got.title;
      return got.file;
    });
    return song;
  }

  /** Listen to the song again and use S-KEY's answer, also instead of a key set by hand. */
  function findKeyAgain(id) {
    const song = get(id);
    if (song.status !== 'ready') throw new UserError('This song is not ready yet.');
    if (!keyChecks.has(id)) keyChecks.set(id, listenForKey(song).finally(() => keyChecks.delete(id)));
    return keyChecks.get(id);
  }

  async function listenForKey(song) {
    const file = path.join(dirOf(song.id), baseName(song));
    const heard = await media.hearKey(file);
    if (!heard) throw new UserError('S-KEY could not listen to this song, so the key stays as it was. To install or repair S-KEY, run setup-vocals.bat.');
    const found = settleKey(detectKey(await media.samples(file), ANALYSIS_RATE), heard);
    get(song.id); // stops here if it was deleted meanwhile
    const same = song.key.tonic === found.key.tonic && song.key.mode === found.key.mode;
    if (!same || song.keySource !== 'you') Object.assign(song, found);
    await save(song);
    return song;
  }

  async function setKey(id, { tonic, mode }) {
    const song = get(id);
    if (!Number.isInteger(tonic) || tonic < 0 || tonic > 11 || !['major', 'minor'].includes(mode)) {
      throw new UserError('That is not a key.');
    }
    Object.assign(song, { key: { tonic, mode }, keySource: 'you' });
    await save(song);
    return song;
  }

  async function remove(id) {
    get(id);
    songs.delete(id);
    imports.get(id)?.abort();
    removals.get(id)?.abort.abort();
    for (const [name, job] of jobs) if (name.startsWith(`${id}/`)) job.abort.abort();
    await rm(dirOf(id), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }

  const baseName = (song) => (song.hasVideo ? 'base.mp4' : 'base.m4a');

  /** Vocal removal takes a while but is needed only once per song. Returns null when it is done. */
  async function removalState(song) {
    if (await exists(path.join(dirOf(song.id), INSTRUMENTAL))) return null;
    let job = removals.get(song.id);
    if (job?.error) {
      removals.delete(song.id);
      throw new UserError(job.error);
    }
    if (!job) {
      job = { progress: 0, abort: new AbortController() };
      removals.set(song.id, job);
      lastGpuJob = lastGpuJob.then(() => removeVocals(song, job)).then(
        () => removals.delete(song.id),
        (e) => {
          if (e.name === 'AbortError') return removals.delete(song.id);
          if (!(e instanceof UserError)) console.error(e);
          job.error = e instanceof UserError ? e.message : 'Removing the vocals failed. Try again.';
        },
      );
    }
    return { status: 'working', stage: 'vocals', progress: job.progress };
  }

  const removeVocals = (song, job) => job.abort.signal.aborted ? undefined
    : writeWhole(song, INSTRUMENTAL, (output) => media.removeVocals({
      input: path.join(dirOf(song.id), baseName(song)), output,
      onProgress: (p) => { job.progress = p; }, signal: job.abort.signal,
    }));

  /** The song's loudness for its sound diagram, measured the first time. Other keys look the same. */
  async function wave(id) {
    const song = get(id);
    if (song.status !== 'ready') throw new UserError('This song is not ready yet.');
    const file = path.join(dirOf(id), 'wave.json');
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch { /* not measured yet */ }
    if (!waves.has(id)) {
      waves.set(id, media.samples(path.join(dirOf(id), baseName(song))).then(async (samples) => {
        const value = { peaks: loudness(samples, song.duration * ANALYSIS_RATE, WAVE_POINTS) };
        if (songs.has(id)) await writeJson(file, value);
        return value;
      }).finally(() => waves.delete(id)));
    }
    return waves.get(id);
  }

  // ---------- Lyrics ----------

  const lyricsFile = (song) => path.join(dirOf(song.id), 'lyrics.json');

  async function saveLyrics(song, value) {
    await writeJson(lyricsFile(song), value);
    return value;
  }

  const fromSite = async (ask) => {
    try {
      return await ask();
    } catch (e) {
      console.error(e.message);
      throw new UserError("The lyrics site can't be reached right now. Try again in a moment.");
    }
  };

  /** The song's lyrics, looked up the first time. Call repeatedly while it reports `working`. */
  async function lyrics(id) {
    const song = get(id);
    if (song.status !== 'ready') throw new UserError('This song is not ready yet.');
    const job = lyricJobs.get(id);
    if (job?.error) {
      lyricJobs.delete(id);
      throw new UserError(job.error);
    }
    if (job) return { status: 'working', stage: job.stage };
    let saved;
    try {
      saved = JSON.parse(await readFile(lyricsFile(song), 'utf8'));
    } catch {
      return startLyrics(song, () => findLyrics(song));
    }
    const untried = saved.status === 'ready' && !saved.lines.length && saved.timing !== 'words' && !unheard.has(id);
    return untried ? startLyrics(song, async () => ({ ...saved, id: saved.source, timed: '' })) : saved;
  }

  function startLyrics(song, find) {
    if (!lyricJobs.has(song.id)) {
      const job = { stage: 'search' };
      lyricJobs.set(song.id, job);
      find().then((found) => prepareLyrics(song, found, job)).then(
        () => lyricJobs.delete(song.id),
        (e) => {
          if (!songs.has(song.id)) return lyricJobs.delete(song.id);
          if (!(e instanceof UserError)) console.error(e);
          job.error = e instanceof UserError ? e.message : 'Getting the lyrics failed. Try again.';
        },
      );
    }
    return { status: 'working', stage: lyricJobs.get(song.id).stage };
  }

  async function findLyrics(song) {
    const results = new Map();
    for (const term of searchTerms(song.title)) {
      for (const r of await fromSite(() => lyricsSource.search(term))) results.set(r.id, r);
      const best = pickBest([...results.values()], song.title, song.duration);
      if (best?.synced) return best;
    }
    return pickBest([...results.values()], song.title, song.duration);
  }

  async function prepareLyrics(song, found, job) {
    if (!found) return saveLyrics(song, { status: 'none' });
    job.stage = 'timing';
    let lines = parseLines(found.timed), offset = 0, timing;
    if (lines.length) {
      const moved = await singingOffset(song, lines);
      offset = moved ?? 0;
      timing = moved === null ? 'unsure' : 'matched';
    } else {
      ({ lines, timing } = await timeByListening(song, found.plain));
    }
    return saveLyrics(song, {
      status: 'ready', source: found.id, track: found.track, artist: found.artist, lines, plain: found.plain, offset, timing,
    });
  }

  /** Only for lyrics that came without times. Timing is `words` if the singing doesn't clearly follow them. */
  async function timeByListening(song, plain) {
    const texts = plain.split('\n').map((l) => l.trim()).filter(Boolean);
    try {
      await withoutVocals(song);
      const dir = dirOf(song.id);
      const hearing = lastGpuJob.then(() => media.hearLines({ song: path.join(dir, baseName(song)), music: path.join(dir, INSTRUMENTAL), lines: texts }));
      lastGpuJob = hearing.catch(() => {});
      const lines = placeLines(texts, await hearing);
      return lines ? { lines, timing: 'heard' } : { lines: [], timing: 'words' };
    } catch (e) {
      if (!songs.has(song.id)) throw e;
      if (!(e instanceof UserError)) console.error(e);
      unheard.add(song.id);
      return { lines: [], timing: 'unsure' }; // the words are still useful
    }
  }

  async function withoutVocals(song) {
    while (await removalState(get(song.id))) await new Promise((r) => setTimeout(r, 300));
  }

  /** Lyrics are timed for the studio recording; find where this recording's singer really comes in. */
  async function singingOffset(song, lines) {
    try {
      await withoutVocals(song);
      const dir = dirOf(song.id);
      const whole = await media.samples(path.join(dir, baseName(song)));
      const music = await media.samples(path.join(dir, INSTRUMENTAL));
      return findOffset(voiceActivity(whole, music, ANALYSIS_RATE), lines);
    } catch (e) {
      if (!songs.has(song.id)) throw e;
      if (!(e instanceof UserError)) console.error(e);
      return null; // the lyrics are still useful, and their timing can be set by hand
    }
  }

  async function chooseLyrics(id, choice) {
    const song = get(id);
    if (!Number.isInteger(choice)) throw new UserError('Pick one of the results.');
    if (lyricJobs.has(id) && !lyricJobs.get(id).error) throw new UserError('Still working on the lyrics. Try again in a moment.');
    lyricJobs.delete(id);
    unheard.delete(id);
    return startLyrics(song, async () => {
      const found = await fromSite(() => lyricsSource.get(choice));
      if (!found) throw new UserError('Those lyrics are not available any more.');
      return found;
    });
  }

  async function moveLyrics(id, offset) {
    const song = get(id);
    const current = await lyrics(id);
    if (current.status !== 'ready') throw new UserError('There are no lyrics to move yet.');
    if (typeof offset !== 'number' || !(Math.abs(offset) <= 600)) throw new UserError('That is not a time.');
    return saveLyrics(song, { ...current, offset, timing: 'you' });
  }

  const searchLyrics = async (q) => (q.trim() ? await fromSite(() => lyricsSource.search(q.trim().slice(0, 200))) : [])
    .slice(0, 12).map(({ id, track, artist, duration, synced }) => ({ id, track, artist, duration, synced }));

  /** Ask for a copy in another key. Call repeatedly until it reports `ready`. */
  /**
   * A file to play or save. `format`: 'play' has the picture if there is one, 'sound' never has it (to save data);
   * 'video' and 'mp3' are for saving, so trying other keys doesn't stop them.
   */
  async function version(id, { semitones, style = 'punchy', format = 'play', vocals = true }) {
    const song = get(id);
    if (song.status !== 'ready') throw new UserError('This song is not ready yet.');
    if (!Number.isInteger(semitones) || Math.abs(semitones) > MAX_SHIFT) throw new UserError('Pick a change between -12 and +12.');
    if (!['punchy', 'smooth'].includes(style) || !['play', 'sound', 'video', 'mp3'].includes(format) || typeof vocals !== 'boolean') throw new UserError('Unknown option.');

    const removing = !vocals && await removalState(song);
    if (removing) return removing;

    const saving = format === 'video' || format === 'mp3';
    const ext = format === 'mp3' ? 'mp3' : song.hasVideo && format !== 'sound' ? 'mp4' : 'm4a';
    const file = vocals && semitones === 0 && format !== 'mp3' ? (song.hasVideo && format === 'sound' ? SOUND : baseName(song))
      : `${vocals ? '' : 'novocals-'}${semitones ? style : 'punchy'}${signed(semitones)}.${ext}`;
    const name = `${id}/${file}`;
    const job = jobs.get(name);
    if (job?.error) {
      jobs.delete(name);
      throw new UserError(job.error);
    }
    if (job) {
      job.saving ||= saving;
      return { status: 'working', progress: job.progress };
    }
    if (await exists(path.join(dirOf(id), file))) return { status: 'ready', url: `/media/${name}` };
    if (jobs.has(name)) return { status: 'working', progress: jobs.get(name).progress };

    // Only the newest choice matters while someone is trying keys.
    if (!saving) for (const [other, j] of jobs) if (other.startsWith(`${id}/`) && !j.saving) j.abort.abort();
    const started = { progress: 0, saving, abort: new AbortController() };
    jobs.set(name, started);
    make(song, file, { semitones, style, vocals }, started).then(
      () => jobs.delete(name),
      (e) => {
        if (e.name === 'AbortError') return jobs.delete(name);
        console.error(e);
        started.error = 'Changing the key failed. Try again.';
      },
    );
    return { status: 'working', progress: 0 };
  }

  async function make(song, file, { semitones, style, vocals }, job) {
    const dir = dirOf(song.id), base = path.join(dir, baseName(song));
    const picture = file.endsWith('.mp4');
    // The same version with or without the picture has the same sound, so it isn't made twice.
    const twin = file === SOUND ? base : song.hasVideo && !file.endsWith('.mp3') && path.join(dir, path.parse(file).name + (picture ? '.m4a' : '.mp4'));
    if (twin && await exists(twin)) await writeWhole(song, file, (output) => media.repack({ sound: twin, video: picture ? base : undefined, output, title: song.title }));
    else await writeWhole(song, file, (output) => media.shift({
      input: base, audio: vocals ? undefined : path.join(dir, INSTRUMENTAL),
      output, semitones, style, hasVideo: picture, title: song.title, seconds: song.duration,
      onProgress: (p) => { job.progress = p; }, signal: job.abort.signal,
    }));
    await dropOldCopies(dir);
  }

  /** The file only appears under its real name once it is complete. */
  async function writeWhole(song, file, write) {
    const dir = dirOf(song.id);
    const partial = path.join(dir, `partial-${randomUUID()}${path.extname(file)}`);
    try {
      await write(partial);
      await rename(partial, path.join(dir, file));
    } finally {
      await rm(partial, { force: true, maxRetries: 20, retryDelay: 100 }).catch(() => {});
    }
  }

  async function dropOldCopies(dir) {
    const copies = await Promise.all((await readdir(dir)).filter((f) => COPY_NAME.test(f))
      .map(async (f) => ({ f, at: (await stat(path.join(dir, f))).mtimeMs })));
    copies.sort((a, b) => b.at - a.at);
    for (const { f } of copies.slice(KEEP_COPIES)) await rm(path.join(dir, f), { force: true }).catch(() => {});
  }

  /** Path on disk and a friendly download name, or null if there is no such file. */
  async function mediaFile(id, file) {
    const song = songs.get(id);
    const copy = COPY_NAME.exec(file);
    if (!song || !song.key || !(copy || file === baseName(song) || file === SOUND)) return null;
    const full = path.join(dirOf(id), file);
    if (!(await exists(full))) return null;
    const semitones = copy ? Number(copy[3]) : 0;
    const label = [NOTES[transpose(song.key.tonic, semitones)], semitones && signed(semitones), copy?.[1] && 'no vocals'].filter(Boolean).join(', ');
    const name = `${song.title} (${label})`.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') + path.extname(file);
    return { path: full, name };
  }

  return {
    list: () => [...songs.values()].sort((a, b) => b.addedAt - a.addedAt),
    get, addUpload, addLink, setKey, findKeyAgain, remove, version, mediaFile,
    lyrics, chooseLyrics, moveLyrics, wave, searchLyrics,
  };
}

const exists = (file) => stat(file).then(() => true, () => false);
