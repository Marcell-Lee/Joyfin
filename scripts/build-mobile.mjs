import { resolve } from 'node:path';
import { buildPublic } from './build-public.mjs';

export function buildMobile({ outputDir = resolve(import.meta.dirname, '../dist/mobile'), allowExternalOutput = false, harmonyOS = false } = {}) {
  // The app always starts offline. A developer's hosted build settings must never
  // silently turn on the catalog, generation service or bundled account.
  return buildPublic({
    outputDir, allowExternalOutput, harmonyOS, mobileInstall: true,
    hostedApi: false, guestReading: false, guestInsightsPath: null,
  });
}

if (import.meta.main) {
  const result = await buildMobile();
  console.log('Joyfin mobile', result.buildId, result.outputDir);
}
