#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
node mobile/prepare.mjs ios
derived="$PWD/artifacts/installers/DerivedData"
output="$PWD/dist/installers"
mkdir -p "$output"
xcodebuild -project mobile/ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination generic/platform=iOS -derivedDataPath "$derived" -scmProvider system \
  CODE_SIGNING_ALLOWED=NO build
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
mkdir "$temp/Payload"
ditto "$derived/Build/Products/Release-iphoneos/App.app" "$temp/Payload/App.app"
cd "$temp"
test -s Payload/App.app/public/index.html
test -s Payload/App.app/App
test ! -e Payload/App.app/embedded.mobileprovision
ditto -c -k --keepParent Payload "$output/Joyfin-iOS-unsigned.ipa"
unzip -tq "$output/Joyfin-iOS-unsigned.ipa"
