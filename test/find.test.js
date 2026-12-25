import test from 'node:test';
import assert from 'node:assert/strict';
import { findSongs } from '../public/find.js';

const songs = ['XUÂN HẠ THU ĐÔNG 39 | Official', 'Trái Tim Này Cũng Đã Lành', 'Yesterday Once More'].map((title) => ({ title }));
const found = (text) => findSongs(songs, text).map((s) => songs.indexOf(s));

test('songs are found with or without accents and capitals', () => {
  for (const text of ['xuan ha', 'Xuân Hạ', 'XUÂN HẠ'.normalize('NFD'), 'dong 39']) assert.deepEqual(found(text), [0], text);
  assert.deepEqual(found('da lanh'), [1]);
});

test('words can be in any order and unfinished, but all must be there', () => {
  assert.deepEqual(found('more yest'), [2]);
  assert.deepEqual(found('more xuan'), []);
});

test('an empty search shows every song in its usual order', () => {
  assert.deepEqual(found('  '), [0, 1, 2]);
});
