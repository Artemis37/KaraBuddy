import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLines, searchTerms, pickBest, findOffset, placeLines, STEPS_PER_SECOND } from '../lib/lyrics.js';

test('timed lyrics are read line by line, including pauses', () => {
  assert.deepEqual(parseLines('[00:01.50] one\n[01:02.25] two\n[01:05.00]\nnot a line\n[00:30.00][00:40.00] twice'), [
    { t: 1.5, text: 'one' }, { t: 30, text: 'twice' }, { t: 40, text: 'twice' }, { t: 62.25, text: 'two' }, { t: 65, text: '' },
  ]);
});

test('the song name is found inside a typical video title', () => {
  assert.equal(searchTerms('MỘT BÀI HÁT - CA SĨ A | Một Chương Trình - The Show 2026')[0], 'MỘT BÀI HÁT CA SĨ A');
  assert.ok(searchTerms('MỘT BÀI HÁT - CA SĨ A | The Show 2026').includes('MỘT BÀI HÁT'));
  assert.equal(searchTerms('[Karaoke] Bài Hát Kia (Tone Nữ) | Beat Chuẩn HD')[0], 'Bài Hát Kia');
  assert.ok(searchTerms('CA SĨ A | BÀI HÁT KIA | OFFICIAL MUSIC VIDEO').includes('BÀI HÁT KIA'));
  assert.equal(searchTerms('Artist B - Some Song (Official Music Video) 4K')[0], 'Artist B Some Song');
});

const hit = (id, track, artist, duration, synced = true) => ({ id, track, artist, duration, synced });

test('the right song is picked, preferring timed lyrics, and accents may differ', () => {
  const title = 'MỘT BÀI HÁT - CA SĨ A | The Show 2026';
  assert.equal(pickBest([hit(1, 'Một Bài', 'X', 200), hit(2, 'Mot Bai Hat', 'Ca Si A', 200, false), hit(3, 'Một Bài Hát (Live)', 'Ca Sĩ A', 260), hit(4, 'Một Bài Hát', 'Ai Đó', 205)], title, 210).id, 3);
  assert.equal(pickBest([hit(4, 'Some Song', 'Someone', 180), hit(5, 'Some Song', 'Artist B', 200)], 'Artist B - Some Song', 199).id, 5);
});

test('channels that write the artist first are understood', () => {
  const results = [hit(1, 'Chuyện Khác', 'Ca Sĩ A', 200), hit(2, 'Bài Hát Kia', 'Ca Si A', 230)];
  assert.equal(pickBest(results, 'CA SĨ A | BÀI HÁT KIA | OFFICIAL MUSIC VIDEO', 233).id, 2);
});

test('a different song is never picked just because something was found', () => {
  assert.equal(pickBest([hit(1, 'Chuyện Khác Hẳn', 'Ca Sĩ A', 200), hit(2, 'Hát', 'Ai Đó', 200)], 'MỘT BÀI HÁT RẤT DÀI - CA SĨ A', 200), null);
  assert.equal(pickBest([], 'Anything', 100), null);
});

/** Voice loudness (0..1) for a recording where each line is sung `offset` seconds after its lyric time. */
function voice(lines, offset, seconds) {
  const out = new Float32Array(seconds * STEPS_PER_SECOND).fill(0.05);
  lines.forEach(({ t, text }, i) => {
    if (!text) return;
    const end = Math.min(t + 2.5, (lines[i + 1]?.t ?? t + 3) - 0.6);
    for (let s = Math.round((t + offset) * STEPS_PER_SECOND); s < (end + offset) * STEPS_PER_SECOND; s++) if (s >= 0 && s < out.length) out[s] = 0.9;
  });
  return out;
}
const gaps = [4, 3.5, 5, 4.2, 9, 3.8, 4.6, 6.1, 3.7, 4.4, 12, 5.3, 4.1, 3.9, 7.2, 4.8, 3.6, 5.5];
let clock = 20;
const lines = gaps.map((g, i) => ({ t: (clock += g), text: `line ${i}` }));

test('lyrics made for another recording are shifted to match the singing', () => {
  for (const offset of [12.3, 0, -15, 47]) {
    assert.ok(Math.abs(findOffset(voice(lines, offset, 200), lines) - offset) < 0.15, `offset ${offset}`);
  }
});

test('without clear singing no timing is invented', () => {
  assert.equal(findOffset(new Float32Array(4000).fill(0.05), lines), null);
  let seed = 3;
  const noise = Float32Array.from({ length: 4000 }, () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff));
  assert.equal(findOffset(noise, lines), null);
  assert.equal(findOffset(voice(lines, 5, 200), lines.slice(0, 3)), null);
});

/** What the listening model reports for lines heard at these seconds; a negative one was not heard clearly. */
const heardAt = (...starts) => ({ starts: starts.map(Math.abs), ends: starts.map((t) => Math.abs(t) + 3), scores: starts.map((t) => (t < 0 ? 0.01 : 0.7)) });

test('words without times get the time each line was heard', () => {
  assert.deepEqual(placeLines(['a', 'b', 'c'], heardAt(10, 14, 18.5)), [{ t: 10, text: 'a' }, { t: 14, text: 'b' }, { t: 18.5, text: 'c' }]);
});

test('a long break in the singing is a pause', () => {
  assert.deepEqual(placeLines(['a', 'b'], heardAt(10, 40)).map((l) => l.text), ['a', '', 'b']);
});

test('a line that was not heard clearly is placed between its neighbours, not where the model guessed', () => {
  const times = (...starts) => placeLines(starts.map(() => 'x'), heardAt(...starts)).filter((l) => l.text).map((l) => l.t);
  assert.deepEqual(times(10, 14, -14.1, 22, 26), [10, 14, 18, 22, 26]);
  assert.deepEqual(times(10, 14, 18, 22, -90), [10, 14, 18, 22, 26]);
  assert.deepEqual(times(-0.5, 10, 14, 18), [6, 10, 14, 18]);
  assert.deepEqual(times(-0.5, 2, 6, 10)[0], 0);
});

test('if most lines were not heard, these are the wrong words and get no times', () => {
  assert.equal(placeLines(['a', 'b', 'c'], heardAt(10, -14, -18)), null);
  assert.equal(placeLines(['한', '국', '어'], { starts: [null, null, null], ends: [null, null, null], scores: [null, null, null] }), null);
  assert.equal(placeLines([], heardAt()), null);
});
