import { NOTES, transpose, pianoKeys, pianoSound, relativeKey } from '/music.js';
import { createHome } from '/home.js';
import { findSongs } from '/find.js';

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
  const listed = findSongs(songs, $('find').value);
  const now = JSON.stringify([current?.id, songs.length, listed.map(({ progress, stage, ...s }) => s)]);
  if (now === drawn) {
    listed.forEach((s, i) => {
      if (s.status !== 'working') return;
      const li = $('songs').children[i];
      li.querySelector('small').textContent = noteOf(s);
      setBar(li.querySelector('progress'), s.progress);
    });
    return;
  }
  drawn = now;
  $('find-box').hidden = !songs.length;
  $('no-songs').textContent = songs.length ? 'No song has that name.' : 'Songs you add appear here.';
  $('no-songs').hidden = listed.length > 0;
  $('songs').replaceChildren(...listed.map((s) => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    const badge = document.createElement('span'), words = document.createElement('span'), sound = document.createElement('canvas');
    const title = document.createElement('b');
    const note = document.createElement('small');
    title.textContent = s.title;
    note.textContent = noteOf(s);
    if (s.status === 'ready') {
      badge.textContent = shortName(s.key);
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

$('find').oninput = () => {
  drawList();
  $('songs').scrollTo({ left: 0, top: 0, behavior: 'instant' });
};
$('find').onkeydown = (e) => { if (e.key === 'Enter') $('find').blur(); }; // puts a phone's keyboard away
function showAllSongs() {
  $('find').value = '';
  document.body.classList.remove('finding');
}
// On phones the list moves to the top meanwhile, clear of the keyboard. It moves back a moment
// after the search is left, so that a song being pressed doesn't slip away from under the finger.
$('find').onfocus = () => document.body.classList.add('finding');
$('find').onblur = () => setTimeout(() => {
  if (!$('find').value && document.activeElement !== $('find')) document.body.classList.remove('finding');
}, 400);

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
  showAllSongs(); // or the new song might not be in the list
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
  localStorage.removeItem(`timing:${song.id}`);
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

/** Songs without video always show the diagram. With the diagram, only the sound is loaded, to save data. */
const showsDiagram = () => !current.hasVideo || localStorage.getItem('view') === 'wave';
function drawView() {
  const audio = !current.hasVideo, diagram = showsDiagram();
  $('view').classList.toggle('audio', audio);
  $('view').classList.toggle('wave', diagram);
  $('switch').hidden = audio;
  $('switch').title = diagram ? 'Show the video' : 'Show the sound diagram and load only the sound (saves data)';
  $('switch').setAttribute('aria-label', $('switch').title);
  drawWave();
  if (diagram) loadWave();
}
$('switch').onclick = () => {
  localStorage.setItem('view', $('view').classList.contains('wave') ? 'video' : 'wave');
  drawView();
  play();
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
const shortName = ({ tonic, mode }) => NOTES[tonic] + (mode === 'minor' ? 'm' : '');
const picked = (name) => document.querySelector(`[name=${name}]:checked`).value;
const choice = () => ({ semitones: shift, style: picked('style'), vocals: picked('vocals') === 'on' });

function open(id) {
  waitingFor = null;
  arriving = null;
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
  keyNote = '';
  showAllSongs();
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
  arriving = null;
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
    return new Option(`${shortName({ tonic: transpose(tonic, by), mode })}   ${by ? signed(by) : 'original'}`, by, false, by === shift);
  }));
  const other = relativeKey({ tonic: target, mode });
  $('now-key').textContent = shortName({ tonic: target, mode });
  $('other-key').textContent = shortName(other);
  $('flip').title = `Switch to ${keyName(other.tonic, other.mode)}, which has the same notes`;
  $('flip').setAttribute('aria-label', $('flip').title);
  $('now-shift').textContent = listening.has(current.id) ? 'Listening…' : keyNote ? keyNote : shift ? `${signed(shift)} semitone${Math.abs(shift) === 1 ? '' : 's'}` : current.keySource === 'unsure' ? 'Original key (not sure)' : 'Original key';
  $('down').disabled = shift <= -MAX;
  $('up').disabled = shift >= MAX;
  $('reset').hidden = shift === 0;
  $('wrong-key').hidden = shift !== 0;
  $('right-key').value = `${tonic} ${mode}`;
  $('recheck').classList.toggle('listening', listening.has(current.id));
  $('recheck').disabled = listening.has(current.id);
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

/** Play a key's note, also past the ends of the piano on screen. */
const soundMove = (move) => soundKey(pianoKeys(current.key.tonic).find((k) => k.move === 0).pitch + move);
function pressKey(move) {
  soundMove(move);
  setShift(move);
}

// ---------- The key's name is a wheel: swipe it up or down to switch between major and minor ----------

const keyWheel = $('now');
let pull = null; // { id, y, by } while a finger or the mouse holds the name; `by` is how far it has moved
let pulled = false; // that press was a swipe, so it must not open the list of keys as well

let byMouse = false; // what pressed it last
let keySaved = Promise.resolve();
const listening = new Set(); // ids of songs whose key is being found again
let keyNote = ''; // shown for a moment instead of "Original key"

function drawNewKey(id, key, keySource) {
  songs = songs.map((s) => (s.id === id ? { ...s, key, keySource } : s));
  if (current?.id === id) {
    Object.assign(current, { key, keySource });
    drawKeys();
  }
  drawList();
}
/** Correct the name of the song's own key. The song itself doesn't change. */
function chooseKey(key) {
  const { id } = current;
  keyNote = '';
  drawNewKey(id, key, 'you');
  // One after another, so the last choice is the one that is kept.
  keySaved = keySaved.then(() => api('PATCH', `/api/songs/${id}`, key)).catch((e) => show($('play-error'), e.message));
}

/** Name the key the other way. The song sounds the same: both have the same notes. */
function flipKey(up, from = 0) {
  const height = $('key-wheel').clientHeight, way = up ? -1 : 1;
  chooseKey(relativeKey(current.key));
  soundMove(shift);
  if (glide() === 'smooth') {
    const slide = (el, a, b) => el.animate([{ transform: `translateY(${a}px)` }, { transform: `translateY(${b}px)` }], { duration: 260, easing: 'cubic-bezier(.2, .8, .3, 1)' });
    slide($('now-key'), from - way * height, 0);
    slide($('other-key'), from, way * height);
  }
}
function drawPull() {
  const by = pull?.by ?? 0;
  $('now-key').style.transform = by ? `translateY(${by}px)` : '';
  $('other-key').style.transform = by ? `translateY(${by - Math.sign(by) * $('key-wheel').clientHeight}px)` : '';
}
keyWheel.onpointerdown = (e) => {
  pulled = false;
  byMouse = e.pointerType === 'mouse';
  if (e.isPrimary && e.button === 0 && !e.target.closest('button')) pull = { id: e.pointerId, y: e.clientY, by: 0 };
};
keyWheel.onpointermove = (e) => {
  if (e.pointerId !== pull?.id) return;
  const by = e.clientY - pull.y, height = $('key-wheel').clientHeight;
  if (!pulled && Math.abs(by) < 6) return; // a tap is never perfectly still
  if (!pulled) keyWheel.setPointerCapture(e.pointerId);
  pulled = true;
  pull.by = Math.max(-height, Math.min(height, by));
  drawPull();
};
const letGo = (e) => {
  if (e.pointerId !== pull?.id) return;
  const { by } = pull;
  pull = null;
  drawPull();
  if (e.type === 'pointerup' && Math.abs(by) > $('key-wheel').clientHeight * 0.3) flipKey(by < 0, by);
};
keyWheel.onpointerup = keyWheel.onpointercancel = letGo;
keyWheel.addEventListener('touchmove', (e) => { if (pulled && e.cancelable) e.preventDefault(); }, { passive: false }); // no tap afterwards
// A mouse opens the list as soon as it is pressed, which would leave no time to pull. Fingers open it by tapping, as usual.
$('pick-key').onmousedown = (e) => { if (byMouse && $('pick-key').showPicker) e.preventDefault(); };
$('pick-key').onclick = (e) => {
  if (pulled) return e.preventDefault();
  if (byMouse && e.detail && $('pick-key').showPicker) {
    $('pick-key').focus({ focusVisible: false });
    $('pick-key').showPicker();
  }
};
$('flip').onclick = () => flipKey(true);

$('right-key').append(...['major', 'minor'].map((mode) => {
  const group = document.createElement('optgroup');
  group.label = mode === 'major' ? 'Major' : 'Minor';
  group.append(...NOTES.map((_, tonic) => new Option(shortName({ tonic, mode }), `${tonic} ${mode}`)));
  return group;
}));
$('right-key').onchange = (e) => {
  const [tonic, mode] = e.target.value.split(' ');
  chooseKey({ tonic: Number(tonic), mode });
};

$('recheck').onclick = async () => {
  const { id } = current;
  let note = '';
  show($('play-error'));
  listening.add(id);
  drawKeys();
  try {
    await keySaved;
    const { key, keySource } = await api('POST', `/api/songs/${id}/key`);
    listening.delete(id);
    note = `S-KEY hears ${shortName(key)}`; // also when nothing changes, so it is clear that it is done
    if (current?.id === id) keyNote = note;
    drawNewKey(id, key, keySource);
  } catch (e) {
    listening.delete(id);
    if (current?.id === id) {
      drawKeys();
      show($('play-error'), e.message);
    }
  }
  await sleep(4000);
  if (note && keyNote === note) {
    keyNote = '';
    if (current) drawKeys();
  }
};

/** The song's own key is in the middle, so the keys are only laid out again when that changes. */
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
  keyNote = '';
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
let arriving = null; // where to go on, and whether to play, once a new file has started loading
player.addEventListener('loadedmetadata', () => {
  if (!arriving) return;
  const { at, playing } = arriving;
  arriving = null;
  player.currentTime = at;
  if (playing) player.play().catch(() => {});
});

async function play({ from, wait = 0 } = {}) {
  const mine = ++request;
  const alive = () => mine === request;
  show($('play-error'));
  await sleep(wait); // lets quick − − − clicks settle
  if (!alive()) return;
  const name = $('now-key').textContent;
  try {
    const url = await makeVersion(current.id, { ...choice(), format: showsDiagram() ? 'sound' : 'play' }, (p, stage) => {
      const percent = p ? ` ${Math.round(p * 100)}%` : '';
      prepare({ text: (stage === 'vocals' ? 'Removing vocals, once per song…' : `Preparing ${name}…`) + percent, progress: p });
    }, alive);
    if (!url) return;
    prepare(null);
    if (player.getAttribute('src') === url) return;
    // On slow internet the file before this one may not have started yet.
    arriving = { at: from ?? arriving?.at ?? player.currentTime, playing: arriving?.playing || !player.paused };
    player.src = url;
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
let timed = false; // lines follow the song and can be pressed; otherwise only the words are shown
let shown = null; // what is marked on screen, so the page only changes when that does
let chosen = null; // index of a pressed line, marked during the moment before it starts
const LEAD = 0.25; // seconds: singers need the line just before they sing it
const GET_READY = 2; // seconds of song before a line someone jumps to, so they can come in on time
const lyricsOn = () => localStorage.getItem('lyrics') !== 'off';
const timingOn = () => localStorage.getItem(`timing:${current.id}`) !== 'off'; // per song: only some are timed wrong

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
  timed = !!value?.lines.length && timingOn();
  $('timing-choice').disabled = !value?.lines.length || !lyricsOn();
  document.querySelector(`[name=timing][value=${timingOn() ? 'on' : 'off'}]`).checked = true;
  $('lyrics').classList.toggle('loading', loading);
  $('lines').hidden = $('lyrics-note').hidden = !lyricsOn();
  $('lyrics-switch').setAttribute('aria-pressed', lyricsOn());
  $('lyrics-switch').title = lyricsOn() ? 'Hide the lyrics' : 'Show the lyrics';
  $('lyrics-switch').setAttribute('aria-label', $('lyrics-switch').title);
  $('lyrics-tools').hidden = !lyricsOn();
  $('lyrics-note').textContent = value && !value.lines.length ? 'These lyrics have no times, so you can\'t click a line to jump to it.'
    : timed && value.timing === 'unsure' ? 'The timing may be off for this recording. You can move it in the lyrics options.' : note;
  $('source-text').textContent = value ? `Lyrics: ${value.track} – ${value.artist}` : 'Lyrics options';
  $('timing').hidden = !timed;
  $('lines').classList.toggle('plain', !!value && !timed);
  $('lines').replaceChildren();
  shown = chosen = null;
  reading = false;
  if (value && !timed) $('lines').textContent = value.plain || value.lines.map((l) => l.text).join('\n');
  if (timed) $('timing-text').textContent = `Moved ${value.offset < 0 ? '−' : '+'}${Math.abs(value.offset).toFixed(1)} s`;
  makeCaptions();
  drawLines();
}

function makeCaptions() {
  captions.mode = 'hidden'; // cues can't be changed while the track is off
  for (const cue of [...captions.cues]) captions.removeCue(cue);
  if (timed) lyrics.lines.forEach(({ t, text }, i) => {
    const from = Math.max(0, t + lyrics.offset - LEAD), to = (lyrics.lines[i + 1]?.t ?? t + 6) + lyrics.offset - LEAD;
    if (text && to > from) captions.addCue(new VTTCue(from, to, text));
  });
  inFullScreen();
}

function drawLines() {
  if (!lyrics || !timed || (!player.readyState && shown !== null)) return; // stays put while a new key loads
  const { lines, offset } = lyrics;
  const time = player.currentTime - offset + LEAD;
  let now = -1;
  while (now + 1 < lines.length && lines[now + 1].t <= time) now++;
  // Going anywhere else, or reaching the line, ends the moment before a pressed line.
  if (chosen !== null && (now >= chosen || time < lines[chosen].t - GET_READY - 0.1)) chosen = null;
  const mark = `${now} ${chosen}`;
  if (mark === shown) return;
  shown = mark;
  const singing = chosen === null && now >= 0 && !!lines[now].text;
  const box = $('lines');
  if (!box.children.length) box.replaceChildren(...lines.map((line, i) => lineOf(line, i)));
  const next = chosen ?? (singing ? now : lines.findIndex((l, i) => i > now && l.text));
  [...box.children].forEach((p, i) => { p.className = i !== next ? '' : singing ? 'now sung' : 'now'; });
  if (!reading) toCurrentLine();
}
function lineOf({ t, text }, i) {
  const p = document.createElement('p');
  p.textContent = text;
  p.hidden = !text; // a pause in the singing
  p.onclick = () => {
    clearTimeout(readingTimer);
    reading = false; // chosen, so follow the song again
    goTo(t + lyrics.offset - GET_READY);
    chosen = i;
    shown = null; // the same line may be pressed again
    drawLines();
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
        localStorage.removeItem(`timing:${current.id}`); // other lyrics have their own timing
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
$('save-video').onclick = (e) => saveAs(e.target, 'video');
$('delete').onclick = () => remove(current);
for (const r of document.querySelectorAll('[name=style]')) r.onchange = () => shift && play();
for (const r of document.querySelectorAll('[name=timing]')) r.onchange = () => {
  localStorage.setItem(`timing:${current.id}`, r.value);
  setLyrics(lyrics);
};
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
