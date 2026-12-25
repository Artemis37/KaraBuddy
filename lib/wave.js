/**
 * How loud a song is from start to end, for drawing it: `points` numbers from 0 to 1.
 * The loudest moment is always 1, so quiet recordings are still easy to read.
 * @param {Float32Array} samples mono audio
 * @param {number} total samples the whole song should have; the sound can end before the video
 */
export function loudness(samples, total, points) {
  const peaks = new Array(points).fill(0);
  for (let i = 0; i < samples.length; i++) {
    const p = Math.floor((i / total) * points);
    if (p >= points) break;
    const v = Math.abs(samples[i]);
    if (v > peaks[p]) peaks[p] = v;
  }
  const loudest = peaks.reduce((a, b) => Math.max(a, b), 0) || 1;
  return peaks.map((v) => Math.round((v / loudest) * 1000) / 1000);
}
