#!/usr/bin/env bash
# Archive the app and upload it to TestFlight (docs/ios-app.md, "TestFlight").
#
#   ios/testflight.sh              archive, sign, upload
#   ios/testflight.sh --no-upload  archive and sign only (.build/export/Gunk.ipa)
#
# Needs ios/Signing.xcconfig. The build number is the UTC time (yymmddHHMM), so it always goes up.
# Signing uses the Apple ID signed in to Xcode. The upload uses an App Store Connect API key when
# one is set (NOTARYTOOL_KEY_ID, NOTARYTOOL_ISSUER_ID, NOTARYTOOL_KEY_PATH, from the environment or
# ~/.appstoreconnect/config.env), and Xcode's account otherwise.
set -euo pipefail
cd "$(dirname "$0")"

[ -f Signing.xcconfig ] || { echo "Missing ios/Signing.xcconfig (see docs/ios-app.md)" >&2; exit 1; }
if [ -z "${NOTARYTOOL_KEY_ID:-}" ] && [ -f ~/.appstoreconnect/config.env ]; then
  set -a; . ~/.appstoreconnect/config.env; set +a
fi

build=$(date -u +%y%m%d%H%M)
out="$PWD/.build"
rm -rf "$out/Gunk.xcarchive" "$out/export"
mkdir -p "$out"

xcodegen generate
xcodebuild -project Gunk.xcodeproj -scheme Gunk -configuration Release \
  -destination 'generic/platform=iOS' -allowProvisioningUpdates \
  -archivePath "$out/Gunk.xcarchive" archive CURRENT_PROJECT_VERSION="$build"

plist=ExportOptions.plist
if [ "${1:-}" = --no-upload ] || [ -n "${NOTARYTOOL_KEY_ID:-}" ]; then
  plist="$out/ExportOptions.local.plist"
  cp ExportOptions.plist "$plist"
  /usr/libexec/PlistBuddy -c "Set :destination export" "$plist"
fi
xcodebuild -exportArchive -archivePath "$out/Gunk.xcarchive" -exportOptionsPlist "$plist" \
  -exportPath "$out/export" -allowProvisioningUpdates

if [ "${1:-}" = --no-upload ]; then
  echo "Signed, not uploaded: $out/export/Gunk.ipa"
  exit 0
fi
if [ -n "${NOTARYTOOL_KEY_ID:-}" ]; then
  API_PRIVATE_KEYS_DIR="$(dirname "$NOTARYTOOL_KEY_PATH")" xcrun altool --upload-app --type ios \
    --file "$out/export/Gunk.ipa" --apiKey "$NOTARYTOOL_KEY_ID" --apiIssuer "$NOTARYTOOL_ISSUER_ID"
fi
echo "Uploaded build $build. It shows in App Store Connect → TestFlight once processed."
