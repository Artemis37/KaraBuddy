const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();

/** The songs whose title has every word of `text`, also half-typed or without accents: "xuan ha" finds "Xuân Hạ". */
export function findSongs(songs, text) {
  const words = plain(text).split(/\s+/).filter(Boolean);
  return songs.filter((s) => words.every((w) => plain(s.title).includes(w)));
}
