import { exec } from 'node:child_process';
import path from 'node:path';
import { createApp } from './lib/app.js';
import { createMedia } from './lib/media.js';

const port = Number(process.env.PORT) || 3737;
const onlinePort = port + 1; // what Tailscale Funnel points at; always asks for the password
const url = `http://localhost:${port}`;
const openBrowser = () => process.argv.includes('--open') && exec(process.platform === 'win32' ? `start "" "${url}"` : `open "${url}"`);

const { local, online } = await createApp({
  accessFile: process.env.KARABUDDY_ACCESS ?? path.join(import.meta.dirname, 'access.json'),
  dataDir: process.env.KARABUDDY_DATA ?? path.join(import.meta.dirname, 'songs'),
  media: createMedia(),
});

local.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.log(`KaraBuddy (or another program) is already using ${url}.`);
  openBrowser();
  process.exitCode = 1;
});
// Both listen on this computer only. Funnel, if turned on, passes visitors to the online one.
local.listen(port, '127.0.0.1', () => {
  online.on('error', (e) => console.log(`Internet access is off: port ${onlinePort} can't be used (${e.code}).`));
  online.listen(onlinePort, '127.0.0.1');
  console.log(`KaraBuddy is running at ${url}\nKeep this window open while you sing. Close it to stop.`);
  openBrowser();
});
