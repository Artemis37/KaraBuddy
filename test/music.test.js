import test from 'node:test';
import assert from 'node:assert/strict';
import { NOTES, transpose, pianoKeys, pianoSound, pitchRatio } from '../lib/music.js';
import { level } from './helpers.js';

test('moving C# up two semitones lands on D#, and wraps around the octave', () => {
  assert.equal(NOTES[transpose(1, 2)], 'D#');
  assert.equal(NOTES[transpose(1, -2)], 'B');
  assert.equal(NOTES[transpose(11, 1)], 'C');
});

test("the song's own key is exactly in the middle of the piano, whatever it is", () => {
  const names = (tonic) => pianoKeys(tonic).map((k) => NOTES[k.note]).join(' ');
  assert.equal(names(5), 'C C# D D# E F F# G G# A A# B'); // F major
  assert.equal(names(0), 'F# G G# A A# B C C# D D# E F F#');
  assert.equal(names(1), 'G G# A A# B C C# D D# E F F# G');
  for (let tonic = 0; tonic < 12; tonic++) {
    const keys = pianoKeys(tonic);
    assert.equal(keys.find((k) => k.move === 0).at, 0);
    const whites = keys.filter((k) => !k.black);
    assert.equal(whites[0].at, -whites.at(-1).at, `${NOTES[tonic]} has as much piano on both sides`);
    whites.forEach((k, i) => assert.equal(k.at, whites[0].at + i, 'white keys sit side by side'));
  }
});

test('every key is on the piano, never more than 6 semitones away', () => {
  for (let tonic = 0; tonic < 12; tonic++) {
    const keys = pianoKeys(tonic);
    assert.equal(new Set(keys.map((k) => k.note)).size, 12);
    for (const { note, move, black } of keys) {
      assert.ok(Math.abs(move) <= 6);
      assert.equal(transpose(tonic, move), note);
      assert.equal(black, NOTES[note].includes('#'));
    }
  }
});

test('twelve semitones doubles the frequency', () => {
  assert.equal(pitchRatio(12), 2);
  assert.equal(pitchRatio(0), 1);
  assert.ok(Math.abs(pitchRatio(-5) - 0.7492) < 1e-4);
});

test('piano keys rise in pitch from left to right, around the middle of a real piano', () => {
  for (let tonic = 0; tonic < 12; tonic++) {
    const keys = pianoKeys(tonic);
    keys.forEach((k, i) => {
      assert.equal(k.pitch % 12, k.note);
      assert.equal(k.pitch, keys[0].pitch + i);
      assert.ok(k.pitch >= 48 && k.pitch <= 72, `${NOTES[k.note]} is ${k.pitch}`); // C3 to C5
    });
  }
});

test('a piano key sounds its own note, then fades away without a click', () => {
  for (const [pitch, hz] of [[69, 440], [60, 261.63], [48, 130.81]]) {
    const s = pianoSound(pitch, 44100);
    const own = level(s, hz, 0.05, 0.55);
    for (const near of [hz / 2 ** (1 / 12), hz * 2 ** (1 / 12)]) assert.ok(own > 10 * level(s, near, 0.05, 0.55), `${hz} Hz is clearly the note`);
    assert.ok(s.every((v) => Math.abs(v) <= 1), 'not distorted');
    assert.ok(Math.abs(s[0]) < 0.01 && Math.abs(s.at(-1)) < 0.001);
    assert.ok(level(s, hz, 1.5, 2) < own / 2);
  }
});
