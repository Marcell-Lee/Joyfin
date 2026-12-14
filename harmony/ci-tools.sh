#!/usr/bin/env bash
# Fetch the official Linux x64 SDK in resumable ranges, then verify the whole archive.
set -euo pipefail
cd "${RUNNER_TEMP:?}"
url=https://repo.huaweicloud.com/harmonyos/ohpm/5.1.0/commandline-tools-linux-x64-5.1.0.840.zip
digest=1dcefa4741dc289277560b2802040e0c45b433898d8db453d711d5376e0478f1
if [[ ! -f harmony-sdk.zip ]]; then
  mkdir -p parts
  export url
  seq 0 32 | xargs -P 6 -n 1 bash -ec '
    first=$(($1 * 67108864))
    last=$((first + 67108863))
    if ((last > 2153496472)); then last=2153496472; fi
    part=$(printf "parts/%03d" "$1")
    curl -fsSL --retry 4 --max-time 240 --range "$first-$last" "$url" -o "$part"
    test "$(stat -c %s "$part")" -eq "$((last-first+1))"
  ' _
  cat parts/[0-9][0-9][0-9] >harmony-sdk.zip
fi
echo "$digest  harmony-sdk.zip" | sha256sum -c -
unzip -q harmony-sdk.zip
echo "COMMANDLINE_TOOL_DIR=$RUNNER_TEMP/command-line-tools" >> "$GITHUB_ENV"
