import test from 'node:test';
import assert from 'node:assert/strict';
import { NOTES, transpose, shortestShift, pitchRatio } from '../lib/music.js';

test('moving C# up two semitones lands on D#, and wraps around the octave', () => {
  assert.equal(NOTES[transpose(1, 2)], 'D#');
  assert.equal(NOTES[transpose(1, -2)], 'B');
  assert.equal(NOTES[transpose(11, 1)], 'C');
});

test('any key is reached by the shortest move, never more than 6 semitones', () => {
  assert.equal(shortestShift(1, 1), 0);
  assert.equal(shortestShift(1, 11), -2);
  assert.equal(shortestShift(11, 1), 2);
  for (let a = 0; a < 12; a++) for (let b = 0; b < 12; b++) {
    const s = shortestShift(a, b);
    assert.ok(Math.abs(s) <= 6);
    assert.equal(transpose(a, s), b);
  }
});

test('twelve semitones doubles the frequency', () => {
  assert.equal(pitchRatio(12), 2);
  assert.equal(pitchRatio(0), 1);
  assert.ok(Math.abs(pitchRatio(-5) - 0.7492) < 1e-4);
});
