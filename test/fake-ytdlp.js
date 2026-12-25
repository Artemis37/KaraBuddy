// Stands in for yt-dlp in tests: same arguments and output, no network.
import { makeVideo } from './helpers.js';

const args = process.argv.slice(2);
if (args.at(-1).includes('unavailable')) {
  console.error('ERROR: [youtube] unavailable: Video unavailable');
  process.exit(1);
}
console.log('PROGRESS  50.0%');
makeVideo(args[args.indexOf('-o') + 1].replace('%(ext)s', 'mp4'), 3);
console.log('TITLE "Tr\\u00e1i Tim (Karaoke)"');
