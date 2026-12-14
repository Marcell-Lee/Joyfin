#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node harmony/prepare.mjs
if [[ -n "${COMMANDLINE_TOOL_DIR:-}" ]]; then
  export PATH="$COMMANDLINE_TOOL_DIR/bin:$PATH"
fi
(
  cd harmony
  ohpm install
  hvigorw --mode module -p module=entry@default -p product=default -p buildMode=release assembleHap --no-daemon
)
mkdir -p dist/installers
shopt -s nullglob
outputs=(harmony/entry/build/default/outputs/default/*-unsigned.hap)
if [[ ${#outputs[@]} != 1 ]]; then
  echo "Expected one unsigned entry HAP. Check the build and local signing configuration." >&2
  exit 1
fi
python3 harmony/check.py "${outputs[0]}"
cp "${outputs[0]}" dist/installers/Joyfin-HarmonyOS-unsigned.hap
