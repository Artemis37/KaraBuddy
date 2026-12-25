// Installs Demucs (vocal removal), a listening model (lyric timing) and S-KEY (key detection) into ./vocal-tool. Nothing is installed elsewhere on the PC:
// delete that folder to uninstall. Run it again to repair; finished parts are skipped.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const UV = '0.14.0';
const PYTHON = '3.12';
const DEMUCS = '4.1.0';
const TORCH = '2.11.0';
const TORCHAUDIO = '2.11.0';
const SKEY = 'https://raw.githubusercontent.com/deezer/skey/80d9590e150b836a341dfc6dbf05aa20bc81d10b/';
const SKEY_FILES = { // and what each must be, so nothing else is ever run
  'skey/__init__.py': '1f4def70f965de0226de3c9eb23240514b846f2a219608ca6d553560511ba557',
  'skey/chromanet.py': '72fa139976dbad46d23e349882b6ef1b685d9e7987e613666a4b74b4818b973d',
  'skey/convnext.py': '7b625dfa3e49022353fd2bdaca70961830b8eea229e964943ad4e88f4ba6b028',
  'skey/hcqt.py': '25f426fc74ac6affbe8a35bd2c2f0d946e87af1e72dda995d3138afc58b9e300',
  'skey/key_detection.py': 'd86cd1b4cd3e973db67eb253e5bf2d2201759298ad9147446cbf69d79c605f43',
  'skey/models/skey.pt': '78dfd0ad4fa9434bf7cec70a25934b7c575bda9c80e994700140770ad3a5ead4',
  'LICENSE': '2087d50b26616ddb94416f4f18f173ea40bd6614b132316ed515dfe22a4e066d',
  'README.md': '5bfe90faf2bf39b2e72f6fa5d6378b38eaa425ea8e85e50ad0993299390887f2',
};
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

console.log('1/6  Installer');
const zipUrl = `https://github.com/astral-sh/uv/releases/download/${UV}/uv-x86_64-pc-windows-msvc.zip`;
const zip = await download(zipUrl);
const expected = String(await download(`${zipUrl}.sha256`)).trim().split(/\s+/)[0];
if (createHash('sha256').update(zip).digest('hex') !== expected) throw new Error('The installer download is damaged. Try again.');
writeFileSync(at('uv.zip'), zip);
run(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), '-xf', 'uv.zip', 'uv.exe');
rmSync(at('uv.zip'));

console.log('2/6  Python');
run(at('uv.exe'), 'venv', '--allow-existing', '--python', PYTHON, '--python-preference', 'only-managed', at('env'));

console.log('3/6  PyTorch and Demucs (a few GB)');
const python = at('env', 'Scripts', 'python.exe');
run(at('uv.exe'), 'pip', 'install', '--python', python, '--index-url', TORCH_INDEX, `torch==${TORCH}`, `torchaudio==${TORCHAUDIO}`);
run(at('uv.exe'), 'pip', 'install', '--python', python, `demucs==${DEMUCS}`, 'numpy', 'nnAudio==0.3.3', 'scipy==1.18.1');
rmSync(at('cache'), { recursive: true, force: true });

console.log('4/6  Vocal model');
run(python, path.join(import.meta.dirname, 'lib', 'separate.py'), '--check');
console.log('5/6  Lyric timing model (1.3 GB)');
run(python, path.join(import.meta.dirname, 'lib', 'align.py'), '--check');
console.log('6/6  Key model');
for (const [file, sha256] of Object.entries(SKEY_FILES)) {
  const data = await download(SKEY + file), to = at('models', 'skey', file);
  if (createHash('sha256').update(data).digest('hex') !== sha256) throw new Error('The key model download is damaged. Try again.');
  mkdirSync(path.dirname(to), { recursive: true });
  writeFileSync(to, data);
}
run(python, path.join(import.meta.dirname, 'lib', 'key.py'), '--check');
console.log('\nVocal removal, lyric timing and key detection are ready.');
