import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildMobile } from '../scripts/build-mobile.mjs';

test('HarmonyOS entry supports phone and PC windows without broad storage access', async () => {
  const { module } = JSON.parse(await readFile('harmony/entry/src/main/module.json5'));
  assert.deepEqual(module.deviceTypes.sort(), ['2in1', 'phone']);
  assert.deepEqual(module.requestPermissions.map(p => p.name), ['ohos.permission.INTERNET']);
  const ability = module.abilities.find(item => item.name === module.mainElement);
  assert.ok(ability.supportWindowMode.includes('floating') && ability.supportWindowMode.includes('fullscreen'));
  assert.match(await readFile(join('harmony/entry/src/main', ability.srcEntry), 'utf8'), /pages\/Index/);
});

test('HarmonyOS bundle keeps its own provider transport and no hosted service', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'joyfin-harmony-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  process.env.HOSTED_MODEL_KEY = 'placeholder-for-testing';
  process.env.EASY2READ_PUBLIC_HOSTED = '1';
  process.env.EASY2READ_PUBLIC_GUEST = '1';
  const result = await buildMobile({ outputDir, allowExternalOutput: true, harmonyOS: true });
  const window = {};
  const js = await readFile(join(outputDir, 'public-config.js'), 'utf8');
  assert.doesNotMatch(js, /placeholder-for-testing/);
  runInNewContext(js, { window });
  const config = window.EASY2READ_PUBLIC_CONFIG;
  assert.ok(config.mobileInstall && config.harmonyOS && config.guestReading);
  assert.equal(config.hostedApi, false);
  assert.equal(config.generationUrl, null);
  assert.equal(result.catalogBooks, 0);
  assert.equal(result.buildId, config.buildId);
});
