import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildMobile } from '../scripts/build-mobile.mjs';

const root = import.meta.dirname;
const outputDir = join(root, 'entry/src/main/resources/rawfile/www');
const result = await buildMobile({ outputDir, harmonyOS: true });
const assets = join(root, 'AppScope/resources/base/media');
await mkdir(assets, { recursive: true });
await copyFile(join(root, '../app/assets/icons/icon-512.png'), join(assets, 'joyfin.png'));

// A release runner is disposable. Don't rewrite a developer's project or signing settings.
if (process.env.GITHUB_ACTIONS === 'true' && process.env.JOYFIN_VERSION) {
  const path = join(root, 'AppScope/app.json5');
  const config = JSON.parse(await readFile(path, 'utf8'));
  const version = process.env.JOYFIN_VERSION;
  const build = Number(process.env.GITHUB_RUN_NUMBER);
  if (!/^\d+\.\d+\.\d+$/.test(version) || !Number.isSafeInteger(build) || build < 1) {
    throw new Error('Invalid HarmonyOS release version');
  }
  config.app.versionCode = build;
  config.app.versionName = version;
  await writeFile(path, JSON.stringify(config, null, 2));
}
console.log('HarmonyOS · phone + 2in1', result.buildId);
