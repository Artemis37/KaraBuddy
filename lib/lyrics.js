// Lyrics: choosing the right ones for a song, and lining them up with the singing.

export const STEPS_PER_SECOND = 20;
const MAX_OFFSET = 120; // seconds; TV and live versions often have long intros

/** Read timed lyrics ("[01:02.50] words") into { t, text }, in order. Empty text marks a pause. */
export function parseLines(timed) {
  const lines = [];
  for (const row of timed.split('\n')) {
    const times = [...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const text = row.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of times) lines.push({ t: Number(m[1]) * 60 + Number(m[2]), text });
  }
  return lines.sort((a, b) => a.t - b.t);
}

// ---------- Choosing ----------

const NOISE = /(?<![\p{L}\p{N}])(karaoke|official|music video|lyrics? video|lyrics?|video|audio|mv|m\/v|beat( chuẩn| gốc)?|tone (nam|nữ)|instrumental|hd|4k|full|live|version|ver)(?![\p{L}\p{N}])/giu;

/**
 * The pieces of a video title that may name the song: usually song and artist, in either order, split by
 * a dash ("Song - Artist | Channel") or a bar ("Artist | Song | Official"). One list per section.
 */
function nameParts(title) {
  const plain = title.normalize('NFC').replace(/\([^)]*\)|\[[^\]]*\]|【[^】]*】/g, ' ');
  const sections = plain.split(/[|｜]|\/\//).map((s) => s.replace(NOISE, ' ').replace(/\s+/g, ' ').trim());
  return sections.filter((s) => /\p{L}/u.test(s)).slice(0, 2)
    .map((s) => s.split(/\s[-–—]\s|:\s/).map((p) => p.replace(/^[\s\-–—]+|[\s\-–—]+$/g, '')).filter(Boolean));
}

/** What to search for, best guess first. */
export function searchTerms(title) {
  const [first = [], second = []] = nameParts(title);
  return [...new Set([first.join(' '), ...first, ...second])].filter(Boolean).slice(0, 5);
}

const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();
const words = (s) => plain(s).match(/[\p{L}\p{N}]+/gu) ?? [];
const shareIn = (some, all) => (some.length ? some.filter((w) => all.includes(w)).length / some.length : 0);

/**
 * @param {{id, track, artist, duration, synced}[]} results
 * @returns the best match, or null if none is clearly this song
 */
export function pickBest(results, title, duration) {
  const titleWords = words(title);
  const parts = nameParts(title).flat().map(words);
  let best = null, bestScore = -Infinity;
  for (const r of results) {
    const track = words(r.track.replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));
    const covered = shareIn(track, titleWords); // the whole track name should be in the title...
    const named = Math.max(0, ...parts.map((p) => shareIn(p, track))); // ...and be most of what a part of it says
    if (covered < 0.85 || named < 0.6) continue;
    const score = covered + named + 1.5 * shareIn(words(r.artist), titleWords) + (r.synced ? 1 : 0)
      - 0.5 * Math.min(1, Math.abs((r.duration || duration) - duration) / 60);
    if (score > bestScore) [best, bestScore] = [r, score];
  }
  return best;
}

// ---------- Timing ----------

/**
 * How many seconds later (or earlier, if negative) the lines are sung in this recording.
 * @param {Float32Array} voice loudness of the singing, 0..1, STEPS_PER_SECOND values a second
 * @returns {number|null} null when the singing doesn't clearly settle it
 */
export function findOffset(voice, lines) {
  const sung = lines.map((l, i) => ({ ...l, end: lines[i + 1]?.t ?? l.t + 4 })).filter((l) => l.text);
  if (sung.length < 6) return null;

  const sum = new Float64Array(voice.length + 1);
  voice.forEach((v, i) => { sum[i + 1] = sum[i] + v; });
  const loudness = (from, to) => {
    const a = Math.max(0, Math.round(from * STEPS_PER_SECOND)), b = Math.min(voice.length, Math.round(to * STEPS_PER_SECOND));
    return b > a ? (sum[b] - sum[a]) / (b - a) : 0;
  };
  // A line fits where the voice starts at its beginning and keeps going through it.
  const fit = (set, d) => set.reduce((total, l) => total
    + loudness(l.t + d, d + Math.min(l.end, l.t + 1.2)) - loudness(l.t + d - 0.6, l.t + d - 0.05)
    + 0.5 * loudness(l.t + d, d + Math.min(l.end, l.t + 5)), 0) / set.length;
  const bestFor = (set) => {
    let best = 0, score = -Infinity;
    for (let step = -MAX_OFFSET * STEPS_PER_SECOND; step <= MAX_OFFSET * STEPS_PER_SECOND; step++) {
      const s = fit(set, step / STEPS_PER_SECOND);
      if (s > score) [best, score] = [step / STEPS_PER_SECOND, s];
    }
    return { best, score };
  };

  const { best, score } = bestFor(sung);
  if (score < 0.3) return null;
  // Believable only if separate parts of the song agree.
  const third = Math.ceil(sung.length / 3);
  const agreeing = [0, 1, 2].filter((i) => Math.abs(bestFor(sung.slice(i * third, (i + 1) * third)).best - best) < 0.5);
  return agreeing.length >= 2 ? best : null;
}

const HEARD = 0.05; // clearer than this is right; measured on real songs, misses are near 0
const LONG_BREAK = 8; // seconds

/**
 * Turn what lib/align.py heard into timed lines, for lyrics that came without times.
 * @param {string[]} texts
 * @param {{starts: number[], ends: number[], scores: number[]}} heard one value per text, null without words
 * @returns {{t, text}[]|null} null when too little was heard to trust it
 */
export function placeLines(texts, { starts, ends, scores }) {
  const sure = texts.map((_, i) => i).filter((i) => scores[i] >= HEARD && scores[i] !== null);
  if (sure.length < 2 || sure.length < 0.6 * texts.length) return null;
  const between = sure.slice(1).map((i, n) => (starts[i] - starts[sure[n]]) / (i - sure[n])).sort((a, b) => a - b);
  const usual = between[Math.floor((between.length - 1) / 2)];

  const lines = [];
  texts.forEach((text, i) => {
    const before = sure.findLast((s) => s <= i), after = sure.find((s) => s >= i);
    const t = before === undefined ? Math.max(0, starts[after] - usual * (after - i))
      : after === undefined ? starts[before] + usual * (i - before)
      : before === after ? starts[i]
      : starts[before] + ((starts[after] - starts[before]) * (i - before)) / (after - before);
    if (sure.includes(i - 1) && t - ends[i - 1] > LONG_BREAK) lines.push({ t: ends[i - 1] + 0.5, text: '' });
    lines.push({ t: Math.round(t * 100) / 100, text });
  });
  return lines;
}

/** Loudness of the singing over time (0..1): what is left when the music is taken out of the song. */
export function voiceActivity(song, music, sampleRate) {
  const step = sampleRate / STEPS_PER_SECOND;
  const count = Math.floor(Math.min(song.length, music.length) / step);
  const level = Float32Array.from({ length: count }, (_, n) => {
    let energy = 0;
    const from = Math.floor(n * step), to = Math.floor((n + 1) * step);
    for (let i = from; i < to; i++) energy += (song[i] - music[i]) ** 2;
    return 10 * Math.log10(energy / (to - from) + 1e-7);
  });
  const sorted = level.slice().sort();
  const quiet = sorted[Math.floor(count * 0.1)], loud = sorted[Math.floor(count * 0.9)];
  if (!(loud - quiet > 6) || loud < -50) return new Float32Array(count); // no real singing
  return level.map((v) => Math.min(1, Math.max(0, (v - quiet) / (loud - quiet))));
}
