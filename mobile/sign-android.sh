#!/bin/bash
# Signing is a separate step. Neither npm nor Gradle needs access to the private key.
set -euo pipefail
cd "$(dirname "$0")/.."
tools="${ANDROID_HOME:?}/build-tools/${ANDROID_BUILD_TOOLS:-36.0.0}"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
umask 077
if [[ -n "${JOYFIN_ANDROID_KEYSTORE:-}" ]]; then
  printf '%s' "$JOYFIN_ANDROID_KEYSTORE" | tr -d '[:space:]' | openssl base64 -d -A > "$temp/release.p12"
  unset JOYFIN_ANDROID_KEYSTORE
  store="$temp/release.p12"
else
  store="${JOYFIN_ANDROID_STORE_PATH:?Missing path to signing key}"
fi
mkdir -p dist/installers
case "${1:-android}" in
  android) project=mobile/android; file=dist/installers/Joyfin-Android.apk ;;
  eink) project=mobile/eink/android; file=dist/installers/Joyfin-EInk.apk ;;
  *) echo "Specify android or eink" >&2; exit 1 ;;
esac
"$tools/zipalign" -p -f 4 "$project/app/build/outputs/apk/release/app-release-unsigned.apk" "$temp/aligned.apk"
"$tools/apksigner" sign --ks "$store" --ks-key-alias joyfin \
  --ks-pass env:JOYFIN_ANDROID_STORE_PASSWORD --out "$file" "$temp/aligned.apk"
"$tools/apksigner" verify --verbose --print-certs "$file"
unzip -p "$file" assets/public/index.html | grep 'easy2read-build'
