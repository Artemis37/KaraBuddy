// Lyrics from lrclib.net, a free community database. Only the song's name is sent.
const SITE = 'https://lrclib.net/api';

const tidy = (r) => ({
  id: r.id, track: r.trackName ?? '', artist: r.artistName ?? '', duration: r.duration ?? 0,
  synced: !!r.syncedLyrics, timed: r.syncedLyrics ?? '', plain: r.plainLyrics ?? '',
});

async function ask(path) {
  const res = await fetch(SITE + path, { headers: { 'user-agent': 'KaraBuddy/1.0' }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`lrclib.net answered ${res.status}`);
  return res.json();
}

export const lrclib = {
  async search(q) {
    const found = await ask(`/search?${new URLSearchParams({ q })}`);
    return (found ?? []).filter((r) => r.syncedLyrics || r.plainLyrics).map(tidy);
  },
  async get(id) {
    const found = await ask(`/get/${id}`);
    return found && tidy(found);
  },
};
