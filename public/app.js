import { NOTES, transpose, shortestShift } from '/music.js';

const $ = (id) => document.getElementById(id);
const player = $('player');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const MAX = 12;

let songs = [];
let current = null; // the open song
let shift = 0;
let request = 0; // goes up with every new choice, so older ones stop waiting

async function api(method, url, body) {
  const raw = body instanceof Blob;
  let res;
  try {
    res = await fetch(url, { method, body: raw || !body ? body : JSON.stringify(body) });
  } catch {
    throw new Error('KaraBuddy is not running. Start it again, then reload this page.');
  }
  if (res.status === 401) location.assign('/login');
  const value = await res.json();
  if (!res.ok) throw new Error(value.error);
  return value;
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
    show($('add-error'), e.message);
  } finally {
    polling = false;
  }
}

let waitingFor = null; // opens by itself once ready

function drawList() {
  $('no-songs').hidden = songs.length > 0;
  $('songs').replaceChildren(...songs.map((s) => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    const title = document.createElement('b');
    const note = document.createElement('small');
    title.textContent = s.title;
    note.textContent = s.status === 'ready' ? keyName(s.key.tonic, s.key.mode)
      : s.status === 'failed' ? `${s.error} Click to remove.`
      : `${s.stage}… ${s.progress ? `${Math.round(s.progress * 100)}%` : ''}`;
    button.append(title, note);
    button.disabled = s.status === 'working';
    button.setAttribute('aria-current', s.id === current?.id);
    button.onclick = () => (s.status === 'failed' ? remove(s) : open(s.id));
    li.className = s.status;
    li.append(button);
    return li;
  }));
}

async function add(action) {
  show($('add-error'));
  try {
    waitingFor = (await action()).id;
  } catch (e) {
    show($('add-error'), e.message);
  }
  refresh();
}

async function addFiles(files) {
  for (const f of files) await add(() => api('POST', `/api/songs?name=${encodeURIComponent(f.name)}`, f));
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
$('file').onchange = async (e) => { await addFiles([...e.target.files]); e.target.value = ''; };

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

// ---------- Player ----------

const keyName = (tonic, mode) => `${NOTES[tonic]} ${mode}`;
const picked = (name) => document.querySelector(`[name=${name}]:checked`).value;
const choice = () => ({ semitones: shift, style: picked('style'), vocals: picked('vocals') === 'on' });

function open(id) {
  waitingFor = null;
  current = songs.find((s) => s.id === id);
  const saved = Number(localStorage.getItem(`shift:${id}`));
  shift = Number.isInteger(saved) && Math.abs(saved) <= MAX ? saved : 0; // remembers your key per song
  document.querySelector(`[name=vocals][value=${localStorage.getItem(`vocals:${id}`) === 'off' ? 'off' : 'on'}]`).checked = true;
  player.pause();
  player.removeAttribute('src');
  player.load();
  player.classList.toggle('audio', !current.hasVideo);
  $('save-video').hidden = !current.hasVideo;
  $('title').textContent = current.title;
  $('welcome').hidden = true;
  $('stage').hidden = false;
  drawList();
  drawKeys();
  play({ from: 0 });
}

function close() {
  request++;
  current = null;
  player.pause();
  player.removeAttribute('src');
  player.load();
  $('stage').hidden = true;
  $('welcome').hidden = false;
}

function drawKeys() {
  const { tonic, mode } = current.key;
  const target = transpose(tonic, shift);
  $('original-text').textContent = { detected: 'Detected key', unsure: 'Best guess, check it', you: 'Original key' }[current.keySource];
  $('tonic').value = tonic;
  $('mode').value = mode;
  $('now-key').textContent = NOTES[target] + (mode === 'minor' ? 'm' : '');
  $('now-shift').textContent = shift ? `${signed(shift)} semitone${Math.abs(shift) === 1 ? '' : 's'}` : 'Original key';
  $('down').disabled = shift <= -MAX;
  $('up').disabled = shift >= MAX;
  $('reset').disabled = shift === 0;
  for (const key of $('piano').children) {
    const note = Number(key.dataset.note);
    const move = note === target ? shift : shortestShift(tonic, note);
    key.querySelector('small').textContent = signed(move);
    key.setAttribute('aria-pressed', note === target);
    key.setAttribute('aria-label', `${NOTES[note]}, ${signed(move)}${note === tonic ? ', original key' : ''}`);
    key.classList.toggle('home', note === tonic);
  }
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
      $('working').hidden = false;
      $('working-text').textContent = stage === 'vocals' ? `Removing vocals, once per song… ${p ? `${Math.round(p * 100)}%` : ''}` : `Preparing ${name}…`;
      if (p) $('working-bar').value = p;
      else $('working-bar').removeAttribute('value'); // starting up: moving bar, no number
    }, alive);
    if (!url) return;
    $('working').hidden = true;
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
    $('working').hidden = true;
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

async function correctKey() {
  const song = current;
  // Correcting the label must not change the sound, so the shift stays as it is.
  try {
    Object.assign(song, await api('PATCH', `/api/songs/${song.id}`, { tonic: Number($('tonic').value), mode: $('mode').value }));
  } catch (e) {
    show($('play-error'), e.message);
  }
  if (song === current) drawKeys();
  drawList();
}

// ---------- Controls ----------

$('tonic').append(...NOTES.map((n, i) => new Option(n, i)));
$('tonic').onchange = correctKey;
$('mode').onchange = correctKey;
$('down').onclick = () => setShift(shift - 1);
$('up').onclick = () => setShift(shift + 1);
$('reset').onclick = () => setShift(0);
$('save-mp3').onclick = (e) => saveAs(e.target, 'mp3');
$('save-video').onclick = (e) => saveAs(e.target, 'play');
$('delete').onclick = () => remove(current);
for (const r of document.querySelectorAll('[name=style]')) r.onchange = () => shift && play();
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

// Laid out from F# to F, which puts C exactly in the middle.
let whites = 0;
NOTES.forEach((_, i) => {
  const note = transpose(6, i);
  const name = NOTES[note];
  const key = document.createElement('button');
  const black = name.includes('#');
  key.className = black ? 'black' : 'white';
  key.dataset.note = note;
  key.append(name, document.createElement('small'));
  if (black) key.style.left = `${(whites / 7) * 100}%`;
  else whites++;
  key.onclick = () => setShift(shortestShift(current.key.tonic, note));
  $('piano').append(key);
});

refresh();
