export const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const mod12 = (n) => ((n % 12) + 12) % 12;

export const transpose = (tonic, semitones) => mod12(tonic + semitones);

/** The minor key with the same notes as a major one (C and A minor), or the other way round. */
export const relativeKey = ({ tonic, mode }) => (mode === 'major' ? { tonic: transpose(tonic, 9), mode: 'minor' } : { tonic: transpose(tonic, 3), mode: 'major' });

// Where each note sits on a real piano, counted in white keys from C. Black keys sit between two.
const PLACE = [0, 0.5, 1, 1.5, 2, 3, 3.5, 4, 4.5, 5, 5.5, 6];
const placeOf = (n) => 7 * Math.floor(n / 12) + PLACE[mod12(n)];

/**
 * A piano with the song's own key exactly in the middle, from left to right. `move` is the
 * semitones from that key and `at` the distance in white keys. The note half an octave away
 * can be at both ends, once lower and once higher. `pitch` is the MIDI number to sound (60 is middle C).
 */
export function pianoKeys(tonic) {
  const middle = tonic > 6 ? 48 + tonic : 60 + tonic; // the octave nearest middle C
  return Array.from({ length: 13 }, (_, i) => {
    const move = i - 6, note = transpose(tonic, move);
    return { note, move, pitch: middle + move, at: placeOf(tonic + move) - placeOf(tonic), black: NOTES[note].includes('#') };
  }).filter((k) => Math.abs(k.at) <= 3.5);
}

export const pitchRatio = (semitones) => 2 ** (semitones / 12);

/** A struck piano string as mono samples: overtones that fade faster the higher they are. */
export function pianoSound(pitch, sampleRate) {
  const SECONDS = 2.5, ATTACK = 0.004, RELEASE = 0.3;
  const base = 440 * 2 ** ((pitch - 69) / 12);
  const out = new Float32Array(Math.round(SECONDS * sampleRate));
  for (let n = 1; n <= 10; n++) {
    const hz = base * n * Math.sqrt(1 + 0.0004 * (n * n - 1)); // real strings are stiff, so overtones run slightly sharp
    if (hz > sampleRate / 2) break;
    const loud = 0.42 / n ** 1.5, fade = 1.1 + 0.55 * n, step = (2 * Math.PI * hz) / sampleRate;
    for (let i = 0; i < out.length; i++) out[i] += loud * Math.exp((-fade * i) / sampleRate) * Math.sin(step * i);
  }
  for (let i = 0; i < out.length; i++) {
    const t = i / sampleRate;
    out[i] *= Math.min(1, t / ATTACK, (SECONDS - t) / RELEASE);
  }
  return out;
}
