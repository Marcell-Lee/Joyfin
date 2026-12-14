import { resolve } from 'node:path';
import { buildPublic } from './build-public.mjs';

export function buildMobile({ outputDir = resolve(import.meta.dirname, '../dist/mobile'), allowExternalOutput = false, harmonyOS = false } = {}) {
  // The shelf starts offline. The shared catalog is fetched on demand and the
  // developer's hosted model settings must never be bundled into an install.
  return buildPublic({
    outputDir, allowExternalOutput, harmonyOS, mobileInstall: true,
    hostedApi: false, guestReading: false, guestInsightsPath: null,
  });
}

if (import.meta.main) {
  const result = await buildMobile();
  console.log('Joyfin mobile', result.buildId, result.outputDir);
}
