// Native projects are generated locally from the pinned Capacitor templates.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const platform = process.argv[2];
if (!['android', 'ios'].includes(platform)) throw new Error('Specify android or ios.');
const version = process.env.JOYFIN_VERSION || JSON.parse(await readFile('../package.json')).version;
const build = process.env.GITHUB_RUN_NUMBER || '1';
if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[1-9]\d*$/.test(build)) throw new Error('Invalid version');
execFileSync(process.execPath, ['scripts/build-mobile.mjs'], { cwd: '..', stdio: 'inherit' });
await copyFile('node_modules/@capacitor/core/LICENSE', '../dist/mobile/Capacitor-LICENSE.txt');
execFileSync(process.execPath, ['node_modules/@capacitor/cli/bin/capacitor',
  existsSync(platform) ? 'sync' : 'add', platform], { stdio: 'inherit' });

const icon = '../app/assets/icons/icon-512.png';
const bg = '#ffffff';
async function image(path, size, logo = size) {
  const png = await sharp(icon).resize(logo).flatten({ background: bg }).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 3, background: bg } })
    .composite([{ input: png }]).removeAlpha().png().toFile(path);
}
async function replace(file, pattern, value) {
  const source = await readFile(file, 'utf8');
  if (!pattern.test(source)) throw new Error('Unexpected native template: ' + file);
  await writeFile(file, source.replace(pattern, value));
}

if (platform === 'ios') {
  const assets = 'ios/App/App/Assets.xcassets';
  await image(assets + '/AppIcon.appiconset/AppIcon-512@2x.png', 1024);
  await image(assets + '/Splash.imageset/splash-2732x2732.png', 2732, 320);
  for (const i of [1, 2]) await image(assets + '/Splash.imageset/splash-2732x2732-' + i + '.png', 2732, 320);
  const project = 'ios/App/App.xcodeproj/project.pbxproj';
  // The reader uses URL.parse and regular-expression lookbehind in WKWebView.
  await replace(project, /IPHONEOS_DEPLOYMENT_TARGET = [\d.]+;/g, 'IPHONEOS_DEPLOYMENT_TARGET = 18.0;');
  await replace(project, /MARKETING_VERSION = [\d.]+;/g, 'MARKETING_VERSION = ' + version + ';');
  await replace(project, /CURRENT_PROJECT_VERSION = \d+;/g, 'CURRENT_PROJECT_VERSION = ' + build + ';');
} else {
  const app = 'android/app/src/main';
  await replace('android/app/build.gradle', /versionCode \d+/, 'versionCode ' + build);
  await replace('android/app/build.gradle', /versionName "[\d.]+"/, 'versionName "' + version + '"');
  await replace(app + '/AndroidManifest.xml', /android:allowBackup="(?:true|false)"/, 'android:allowBackup="false"');
  for (const [dpi, size] of Object.entries({ mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 })) {
    const base = app + '/res/mipmap-' + dpi;
    await image(base + '/ic_launcher.png', size);
    await image(base + '/ic_launcher_round.png', size);
    await image(base + '/ic_launcher_foreground.png', size * 2.25, Math.round(size * 1.35));
  }
  for (const dir of await readdir(app + '/res')) {
    const path = app + '/res/' + dir + '/splash.png';
    if (existsSync(path)) await image(path, 1024, 160);
  }
}
