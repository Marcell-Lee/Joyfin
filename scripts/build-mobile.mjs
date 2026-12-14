import { resolve } from 'node:path';
import { buildPublic } from './build-public.mjs';

export function buildMobile({ eInk = false, outputDir = resolve(import.meta.dirname, eInk ? '../dist/eink' : '../dist/mobile'),
  allowExternalOutput = false, harmonyOS = false } = {}) {
  // The shelf starts offline. The shared catalog is fetched on demand and the
  // developer's hosted model settings must never be bundled into an install.
  return buildPublic({
    outputDir, allowExternalOutput, harmonyOS, eInk, mobileInstall: true,
    hostedApi: false, guestReading: false, guestInsightsPath: null,
  });
}

if (import.meta.main) {
  const result = await buildMobile({ eInk: process.argv.includes('--eink') });
  console.log('Joyfin mobile', result.buildId, result.outputDir);
}
