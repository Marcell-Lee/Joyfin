import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildMobile } from '../scripts/build-mobile.mjs';

test('E-Ink build is an isolated Android reader with personal models and a distinct version', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'joyfin-ink-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const build = async eInk => {
    const result = await buildMobile({ outputDir, allowExternalOutput: true, eInk });
    const window = {};
    const file = name => readFile(join(outputDir, name), 'utf8');
    runInNewContext(await file('public-config.js'), { window });
    const config = window.EASY2READ_PUBLIC_CONFIG;
    assert.equal(Boolean(config.eInk), eInk);
    assert.equal(config.mobileInstall, true);
    assert.equal(config.generationUrl, null);
    const html = await file('index.html');
    assert.equal(html.includes('data-eink'), eInk);
    assert.equal(html.includes('./eink.css'), eInk);
    if (eInk) assert.ok((await file('eink.css')).length);
    return result.buildId;
  };
  assert.notEqual(await build(true), await build(false));
});
