export const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const mod12 = (n) => ((n % 12) + 12) % 12;

export const transpose = (tonic, semitones) => mod12(tonic + semitones);

/** Signed semitones from one key to another, taking the shorter way round (-5..6). */
export function shortestShift(from, to) {
  const up = mod12(to - from);
  return up > 6 ? up - 12 : up;
}

export const pitchRatio = (semitones) => 2 ** (semitones / 12);
