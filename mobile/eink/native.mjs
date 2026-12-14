import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const base = JSON.parse(await readFile(new URL('../capacitor.config.json', import.meta.url)));
const appId = base.appId + '.eink';

// Use a separate Capacitor root so alternating Android builds never reuse the wrong app ID or assets.
export async function prepareEInkConfig(project) {
  await copyFile(new URL('../package.json', import.meta.url), join(project, 'package.json'));
  await writeFile(join(project, 'capacitor.config.json'), JSON.stringify({
    ...base, appId, appName: '鱼悦读墨水屏', webDir: '../../dist/eink', backgroundColor: '#ffffff',
  }, null, 2));
}

export async function installEInkActivity(app) {
  await copyFile(new URL('./MainActivity.java', import.meta.url),
    join(app, 'java', ...appId.split('.'), 'MainActivity.java'));
  const file = join(app, 'res/values/styles.xml');
  const styles = await readFile(file, 'utf8');
  if (styles.includes('name="windowSplashScreenBackground"')) return;
  const launch = '<style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">';
  if (!styles.includes(launch)) throw new Error('Unexpected Android launch theme');
  await writeFile(file, styles.replace(launch,
    launch + '\n        <item name="windowSplashScreenBackground">@android:color/white</item>'));
}
