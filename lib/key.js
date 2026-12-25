// Estimates the musical key of a recording: measure how strongly each of the 12 notes
// sounds in each part of the song, then see which key's typical note balance fits best.

const SIZE = 8192;
const HOP = 4096;
const LOW_HZ = 65;
const HIGH_HZ = 2100;

// Songs often move up a tone near the end. Averaging a whole song would then blend two keys into
// a third one that is never played (F and G look like C), so the key is judged in short sections.
const SECTION_FRAMES = 16; // about 6 seconds
const CHANGE_COST = 1; // how much better a new key must fit before we believe the song has changed key

const BASS_TOP = 52; // MIDI note; below this is the bass line, the best clue to the home note
const BASS_WEIGHT = 0.6;

// How much each note is used in a key, starting from its home note.
const PROFILES = [
  { // major: Bellman-Budge profile
    mode: 'major',
    notes: [16.8, 0.86, 12.95, 1.41, 13.49, 11.93, 1.25, 20.28, 1.8, 8.04, 0.62, 10.57],
    bass: [1, 0, 0.3, 0, 0.3, 0.6, 0, 0.8, 0, 0.35, 0, 0.1],
  },
  {
    mode: 'minor',
    notes: [18.16, 0.69, 12.99, 13.34, 1.07, 11.15, 1.38, 21.07, 7.49, 1.53, 0.92, 10.21],
    bass: [1, 0, 0.2, 0.35, 0, 0.6, 0, 0.8, 0.45, 0, 0.4, 0],
  },
];
const KEYS = PROFILES.flatMap((p) => Array.from({ length: 12 }, (_, tonic) => ({ ...p, tonic })));

/**
 * The key the song spends most of its time in.
 * @param {Float32Array} samples mono audio
 * @returns {{tonic:number, mode:'major'|'minor', confidence:number}|null} null when there is no pitched sound
 */
export function detectKey(samples, sampleRate) {
  const peaks = collectPeaks(samples, sampleRate);
  if (!peaks.length) return null;

  const sections = splitSections(peaks, estimateTuning(peaks));
  const scores = sections.map(({ notes, bass }) =>
    KEYS.map((key) => correlate(notes, key.notes, key.tonic) + BASS_WEIGHT * correlate(bass, key.bass, key.tonic)));

  const path = followKey(scores);
  const time = KEYS.map((_, k) => path.filter((p) => p === k).length);
  const main = indexOfMax(time);

  // How clearly the main key beats the next best one, over the sections it was heard in.
  const total = KEYS.map((_, k) => scores.reduce((sum, s, i) => sum + (path[i] === main ? s[k] : 0), 0) / time[main]);
  const runnerUp = Math.max(...total.filter((_, k) => k !== main));
  return { tonic: KEYS[main].tonic, mode: KEYS[main].mode, confidence: total[main] - runnerUp };
}

const CLEAR = 0.1; // confidence above which detectKey alone is trusted

/**
 * Settle on a key from detectKey's answer and that of S-KEY (see key.py), which is the better listener
 * but is not always installed. Either can be null.
 */
export function settleKey(own, other) {
  if (!own) return { key: { tonic: 0, mode: 'major' }, keySource: 'unsure' };
  const { tonic, mode } = other ?? own;
  const sure = other ? own.tonic === tonic && own.mode === mode : own.confidence >= CLEAR;
  return { key: { tonic, mode }, keySource: sure ? 'detected' : 'unsure' };
}

/** Add up how strongly each of the 12 notes sounds, per section, overall and in the bass. */
function splitSections(peaks, tuning) {
  const sections = [];
  let frames = 0, last = -1;
  for (const { midi, weight, frame } of peaks) {
    if (frame !== last) {
      if (frames++ % SECTION_FRAMES === 0) sections.push({ notes: new Float64Array(12), bass: new Float64Array(12) });
      last = frame;
    }
    const note = Math.round(midi - tuning);
    const pitchClass = ((note % 12) + 12) % 12;
    sections.at(-1).notes[pitchClass] += weight;
    if (note < BASS_TOP) sections.at(-1).bass[pitchClass] += weight;
  }
  // A short leftover says little on its own.
  if (sections.length > 1 && frames % SECTION_FRAMES && frames % SECTION_FRAMES < SECTION_FRAMES / 2) sections.pop();
  return sections;
}

/** The best-fitting key for every section, changing key only when it clearly pays off (Viterbi). */
function followKey(scores) {
  let total = scores[0];
  const cameFrom = [];
  for (const section of scores.slice(1)) {
    const best = indexOfMax(total);
    const from = total.map((t, k) => (t >= total[best] - CHANGE_COST ? k : best));
    cameFrom.push(from);
    total = from.map((f, k) => total[f] - (f === k ? 0 : CHANGE_COST) + section[k]);
  }
  const path = [indexOfMax(total)];
  for (const from of cameFrom.reverse()) path.unshift(from[path[0]]);
  return path;
}

const indexOfMax = (list) => list.indexOf(Math.max(...list));

/** Spectral peaks per frame as fractional MIDI notes. Each frame counts equally, so loud parts don't dominate. */
function collectPeaks(samples, sampleRate) {
  const peaks = [];
  const hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  const mag = new Float64Array(SIZE / 2);
  const lo = Math.max(1, Math.floor((LOW_HZ * SIZE) / sampleRate));
  const hi = Math.min(SIZE / 2 - 2, Math.ceil((HIGH_HZ * SIZE) / sampleRate));

  for (let start = 0; start + SIZE <= samples.length; start += HOP) {
    for (let i = 0; i < SIZE; i++) {
      re[i] = samples[start + i] * hann[i];
      im[i] = 0;
    }
    fft(re, im);
    let max = 0;
    for (let k = lo - 1; k <= hi + 1; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      if (mag[k] > max) max = mag[k];
    }
    if (max < 1) continue; // effectively silent

    const frame = [];
    let total = 0;
    for (let k = lo; k <= hi; k++) {
      const m = mag[k];
      if (m < max * 0.03 || m <= mag[k - 1] || m < mag[k + 1]) continue;
      // Parabolic interpolation gives a frequency finer than one FFT bin.
      const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(m), c = Math.log(mag[k + 1] + 1e-12);
      const bin = k + (0.5 * (a - c)) / (a - 2 * b + c);
      const weight = Math.sqrt(m);
      frame.push({ midi: 69 + 12 * Math.log2((bin * sampleRate) / SIZE / 440), weight });
      total += weight;
    }
    for (const p of frame) peaks.push({ midi: p.midi, weight: p.weight / total, frame: start / HOP });
  }
  return peaks;
}

/** How far the recording sits from A=440 tuning, in semitones (-0.5..0.5), as a circular mean. */
function estimateTuning(peaks) {
  let x = 0, y = 0;
  for (const { midi, weight } of peaks) {
    const angle = 2 * Math.PI * midi;
    x += weight * Math.cos(angle);
    y += weight * Math.sin(angle);
  }
  return Math.atan2(y, x) / (2 * Math.PI);
}

function correlate(chroma, profile, tonic) {
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const mc = mean(chroma), mp = mean(profile);
  let num = 0, dc = 0, dp = 0;
  for (let i = 0; i < 12; i++) {
    const c = chroma[(i + tonic) % 12] - mc, p = profile[i] - mp;
    num += c * p; dc += c * c; dp += p * p;
  }
  return num / Math.sqrt(dc * dp || 1);
}

/** In-place radix-2 FFT. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, half = len >> 1;
    for (let k = 0; k < half; k++) {
      const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const tr = re[j] * wr - im[j] * wi, ti = re[j] * wi + im[j] * wr;
        re[j] = re[i] - tr; im[j] = im[i] - ti;
        re[i] += tr; im[i] += ti;
      }
    }
  }
}
