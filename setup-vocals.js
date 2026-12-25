// Installs Demucs (vocal removal) into ./vocal-tool. Nothing is installed elsewhere on the PC:
// delete that folder to uninstall. Run it again to repair; finished parts are skipped.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const UV = '0.14.0';
const PYTHON = '3.12';
const DEMUCS = '4.1.0';
const TORCH = '2.11.0';
const TORCH_INDEX = 'https://download.pytorch.org/whl/cu128'; // NVIDIA build

const dir = path.join(import.meta.dirname, 'vocal-tool');
const at = (...p) => path.join(dir, ...p);
const env = {
  ...process.env,
  UV_PYTHON_INSTALL_DIR: at('python'), UV_CACHE_DIR: at('cache'), UV_NO_CONFIG: '1',
  UV_PYTHON_INSTALL_BIN: '0', UV_PYTHON_INSTALL_REGISTRY: '0', // leave PATH and the registry alone
  HF_HOME: at('models'), TORCH_HOME: at('models'),
};

function run(command, ...args) {
  const r = spawnSync(command, args, { stdio: 'inherit', env, cwd: dir });
  if (r.status !== 0) throw new Error(`${path.basename(command)} ${args[0]} failed`);
}

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

mkdirSync(dir, { recursive: true });

console.log('1/4  Installer');
const zipUrl = `https://github.com/astral-sh/uv/releases/download/${UV}/uv-x86_64-pc-windows-msvc.zip`;
const zip = await download(zipUrl);
const expected = String(await download(`${zipUrl}.sha256`)).trim().split(/\s+/)[0];
if (createHash('sha256').update(zip).digest('hex') !== expected) throw new Error('The installer download is damaged. Try again.');
writeFileSync(at('uv.zip'), zip);
run(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), '-xf', 'uv.zip', 'uv.exe');
rmSync(at('uv.zip'));

console.log('2/4  Python');
run(at('uv.exe'), 'venv', '--allow-existing', '--python', PYTHON, '--python-preference', 'only-managed', at('env'));

console.log('3/4  PyTorch and Demucs (a few GB)');
const python = at('env', 'Scripts', 'python.exe');
run(at('uv.exe'), 'pip', 'install', '--python', python, '--index-url', TORCH_INDEX, `torch==${TORCH}`);
run(at('uv.exe'), 'pip', 'install', '--python', python, `demucs==${DEMUCS}`, 'numpy');
rmSync(at('cache'), { recursive: true, force: true });

console.log('4/4  Vocal model');
run(python, path.join(import.meta.dirname, 'lib', 'separate.py'), '--check');
console.log('\nVocal removal is ready.');
