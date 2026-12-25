// Stands in for yt-dlp in tests: same arguments and output, no network.
import { appendFileSync, readFileSync } from 'node:fs';
import { makeVideo } from './helpers.js';

const args = process.argv.slice(2);
if (args.at(-1).includes('unavailable')) {
  console.error('ERROR: [youtube] unavailable: Video unavailable');
  process.exit(1);
}
const refusals = /refused(\d+)/.exec(args.at(-1))?.[1]; // the first so many tries are turned away
if (refusals) {
  const log = args[args.indexOf('-o') + 1].replace('source.%(ext)s', 'tries.txt');
  appendFileSync(log, 'x');
  if (readFileSync(log, 'utf8').length <= refusals) {
    console.error('ERROR: unable to download video data: HTTP Error 403: Forbidden');
    process.exit(1);
  }
}
console.log('PROGRESS  50.0%');
makeVideo(args[args.indexOf('-o') + 1].replace('%(ext)s', 'mp4'), 3);
console.log('TITLE "Tr\\u00e1i Tim (Karaoke)"');
