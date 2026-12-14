import { execFileSync } from 'node:child_process';
import { copyFile, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { build, Platform, Arch } from 'electron-builder';
import { readerFile, serverFiles } from './package-files.mjs';

if (!['win32', 'darwin'].includes(process.platform)) throw new Error('Build on Windows or macOS.');
const desktop = import.meta.dirname;
const root = resolve(desktop, '..');
const stage = join(root, 'dist/desktop');
const output = join(root, 'dist/installers');
const { devDependencies, scripts, ...metadata } = JSON.parse(await readFile(join(desktop, 'package.json')));
metadata.version = process.env.JOYFIN_VERSION || JSON.parse(await readFile(join(root, 'package.json'))).version;
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
await writeFile(join(stage, 'package.json'), JSON.stringify(metadata));
const reader = execFileSync('git', ['ls-files', '-z', '--', 'app'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(readerFile);
if (!reader.includes('app/sample.epub')) throw new Error('Sample missing');
for (const name of [...serverFiles, ...reader, 'desktop/main.mjs', 'desktop/runtime.mjs']) {
  const path = join(root, name);
  if (!(await lstat(path)).isFile()) throw new Error('Expected regular file: ' + name);
  const dest = join(stage, name.replace(/^desktop\//, ''));
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(path, dest);
}

const icon = join(stage, 'app/assets/icons/icon-512.png');
const mac = process.platform === 'darwin';
await build({
  projectDir: desktop,
  targets: mac ? Platform.MAC.createTarget('dmg', Arch.universal) : Platform.WINDOWS.createTarget('nsis', Arch.x64),
  publish: 'never',
  config: {
    appId: 'io.github.marcelllee.joyfin',
    directories: { app: stage, output },
    electronVersion: devDependencies.electron,
    ...(process.env.ELECTRON_DIST && { electronDist: resolve(process.env.ELECTRON_DIST) }),
    npmRebuild: false,
    asar: true,
    electronFuses: {
      runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false,
      onlyLoadAppFromAsar: true, enableEmbeddedAsarIntegrityValidation: true,
    },
    mac: { icon, category: 'public.app-category.books', identity: '-', hardenedRuntime: false },
    dmg: { artifactName: 'Joyfin-macOS.dmg' },
    win: { icon },
    nsis: { artifactName: 'Joyfin-Windows.exe', oneClick: true, perMachine: false },
  },
});
