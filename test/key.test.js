import test from 'node:test';
import assert from 'node:assert/strict';
import { detectKey, settleKey } from '../lib/key.js';

const RATE = 11025;

/** Render a chord progression (I-IV-V-I or i-iv-V-i) with a few harmonics and a bass note. */
function song(tonic, mode, tuningCents = 0) {
  const third = mode === 'major' ? 4 : 3;
  const chords = [[0, third], [5, third], [7, 4], [0, third]];
  const secs = 2;
  const out = new Float32Array(RATE * secs * chords.length);
  chords.forEach(([root, t], c) => {
    const notes = [root - 12, root, root + t, root + 7].map((n) => 60 + tonic + n);
    for (const midi of notes) for (let h = 1; h <= 4; h++) {
      const f = 440 * 2 ** ((midi - 69 + tuningCents / 100) / 12) * h;
      for (let i = 0; i < RATE * secs; i++) {
        out[c * RATE * secs + i] += (0.1 / h) * Math.sin((2 * Math.PI * f * i) / RATE);
      }
    }
  });
  return out;
}

test('finds the key of a progression in all 24 keys', () => {
  for (const mode of ['major', 'minor']) for (let tonic = 0; tonic < 12; tonic++) {
    const k = detectKey(song(tonic, mode), RATE);
    assert.deepEqual([k.tonic, k.mode], [tonic, mode]);
  }
});

test('still finds the key when the recording is tuned slightly off', () => {
  for (const cents of [-35, 35]) {
    const k = detectKey(song(1, 'major', cents), RATE);
    assert.deepEqual([k.tonic, k.mode], [1, 'major']);
  }
});

/** A pop song: a four-chord loop with bass and a wandering tune, moving up `lift` semitones for the last 30%. */
function popSong(tonic, loop, lift) {
  const scale = [0, 2, 4, 5, 7, 9, 11];
  const note = (degree) => scale[degree % 7] + 12 * Math.floor(degree / 7);
  const bar = Math.round(RATE * 1.6), bars = 40;
  const out = new Float32Array(bar * bars);
  const play = (midi, start, length, gain) => {
    for (let h = 1; h <= 4; h++) {
      const step = (2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) * h) / RATE;
      for (let i = 0; i < length; i++) out[start + i] += (gain / h) * Math.exp(-i / RATE) * Math.sin(step * i);
    }
  };
  for (let b = 0; b < bars; b++) {
    const home = 48 + tonic + (b >= bars * 0.7 ? lift : 0), root = loop[b % loop.length];
    play(home - 12 + note(root), b * bar, bar, 0.25);
    for (const d of [0, 2, 4]) play(home + 12 + note(root + d), b * bar, bar, 0.12);
    for (let q = 0; q < 4; q++) play(home + 24 + note((root + [0, 4, 2, 1][(b + q) % 4]) % 7), b * bar + q * (bar >> 2), bar >> 2, 0.2);
  }
  return out;
}

test('a song that moves up a tone near the end is still in the key it is mostly in', () => {
  for (const tonic of [5, 0, 8]) for (const loop of [[0, 4, 5, 3], [3, 4, 2, 5]]) {
    const k = detectKey(popSong(tonic, loop, 2), RATE);
    assert.deepEqual([k.tonic, k.mode], [tonic, 'major'], `loop ${loop}`);
  }
});

test('silence has no key', () => {
  assert.equal(detectKey(new Float32Array(RATE * 3), RATE), null);
});

test('a key is trusted when both listeners agree, and unsure when they do not', () => {
  const own = { tonic: 7, mode: 'major', confidence: 0.05 }, sure = { ...own, confidence: 0.2 };
  const G = { tonic: 7, mode: 'major' }, Am = { tonic: 9, mode: 'minor' };
  assert.deepEqual(settleKey(own, G), { key: G, keySource: 'detected' });
  assert.deepEqual(settleKey(sure, Am), { key: Am, keySource: 'unsure' });
  assert.deepEqual(settleKey(own, { tonic: 7, mode: 'minor' }).keySource, 'unsure');
});

test('with only one listener, its own certainty decides', () => {
  const own = { tonic: 7, mode: 'major', confidence: 0.05 };
  assert.deepEqual(settleKey(own, null), { key: { tonic: 7, mode: 'major' }, keySource: 'unsure' });
  assert.equal(settleKey({ ...own, confidence: 0.2 }, null).keySource, 'detected');
  assert.equal(settleKey(null, { tonic: 9, mode: 'minor' }).keySource, 'unsure'); // no notes in it: nothing to go by
});
