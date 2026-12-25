// Stands in for lib/separate.py in tests. The "voice" is a 2 kHz tone; this removes it without disturbing the music.
import { appendFileSync } from 'node:fs';
import { ffmpeg } from './helpers.js';

const [input, output] = process.argv.slice(2);
if (process.env.FAKE_SEPARATE_LOG) appendFileSync(process.env.FAKE_SEPARATE_LOG, 'ran\n');
console.log('PROGRESS 0.5');
ffmpeg('-i', input, '-map', '0:a:0', '-af', "firequalizer=gain='if(lt(f,1200),0,-INF)':zero_phase=on", output);
