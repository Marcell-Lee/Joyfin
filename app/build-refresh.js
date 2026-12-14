const pollIntervalMs = 3000;
const loadedBuild = document.querySelector('meta[name="easy2read-build"]')?.content || null;
let currentBuild = loadedBuild;
let reloading = false;

async function readBuild() {
  const response = await fetch('/api/health', {
    cache: 'no-store',
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error(`Health check returned ${response.status}`);
  const { version } = await response.json();
  return typeof version === 'string' && version ? version : null;
}

async function checkBuild() {
  if (reloading || document.visibilityState === 'hidden') return;
  try {
    const build = await readBuild();
    if (!build) return;
    if (!currentBuild) {
      currentBuild = build;
      return;
    }
    if (build !== currentBuild) {
      reloading = true;
      location.reload();
    }
  } catch {
    // The service may be restarting. The next poll will check the new build.
  }
}

// The e-ink APK only updates when the user installs a new package.
if (!globalThis.EASY2READ_PUBLIC_CONFIG?.eInk) {
  if (!currentBuild) void checkBuild();
  setInterval(checkBuild, pollIntervalMs);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkBuild();
  });
}
