// Stands in for lib/align.py in tests: "hears" a line every 4 seconds from second 2, except lines that say "unclear".
import { appendFileSync, readFileSync } from 'node:fs';

if (process.env.FAKE_ALIGN_LOG) appendFileSync(process.env.FAKE_ALIGN_LOG, 'ran\n');
const lines = JSON.parse(readFileSync(0, 'utf8'));
console.log(JSON.stringify({
  starts: lines.map((_, i) => 2 + 4 * i), ends: lines.map((_, i) => 5 + 4 * i), scores: lines.map((l) => (l.includes('unclear') ? 0.001 : 0.8)),
}));
