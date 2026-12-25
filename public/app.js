import { NOTES, transpose, pianoKeys, pianoSound } from '/music.js';
import { createHome } from '/home.js';

const $ = (id) => document.getElementById(id);
const player = $('player');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const MAX = 12;
const phone = matchMedia('(max-width: 800px), (max-height: 500px) and (pointer: coarse)'); // same as in style.css
const glide = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');

let songs = [];
let current = null; // the open song
let shift = 0;
let request = 0; // goes up with every new choice, so older ones stop waiting

const NO_ANSWER = 'KaraBuddy is not running. Start it again, then reload this page.';
async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, { method, body: body && JSON.stringify(body) });
  } catch {
    throw new Error(NO_ANSWER);
  }
  if (res.status === 401) location.assign('/login');
  const value = await res.json();
  if (!res.ok) throw new Error(value.error);
  return value;
}

/** Send a file. Only XMLHttpRequest can tell how much of it has gone out. */
function sendFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const r = new XMLHttpRequest();
    r.open('POST', `/api/songs?name=${encodeURIComponent(file.name)}`);
    r.responseType = 'json';
    r.upload.onprogress = (e) => e.total && onProgress(e.loaded / e.total);
    r.onerror = () => reject(new Error(NO_ANSWER));
    r.onload = () => {
      if (r.status === 401) location.assign('/login');
      if (r.status < 400 && r.response) resolve(r.response);
      else reject(new Error(r.response?.error ?? 'The file could not be sent. Try again.'));
    };
    r.send(file);
  });
}

function show(el, message) {
  el.textContent = message ?? '';
  el.hidden = !message;
}

// ---------- Song list ----------

let polling = false;
async function refresh() {
  if (polling) return;
  polling = true;
  try {
    do {
      songs = await api('GET', '/api/songs');
      drawList();
      if (waitingFor && songs.find((s) => s.id === waitingFor)?.status === 'ready') open(waitingFor);
    } while (songs.some((s) => s.status === 'working') && (await sleep(500), true));
  } catch (e) {
    if (!songs.length) $('no-songs').textContent = '';
    show($('add-error'), e.message);
  } finally {
    polling = false;
  }
}

let waitingFor = null; // opens by itself once ready

const noteOf = (s) => (s.status === 'ready' ? `${keyName(s.key.tonic, s.key.mode)}, ${clock(s.duration)}`
  : s.status === 'failed' ? `${s.error} Click to remove.`
  : `${s.stage}… ${s.progress ? `${Math.round(s.progress * 100)}%` : ''}`);
function setBar(bar, progress) {
  if (progress) bar.value = progress;
  else bar.removeAttribute('value'); // starting up: moving bar, no number
}

let drawn = ''; // what the list shows now, apart from progress
function drawList() {
  const now = JSON.stringify([current?.id, songs.map(({ progress, stage, ...s }) => s)]);
  if (now === drawn) {
    songs.forEach((s, i) => {
      if (s.status !== 'working') return;
      const li = $('songs').children[i];
      li.querySelector('small').textContent = noteOf(s);
      setBar(li.querySelector('progress'), s.progress);
    });
    return;
  }
  drawn = now;
  $('no-songs').textContent = 'Songs you add appear here.';
  $('no-songs').hidden = songs.length > 0;
  $('songs').replaceChildren(...songs.map((s) => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    const badge = document.createElement('span'), words = document.createElement('span'), sound = document.createElement('canvas');
    const title = document.createElement('b');
    const note = document.createElement('small');
    title.textContent = s.title;
    note.textContent = noteOf(s);
    if (s.status === 'ready') {
      badge.textContent = NOTES[s.key.tonic] + (s.key.mode === 'minor' ? 'm' : '');
      button.onpointerenter = (e) => e.pointerType === 'mouse' && home.show(s.key);
      button.onfocus = () => button.matches(':focus-visible') && home.show(s.key);
    }
    badge.className = 'badge';
    words.className = 'words';
    words.append(title, note);
    button.append(badge, words, sound);
    if (s.status === 'working') {
      const bar = document.createElement('progress');
      setBar(bar, s.progress);
      button.append(bar);
    }
    button.disabled = s.status === 'working';
    button.setAttribute('aria-current', s.id === current?.id);
    button.onclick = () => (s.status === 'failed' ? remove(s) : !isSinging() && s.id === current?.id && !player.error ? showSong() : open(s.id));
    li.className = s.status;
    li.append(button);
    li.dataset.id = s.id;
    return li;
  }));
  drawSongPages();
  drawSounds();
}

/** The home page shows each song's own sound diagram behind its name. */
function drawSounds() {
  onScreen.disconnect();
  for (const li of $('songs').children) {
    if (li.className !== 'ready') continue;
    const peaks = peaksOf.get(li.dataset.id);
    if (peaks) drawBars(li.querySelector('canvas'), peaks);
    else onScreen.observe(li);
  }
}
const onScreen = new IntersectionObserver((seen) => {
  for (const { target, isIntersecting } of seen) {
    if (!isIntersecting) continue;
    onScreen.unobserve(target);
    loadPeaks(target.dataset.id).then((peaks) => drawBars(target.querySelector('canvas'), peaks), () => {}); // only decoration
  }
});

// On phones the list continues on more screens to the right instead of scrolling down.
function drawSongPages() {
  const list = $('songs'), pages = Math.round(list.scrollWidth / list.clientWidth) || 1, page = Math.round(list.scrollLeft / list.clientWidth) || 0;
  $('song-pages').hidden = pages < 2;
  $('songs-page').textContent = `${page + 1} of ${pages}`;
  $('songs-prev').disabled = page === 0;
  $('songs-next').disabled = page >= pages - 1;
}
const turnSongs = (by) => $('songs').scrollBy({ left: by * $('songs').clientWidth, behavior: glide() });
$('songs-prev').onclick = () => turnSongs(-1);
$('songs-next').onclick = () => turnSongs(1);
$('songs').addEventListener('scroll', drawSongPages);
new ResizeObserver(drawSongPages).observe($('songs'));

async function add(action) {
  show($('add-error'));
  try {
    waitingFor = (await action()).id;
  } catch (e) {
    show($('add-error'), e.message);
  }
  refresh();
}

let sending = Promise.resolve(); // files go one after another
function addFiles(files) {
  sending = sending.then(async () => {
    for (const [i, f] of files.entries()) {
      $('sending-name').textContent = `Sending ${files.length > 1 ? `${i + 1} of ${files.length}: ` : ''}${f.name}`;
      drawSending(0);
      await add(() => sendFile(f, drawSending));
    }
    $('sending').hidden = true;
    $('file-text').hidden = false;
  });
  return sending;
}
function drawSending(progress) {
  $('sending').hidden = false;
  $('file-text').hidden = true;
  $('sending-percent').textContent = `${Math.round(progress * 100)}%`;
  setBar($('sending-bar'), progress);
}

$('link-form').onsubmit = (e) => {
  e.preventDefault();
  const url = $('link').value.trim();
  add(async () => {
    const song = await api('POST', '/api/songs/link', { url });
    $('link').value = '';
    return song;
  });
};
$('file').onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  addFiles(files);
};

let dragDepth = 0;
const dragging = (e) => e.dataTransfer?.types.includes('Files');
addEventListener('dragenter', (e) => { if (dragging(e)) { dragDepth++; $('drop').hidden = false; } });
addEventListener('dragleave', (e) => { if (dragging(e) && --dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
addEventListener('dragover', (e) => { if (dragging(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!dragging(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('drop').hidden = true;
  addFiles([...e.dataTransfer.files]);
});

async function remove(song) {
  if (song.status === 'ready' && !confirm(`Delete "${song.title}" from KaraBuddy? Your original file is not touched.`)) return;
  if (song.id === current?.id) close();
  await api('DELETE', `/api/songs/${song.id}`).catch((e) => show($('add-error'), e.message));
  localStorage.removeItem(`shift:${song.id}`);
  localStorage.removeItem(`vocals:${song.id}`);
  refresh();
}

// ---------- Home page and phone screens ----------

const isSinging = () => document.body.classList.contains('singing');
const home = createHome($('lights'), {
  onKey(tonic) {
    const name = document.createElement('b'); // a new element, so its entrance plays again
    name.id = 'hero-key';
    name.textContent = NOTES[tonic];
    $('hero-key').replaceWith(name);
  },
  onPress: (pitch) => soundKey(pitch),
});

/** On phones the home page keeps its look while it slides away. On wide windows it turns into the side bar. */
function drawPlace() {
  document.body.classList.toggle('home', phone.matches || !isSinging());
  if (isSinging()) home.stop();
  else home.start();
  drawSounds();
}
phone.addEventListener('change', drawPlace);

// The browser's and the phone's own back button must return to the songs, not leave KaraBuddy.
history.replaceState(null, '');
function showSong() {
  document.body.classList.add('singing');
  drawPlace();
  if (!history.state?.singing) history.pushState({ singing: true }, '');
}
function showSongs() {
  document.body.classList.remove('singing');
  drawPlace();
  player.pause(); // its controls are out of sight
}
const leaveSong = () => (history.state?.singing ? history.back() : showSongs());
addEventListener('popstate', () => (history.state?.singing && current ? showSong() : showSongs()));
$('back').onclick = leaveSong;
$('logo').onclick = () => isSinging() && leaveSong();

const screens = $('screens');
const showScreen = (n, behavior = glide()) => screens.scrollTo({ left: n * screens.clientWidth, behavior });
$('to-sing').onclick = () => showScreen(0);
$('to-tune').onclick = () => showScreen(1);
screens.addEventListener('scroll', () => {
  const n = Math.round(screens.scrollLeft / screens.clientWidth);
  $('to-sing').setAttribute('aria-current', n === 0);
  $('to-tune').setAttribute('aria-current', n === 1);
});

// ---------- Sound diagram and its play buttons ----------

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const wave = $('wave');
const peaksOf = new Map(); // song id -> loudness from start to end
async function loadPeaks(id) {
  if (!peaksOf.has(id)) peaksOf.set(id, (await api('GET', `/api/songs/${id}/wave`)).peaks);
  return peaksOf.get(id);
}

/** Video or diagram. Songs without video always show the diagram. */
function drawView() {
  const audio = !current.hasVideo, diagram = audio || localStorage.getItem('view') === 'wave';
  $('view').classList.toggle('audio', audio);
  $('view').classList.toggle('wave', diagram);
  $('switch').hidden = audio;
  $('switch').title = diagram ? 'Show the video' : 'Show the sound diagram';
  $('switch').setAttribute('aria-label', $('switch').title);
  drawWave();
  if (diagram) loadWave();
}
$('switch').onclick = () => {
  localStorage.setItem('view', $('view').classList.contains('wave') ? 'video' : 'wave');
  drawView();
};

async function loadWave() {
  const { id } = current;
  if (peaksOf.has(id)) return;
  $('wave-note').textContent = 'Drawing the sound…';
  let note = '';
  try {
    await loadPeaks(id);
  } catch {
    note = 'The diagram could not be drawn, but you can still click here to move in the song.';
  }
  if (id !== current?.id) return;
  $('wave-note').textContent = note;
  drawWave();
}

function drawWave() {
  drawBars(wave.querySelector('canvas'), peaksOf.get(current?.id));
}
function drawBars(canvas, peaks) {
  const { clientWidth: w, clientHeight: h } = canvas, scale = devicePixelRatio;
  if (!w || !h) return; // not on screen
  canvas.width = w * scale;
  canvas.height = h * scale;
  if (!peaks) return;
  const c = canvas.getContext('2d');
  c.scale(scale, scale);
  c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--home');
  const bars = Math.floor(w / 3); // 2 wide with a gap of 1
  for (let i = 0; i < bars; i++) {
    const part = peaks.slice(Math.floor((i / bars) * peaks.length), Math.max(Math.floor(((i + 1) / bars) * peaks.length), Math.floor((i / bars) * peaks.length) + 1));
    const tall = Math.max(1.5, Math.max(...part) * h);
    c.fillRect((i / bars) * w, (h - tall) / 2, 2, tall);
  }
}
new ResizeObserver(drawWave).observe(wave);

function drawPlayhead() {
  if (player.readyState) wave.style.setProperty('--at', `${(player.currentTime / player.duration) * 100}%`); // stays put while a new key loads
}
const share = (e) => { // where the pointer is, from 0 to 1
  const { left, width } = wave.getBoundingClientRect();
  return Math.min(1, Math.max(0, (e.clientX - left) / width));
};
const goTo = (time) => { if (player.duration) player.currentTime = Math.min(player.duration, Math.max(0, time)); };
wave.onclick = (e) => goTo(share(e) * player.duration);
wave.onpointermove = (e) => {
  if (e.pointerType !== 'mouse' || !player.duration) return;
  const at = share(e), line = $('hover');
  line.hidden = false;
  line.style.left = `${at * 100}%`;
  line.classList.toggle('left', at > 0.8); // keeps the time inside the diagram
  line.firstChild.textContent = clock(at * player.duration);
};
wave.onpointerleave = () => { $('hover').hidden = true; };
wave.onkeydown = (e) => {
  const to = { ArrowLeft: player.currentTime - 5, ArrowRight: player.currentTime + 5, Home: 0, End: player.duration }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  goTo(to);
};

function drawTransport() {
  const length = player.duration || 0; // not known until the song is loaded
  for (const id of ['rewind', 'forward']) $(id).disabled = !length;
  $('toggle').disabled = !player.getAttribute('src'); // some phones only load a song after play is pressed
  $('transport').classList.toggle('playing', !player.paused);
  $('toggle').setAttribute('aria-label', player.paused ? 'Play' : 'Pause');
  wave.setAttribute('aria-valuemax', Math.round(length));
  wave.setAttribute('aria-valuenow', Math.round(player.currentTime));
  wave.setAttribute('aria-valuetext', clock(player.currentTime));
  $('time').textContent = clock(player.currentTime);
  $('length').textContent = clock(length);
  $('volume').value = player.muted ? 0 : player.volume;
}
for (const e of ['loadstart', 'play', 'pause', 'ended', 'timeupdate', 'seeking', 'loadedmetadata', 'durationchange', 'emptied', 'volumechange']) player.addEventListener(e, drawTransport);
$('rewind').onclick = () => goTo(player.currentTime - 5);
$('forward').onclick = () => goTo(player.currentTime + 5);
$('toggle').onclick = () => (player.paused ? player.play().catch((e) => { if (e.name !== 'AbortError') show($('play-error'), 'This song could not be played. Try opening it again.'); }) : player.pause());
$('volume').oninput = (e) => { player.muted = false; player.volume = Number(e.target.value); };
drawTransport();

// ---------- Progress of the open song ----------

let preparing = null; // { text, progress } while KaraBuddy makes a new version
let slow = false; // the phone has been waiting for the song itself for a moment
let slowTimer = 0;
let asleep = false; // the phone saves data and waits for play to be pressed

function drawWorking() {
  const job = preparing ?? (slow && phone.matches ? { text: 'Loading the song…' } : null);
  $('working').hidden = !job;
  if (!job) return;
  $('working-text').textContent = job.text;
  setBar($('working-bar'), job.progress);
}
function prepare(job) {
  preparing = job;
  drawWorking();
}

function drawLoading(e) {
  if (e.type === 'loadstart' || e.type === 'play') asleep = false;
  if (e.type === 'suspend' && !player.readyState) asleep = true;
  const { readyState, paused, currentTime, duration, buffered } = player;
  const waiting = player.getAttribute('src') && !player.error && !asleep && (readyState < 1 || (!paused && readyState < 3));
  if (!waiting) {
    clearTimeout(slowTimer);
    slowTimer = 0;
    slow = false;
  } else if (!slowTimer) {
    slowTimer = setTimeout(() => { slow = true; drawWorking(); }, 400); // short waits would only flicker
  }
  drawWorking();

  let from = 0, to = 0; // the loaded part around the current time
  for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= currentTime + 0.5 && buffered.end(i) >= currentTime) [from, to] = [buffered.start(i), buffered.end(i)];
  $('loaded').style.left = `${(from / duration) * 100 || 0}%`;
  $('loaded').style.width = `${((to - from) / duration) * 100 || 0}%`;
}
for (const e of ['loadstart', 'suspend', 'progress', 'loadedmetadata', 'canplay', 'waiting', 'playing', 'play', 'pause', 'seeking', 'seeked', 'timeupdate', 'emptied', 'error']) player.addEventListener(e, drawLoading);
player.addEventListener('error', () => {
  if (player.getAttribute('src')) show($('play-error'), 'The song stopped loading. Check your connection, then open the song again.');
});

// ---------- Player ----------

const keyName = (tonic, mode) => `${NOTES[tonic]} ${mode}`;
const picked = (name) => document.querySelector(`[name=${name}]:checked`).value;
const choice = () => ({ semitones: shift, style: picked('style'), vocals: picked('vocals') === 'on' });

function open(id) {
  waitingFor = null;
  prepare(null);
  current = songs.find((s) => s.id === id);
  const saved = Number(localStorage.getItem(`shift:${id}`));
  shift = Number.isInteger(saved) && Math.abs(saved) <= MAX ? saved : 0; // remembers your key per song
  document.querySelector(`[name=vocals][value=${localStorage.getItem(`vocals:${id}`) === 'off' ? 'off' : 'on'}]`).checked = true;
  player.pause();
  player.removeAttribute('src');
  player.load();
  $('save-video').hidden = !current.hasVideo;
  $('title').textContent = current.title;
  $('stage').hidden = false;
  $('lyrics-tools').open = false;
  showScreen(0, 'instant');
  showSong();
  wave.style.setProperty('--at', '0%');
  $('wave-note').textContent = '';
  drawView();
  drawList();
  drawKeys();
  play({ from: 0 });
  loadLyrics();
}

function close() {
  request++;
  lyricsRequest++;
  lyrics = null;
  current = null;
  prepare(null);
  player.pause();
  player.removeAttribute('src');
  player.load();
  $('stage').hidden = true;
  leaveSong();
}

function drawKeys() {
  const { tonic, mode } = current.key;
  const target = transpose(tonic, shift);
  $('pick-key').replaceChildren(...Array.from({ length: 2 * MAX + 1 }, (_, i) => {
    const by = i - MAX;
    return new Option(`${NOTES[transpose(tonic, by)]}${mode === 'minor' ? 'm' : ''}   ${by ? signed(by) : 'original'}`, by, false, by === shift);
  }));
  $('now-key').textContent = NOTES[target] + (mode === 'minor' ? 'm' : '');
  $('now-shift').textContent = shift ? `${signed(shift)} semitone${Math.abs(shift) === 1 ? '' : 's'}` : 'Original key';
  $('down').disabled = shift <= -MAX;
  $('up').disabled = shift >= MAX;
  $('reset').disabled = shift === 0;
  drawPiano(tonic, target);
}

let speaker; // made on the first press: browsers allow sound only after one
const keySounds = new Map(); // pitch -> AudioBuffer
function soundKey(pitch) {
  speaker ??= new AudioContext();
  speaker.resume(); // phones pause it when the page was in the background
  if (!keySounds.has(pitch)) {
    const samples = pianoSound(pitch, speaker.sampleRate);
    const buffer = speaker.createBuffer(1, samples.length, speaker.sampleRate);
    buffer.copyToChannel(samples, 0);
    keySounds.set(pitch, buffer);
  }
  const source = speaker.createBufferSource(), gain = speaker.createGain();
  source.buffer = keySounds.get(pitch);
  gain.gain.value = player.muted ? 0 : player.volume; // as loud as the song
  source.connect(gain).connect(speaker.destination);
  source.start();
}

/** Move the song to a key and play that key's note, also past the ends of the piano on screen. */
function pressKey(move) {
  soundKey(pianoKeys(current.key.tonic).find((k) => k.move === 0).pitch + move);
  setShift(move);
}

/** The song's own key is in the middle, so the keys are only laid out again when it is corrected. */
function drawPiano(tonic, target) {
  const piano = $('piano'), keys = pianoKeys(tonic);
  if (piano.dataset.tonic !== String(tonic)) {
    piano.dataset.tonic = tonic;
    const whites = keys.filter((k) => !k.black).length;
    piano.replaceChildren(...keys.map(({ note, move, at, black }) => {
      const key = document.createElement('button');
      key.append(NOTES[note], document.createElement('small'));
      key.className = black ? 'black' : 'white';
      key.classList.toggle('home', move === 0);
      if (black) key.style.left = `${((at + whites / 2) / whites) * 100}%`;
      key.onclick = () => pressKey(move);
      return key;
    }));
  }
  const reachable = keys.some((k) => k.move === shift);
  keys.forEach(({ note, move }, i) => {
    const key = piano.children[i];
    const pressed = reachable ? move === shift : note === target; // + and − go further than the piano
    const by = signed(pressed ? shift : move);
    key.querySelector('small').textContent = by;
    key.setAttribute('aria-pressed', pressed);
    key.setAttribute('aria-label', `${NOTES[note]}, ${by}${move === 0 ? ', original key' : ''}`);
  });
}

function setShift(n) {
  if (n === shift || Math.abs(n) > MAX) return;
  shift = n;
  localStorage.setItem(`shift:${current.id}`, n);
  drawKeys();
  play({ wait: 350 });
}

/** Ask for a copy until it is ready. Returns null if `alive()` turns false meanwhile. */
async function makeVersion(id, want, onProgress, alive = () => true) {
  for (;;) {
    const v = await api('POST', `/api/songs/${id}/versions`, want);
    if (!alive()) return null;
    if (v.status === 'ready') return v.url;
    onProgress(v.progress, v.stage);
    await sleep(300);
    if (!alive()) return null;
  }
}

/** Switch the player to the chosen key. The current sound keeps playing until the new one is ready. */
async function play({ from, wait = 0 } = {}) {
  const mine = ++request;
  const alive = () => mine === request;
  show($('play-error'));
  await sleep(wait); // lets quick − − − clicks settle
  if (!alive()) return;
  const name = $('now-key').textContent;
  try {
    const url = await makeVersion(current.id, choice(), (p, stage) => {
      const percent = p ? ` ${Math.round(p * 100)}%` : '';
      prepare({ text: (stage === 'vocals' ? 'Removing vocals, once per song…' : `Preparing ${name}…`) + percent, progress: p });
    }, alive);
    if (!url) return;
    prepare(null);
    if (player.getAttribute('src') === url) return;
    const at = from ?? player.currentTime;
    const wasPlaying = !player.paused;
    player.src = url;
    player.addEventListener('loadedmetadata', () => {
      player.currentTime = at;
      if (wasPlaying) player.play().catch(() => {});
    }, { once: true });
  } catch (e) {
    if (!alive()) return;
    prepare(null);
    show($('play-error'), e.message);
  }
}

async function saveAs(button, format) {
  const label = button.textContent;
  button.disabled = true;
  show($('play-error'));
  try {
    const url = await makeVersion(current.id, { ...choice(), format }, (p, stage) => {
      button.textContent = `${stage === 'vocals' ? 'Removing vocals' : 'Saving'} ${Math.round(p * 100)}%`;
    });
    const a = document.createElement('a');
    a.href = `${url}?download=1`;
    a.download = '';
    a.click();
  } catch (e) {
    show($('play-error'), e.message);
  }
  button.textContent = label;
  button.disabled = false;
}

// ---------- Lyrics ----------

let lyrics = null;
let lyricsRequest = 0;
let shown = null; // index of the line on screen, so the page only changes when the line does
const LEAD = 0.25; // seconds: singers need the line just before they sing it
const lyricsOn = () => localStorage.getItem('lyrics') !== 'off';

// The same lines as captions, used in full screen where the page itself is hidden.
const captions = player.addTextTrack('captions', 'Lyrics');
captions.mode = 'hidden';
const inFullScreen = () => { captions.mode = document.fullscreenElement === player && lyricsOn() ? 'showing' : 'hidden'; };
document.addEventListener('fullscreenchange', inFullScreen);

async function loadLyrics(start = (url) => api('GET', url)) {
  if (!lyricsOn()) return setLyrics(null);
  $('lyrics-results').replaceChildren();
  $('lyrics-query').value = '';
  const mine = ++lyricsRequest, { id } = current;
  const url = `/api/songs/${id}/lyrics`;
  setLyrics(null, 'Finding the lyrics…', true);
  try {
    let found = await start(url);
    while (mine === lyricsRequest && found.status === 'working') {
      setLyrics(null, found.stage === 'timing' ? 'Matching the lyrics to the singing…' : 'Finding the lyrics…', true);
      await sleep(500);
      if (mine === lyricsRequest) found = await api('GET', url);
    }
    if (mine !== lyricsRequest) return;
    if (found.status === 'none') setLyrics(null, 'No lyrics found. You can search for them in the lyrics options.');
    else setLyrics(found);
  } catch (e) {
    if (mine === lyricsRequest) setLyrics(null, e.message);
  }
}

function setLyrics(value, note = '', loading = false) {
  lyrics = value;
  $('lyrics').classList.toggle('loading', loading);
  $('lines').hidden = $('lyrics-note').hidden = !lyricsOn();
  $('lyrics-switch').setAttribute('aria-pressed', lyricsOn());
  $('lyrics-switch').title = lyricsOn() ? 'Hide the lyrics' : 'Show the lyrics';
  $('lyrics-switch').setAttribute('aria-label', $('lyrics-switch').title);
  $('lyrics-tools').hidden = !lyricsOn();
  $('lyrics-note').textContent = value?.timing === 'unsure' && value.lines.length ? 'The timing may be off for this recording. You can move it in the lyrics options.' : note;
  $('source-text').textContent = value ? `Lyrics: ${value.track} – ${value.artist}` : 'Lyrics options';
  $('timing').hidden = !value?.lines.length;
  $('lines').classList.toggle('plain', !!value && !value.lines.length);
  $('lines').replaceChildren();
  shown = null;
  reading = false;
  if (value && !value.lines.length) $('lines').textContent = value.plain; // no times known: just show the words
  if (value?.lines.length) $('timing-text').textContent = `Moved ${value.offset < 0 ? '−' : '+'}${Math.abs(value.offset).toFixed(1)} s`;
  makeCaptions();
  drawLines();
}

function makeCaptions() {
  captions.mode = 'hidden'; // cues can't be changed while the track is off
  for (const cue of [...captions.cues]) captions.removeCue(cue);
  lyrics?.lines.forEach(({ t, text }, i) => {
    const from = Math.max(0, t + lyrics.offset - LEAD), to = (lyrics.lines[i + 1]?.t ?? t + 6) + lyrics.offset - LEAD;
    if (text && to > from) captions.addCue(new VTTCue(from, to, text));
  });
  inFullScreen();
}

function drawLines() {
  if (!lyrics?.lines.length || (!player.readyState && shown !== null)) return; // stays put while a new key loads
  const { lines, offset } = lyrics;
  const time = player.currentTime - offset + LEAD;
  let now = -1;
  while (now + 1 < lines.length && lines[now + 1].t <= time) now++;
  if (now === shown) return;
  shown = now;
  const singing = now >= 0 && !!lines[now].text;
  const mark = singing ? 'now sung' : 'now';
  const box = $('lines');
  if (!box.children.length) box.replaceChildren(...lines.map(lineOf));
  const next = singing ? now : lines.findIndex((l, i) => i > now && l.text);
  [...box.children].forEach((p, i) => { p.className = i === next ? mark : ''; });
  if (!reading) toCurrentLine();
}
function lineOf({ t, text }) {
  const p = document.createElement('p');
  p.textContent = text;
  p.hidden = !text; // a pause in the singing
  p.onclick = () => {
    clearTimeout(readingTimer);
    reading = false; // chosen, so follow the song again
    goTo(t + lyrics.offset);
    toCurrentLine();
  };
  return p;
}
function toCurrentLine(behavior = glide()) {
  const box = $('lines'), p = box.querySelector('.now');
  if (p) box.scrollTo({ top: p.offsetTop - (box.clientHeight - p.offsetHeight) / 2, behavior });
}

// Someone looking through the lyrics is left alone until they have stopped for a moment.
const READING_MS = 3000;
let reading = false;
let held = false; // a finger is resting on the lyrics
let readingTimer;
function keepReading() {
  clearTimeout(readingTimer);
  if (held) return;
  readingTimer = setTimeout(() => {
    reading = false;
    toCurrentLine();
  }, READING_MS);
}
for (const e of ['touchstart', 'mousedown', 'wheel', 'keydown']) $('lines').addEventListener(e, () => {
  reading = true;
  if (e === 'touchstart') held = true;
  keepReading();
}, { passive: true });
for (const e of ['touchend', 'touchcancel']) $('lines').addEventListener(e, () => { held = false; keepReading(); });
$('lines').addEventListener('scroll', () => { if (reading) keepReading(); }); // still gliding after a flick
new ResizeObserver(() => { if (!reading) toCurrentLine('instant'); }).observe($('lines'));

(function follow() { drawLines(); drawPlayhead(); requestAnimationFrame(follow); })();
player.addEventListener('timeupdate', drawLines); // keeps going when the page is in the background

async function moveLyrics(by) {
  const mine = lyrics;
  const offset = Math.round((mine.offset + by) * 10) / 10;
  setLyrics({ ...mine, offset, timing: 'you' });
  try {
    await api('PATCH', `/api/songs/${current.id}/lyrics`, { offset });
  } catch (e) {
    $('lyrics-note').textContent = e.message;
  }
}
$('earlier').onclick = () => moveLyrics(-0.5);
$('later').onclick = () => moveLyrics(0.5);

$('lyrics-form').onsubmit = async (e) => {
  e.preventDefault();
  const list = $('lyrics-results');
  list.textContent = 'Searching…';
  try {
    const results = await api('GET', `/api/lyrics?${new URLSearchParams({ q: $('lyrics-query').value })}`);
    if (!results.length) list.textContent = 'Nothing found. Try only the song name.';
    else list.replaceChildren(...results.map((r) => {
      const li = document.createElement('li'), button = document.createElement('button'), note = document.createElement('small');
      note.textContent = `${r.artist}, ${Math.floor(r.duration / 60)}:${String(Math.round(r.duration % 60)).padStart(2, '0')}${r.synced ? '' : ', words only'}`;
      button.append(r.track, note);
      button.onclick = () => {
        list.replaceChildren();
        loadLyrics((url) => api('POST', url, { choice: r.id }));
      };
      li.append(button);
      return li;
    }));
  } catch (err) {
    list.textContent = err.message;
  }
};

// ---------- Controls ----------

$('pick-key').onchange = (e) => setShift(Number(e.target.value));
$('down').onclick = () => pressKey(shift - 1);
$('up').onclick = () => pressKey(shift + 1);
$('reset').onclick = () => pressKey(0);
$('save-mp3').onclick = (e) => saveAs(e.target, 'mp3');
$('save-video').onclick = (e) => saveAs(e.target, 'play');
$('delete').onclick = () => remove(current);
for (const r of document.querySelectorAll('[name=style]')) r.onchange = () => shift && play();
$('lyrics-switch').onclick = () => {
  localStorage.setItem('lyrics', lyricsOn() ? 'off' : 'on');
  if (lyricsOn() && !lyrics) loadLyrics();
  else setLyrics(lyrics);
};
for (const r of document.querySelectorAll('[name=vocals]')) r.onchange = () => {
  localStorage.setItem(`vocals:${current.id}`, r.value);
  play();
};

// Only offered on this computer; visitors from the internet get "not found" here.
const showAccess = ({ passwordSet }) => {
  $('online').hidden = false;
  $('access-note').textContent = passwordSet ? 'A password is set. Saving a new one signs everyone out.' : 'No password yet, so nobody can get in from the internet.';
};
api('GET', '/api/access').then(showAccess, () => {});
$('access-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    showAccess(await api('POST', '/api/access', { password: $('new-password').value }));
    $('new-password').value = '';
    $('access-note').textContent = 'Saved. Anyone signed in before has been signed out.';
  } catch (err) {
    $('access-note').textContent = err.message;
  }
};

refresh();
drawPlace();
