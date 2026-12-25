// The home page's piano. It plays one short tune by itself, without sound, and every few
// seconds the same tune moves to another key: that is what KaraBuddy does to a song.
import { NOTES, transpose } from '/music.js';

const BLACK = new Set([1, 3, 6, 8, 10]);
const WHITES = [0, 2, 4, 5, 7, 9, 11];
const KEYS = [5, 7, 10, 2, 0, 9, 4, 8]; // the keys the tune visits: F, G, A#, D…
const BEAT = 0.36; // seconds
const REST = 1.5; // beats between two keys
// [beat, semitones above the key, beats held]
const TUNE = [
  [0, -12, 3.6], [0, 0, 1], [0.5, 4, 0.5], [1, 7, 1], [1.5, 12, 1.2], [2.5, 11, 0.5], [3, 7, 1],
  [4, -7, 3.6], [4, 9, 1], [4.5, 12, 0.5], [5, 16, 1.4], [6, 14, 0.5], [6.5, 11, 0.5], [7, 12, 2],
];
const TUNE_BEATS = 9;
const RISE = 5.5; // seconds a ribbon takes to reach the top
const GLOW = 9;

/**
 * @param {HTMLCanvasElement} canvas fills the page; the piano is at its bottom, as tall as --keys
 * @param {{ onKey(tonic: number): void, onPress(pitch: number): void }} events
 */
export function createHome(canvas, { onKey, onPress }) {
  const c = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const color = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const [ivory, ebony, accent, mint, panel] = ['--ivory', '--ebony', '--accent', '--home', '--panel'].map(color);
  let width = 0, height = 0, top = 0; // top: where the piano begins
  let keys = []; // { pitch, black, x, w, order }
  let notes = []; // { pitch, from, to, color }
  let queue = []; // notes of the tune still to come
  let visit = 0, nextTune = 0, began = 0, frame = 0;
  const now = () => performance.now() / 1000;

  function layOut() {
    const scale = Math.min(2, devicePixelRatio);
    ({ clientWidth: width, clientHeight: height } = canvas);
    if (!width || !height) return;
    canvas.width = width * scale;
    canvas.height = height * scale;
    c.setTransform(scale, 0, 0, scale, 0, 0);
    top = height - parseFloat(getComputedStyle(canvas).getPropertyValue('--keys'));
    const count = Math.ceil(width / Math.min(64, Math.max(34, width / 24))), w = width / count;
    const first = 37 - Math.floor(count / 2); // the E above middle C is in the middle
    keys = [];
    for (let i = 0; i < count; i++) {
      const at = first + i, pitch = 12 * Math.floor(at / 7) + WHITES[at % 7], order = Math.abs(i - count / 2) / count;
      keys.push({ pitch, black: false, x: i * w, w, order });
      if (i < count - 1 && BLACK.has((pitch + 1) % 12)) keys.push({ pitch: pitch + 1, black: true, x: (i + 1) * w - w * 0.3, w: w * 0.6, order });
    }
    keys.sort((a, b) => a.black - b.black); // black ones are drawn on top
    if (still.matches || frame) draw(); // resizing empties the canvas, which would show as a flash
  }

  const lowest = () => Math.min(...keys.map((k) => k.pitch)), highest = () => Math.max(...keys.map((k) => k.pitch));
  function onPiano(pitch) { // narrow screens have fewer keys: use the same note nearer the middle
    while (pitch < lowest()) pitch += 12;
    while (pitch > highest()) pitch -= 12;
    return pitch;
  }

  const strike = (pitch, seconds, shade, from = now()) => notes.push({ pitch: onPiano(pitch), from, to: from + seconds, color: shade });

  function startTune(t) {
    const tonic = KEYS[visit++ % KEYS.length], base = 60 + (tonic > 7 ? tonic - 12 : tonic);
    queue = TUNE.map(([beat, up, held]) => ({ at: t + beat * BEAT, pitch: base + up, seconds: held * BEAT, shade: up % 12 === 0 ? accent : mint }));
    nextTune = t + (TUNE_BEATS + REST) * BEAT;
    onKey(tonic);
  }

  function draw() {
    const t = now(), speed = top / RISE;
    c.clearRect(0, 0, width, height);
    const keyOf = new Map(keys.map((k) => [k.pitch, k]));
    notes = notes.filter((n) => t - n.to < RISE);

    // Ribbons of light rise from the keys and fade on the way up.
    for (const n of notes) {
      const k = keyOf.get(n.pitch);
      if (!k || t < n.from) continue;
      const bottom = top - Math.max(0, t - n.to) * speed, tall = Math.max(6, (Math.min(t, n.to) - n.from) * speed);
      const w = Math.min(26, k.w * 0.55), left = k.x + (k.w - w) / 2;
      c.fillStyle = n.color;
      for (let ring = GLOW; ring >= 0; ring--) { // many faint layers make a soft glow
        const out = (ring / GLOW) * w * 1.1;
        c.globalAlpha = ring ? 0.028 : 0.85;
        c.beginPath();
        c.roundRect(left - out, bottom - tall - out, w + 2 * out, tall + 2 * out, w / 2 + out);
        c.fill();
      }
    }
    c.globalCompositeOperation = 'destination-in';
    c.globalAlpha = 1;
    const fade = c.createLinearGradient(0, 0, 0, top);
    fade.addColorStop(0, 'transparent');
    fade.addColorStop(0.45, 'rgb(0 0 0 / .16)');
    fade.addColorStop(1, '#000');
    c.fillStyle = fade;
    c.fillRect(0, 0, width, height);
    c.globalCompositeOperation = 'source-over';

    // The piano. Its keys rise one after another when the page opens, from the middle outwards.
    const tall = height - top;
    c.fillStyle = panel;
    c.fillRect(0, top, width, tall);
    for (const k of keys) {
      const p = still.matches ? 1 : Math.min(1, Math.max(0, (t - began - k.order * 0.9) / 0.6));
      const hidden = (1 - p) ** 3 * tall;
      let lit = 0, shade = accent;
      for (const n of notes) {
        if (n.pitch !== k.pitch || t < n.from) continue;
        const l = t < n.to ? 1 : 1 - (t - n.to) / 0.3;
        if (l > lit) { lit = l; shade = n.color; }
      }
      const y = top + hidden + lit * 3, h = k.black ? tall * 0.6 : tall;
      c.fillStyle = k.black ? ebony : ivory;
      c.beginPath();
      if (k.black) c.roundRect(k.x, y, k.w, h, [0, 0, 5, 5]);
      else c.roundRect(k.x + 1, y, k.w - 2, h, [0, 0, 6, 6]);
      c.fill();
      if (lit > 0) {
        c.globalAlpha = lit;
        const glow = c.createLinearGradient(0, y, 0, y + h);
        glow.addColorStop(0, shade);
        glow.addColorStop(1, k.black ? shade : ivory);
        c.fillStyle = glow;
        c.fill();
        c.globalAlpha = 1;
      }
    }
    c.fillStyle = accent; // the felt strip behind the keys
    c.globalAlpha = still.matches ? 1 : Math.min(1, (t - began) / 1.2);
    c.fillRect(0, top - 2, width, 2);
    c.globalAlpha = 1;
  }

  function step() {
    const t = now();
    if (t >= nextTune) startTune(t);
    while (queue.length && queue[0].at <= t) {
      const n = queue.shift();
      strike(n.pitch, n.seconds, n.shade, n.at);
    }
    draw();
    frame = requestAnimationFrame(step);
  }

  function keyAt(e) {
    const { left, top: y0 } = canvas.getBoundingClientRect(), x = e.clientX - left, y = e.clientY - y0;
    if (y < top) return undefined;
    return keys.findLast((k) => x >= k.x && x < k.x + k.w && (!k.black || y < top + (height - top) * 0.6));
  }
  canvas.onpointermove = (e) => { canvas.style.cursor = keyAt(e) ? 'pointer' : ''; };
  canvas.onclick = (e) => {
    const key = keyAt(e);
    if (!key) return;
    onPress(key.pitch);
    if (!still.matches) strike(key.pitch, 0.5, ivory);
  };
  new ResizeObserver(layOut).observe(canvas);

  return {
    start() {
      if (frame) return;
      layOut();
      if (still.matches) return draw();
      began = now();
      notes = [];
      queue = [];
      nextTune = began + 0.9;
      frame = requestAnimationFrame(step);
    },
    stop() {
      cancelAnimationFrame(frame);
      frame = 0;
    },
    /** Light a song's own chord, for the song someone is pointing at. */
    show({ tonic, mode }) {
      if (!frame) return;
      const t = now();
      queue = [];
      nextTune = t + 3;
      onKey(tonic);
      for (const up of [0, mode === 'minor' ? 3 : 4, 7]) strike(60 + (tonic > 7 ? tonic - 12 : tonic) + up, 1.2, up ? mint : accent, t);
    },
  };
}
