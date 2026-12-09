#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
APP_NAME="算力余量"
BIN_NAME="UltraQuotaHUD"
BUNDLE_ID="cn.wodeapp.ultra-quota-hud"
if [ -z "${SIGN_ID:-}" ]; then
  SIGN_ID="$(security find-identity -v -p codesigning 2>/dev/null | awk '/Developer ID Application:/ { print $2; exit }' || true)"
fi
APP_DIR="$ROOT/dist/${APP_NAME}.app"
SRC_ICON="$ROOT/../extension/assets/icons/icon128.png"
APP_VERSION="$(node -p "require('$ROOT/../package.json').version" 2>/dev/null || echo '1.4.0')"

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

echo "[1/4] Generating macOS AppIcon.icns..."
if [ -f "$SRC_ICON" ] && command -v iconutil >/dev/null 2>&1 && command -v sips >/dev/null 2>&1; then
  ICONSET="$(mktemp -d)/AppIcon.iconset"
  mkdir -p "$ICONSET"
  for sz in 16 32 64 128; do
    sips -z "$sz" "$sz" "$SRC_ICON" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1 || true
  done
  cp "$ICONSET/icon_32x32.png" "$ICONSET/icon_16x16@2x.png" 2>/dev/null || true
  cp "$ICONSET/icon_64x64.png" "$ICONSET/icon_32x32@2x.png" 2>/dev/null || true
  cp "$ICONSET/icon_128x128.png" "$ICONSET/icon_64x64@2x.png" 2>/dev/null || true
  iconutil -c icns "$ICONSET" -o "$APP_DIR/Contents/Resources/AppIcon.icns" 2>/dev/null || true
  rm -rf "$(dirname "$ICONSET")"
fi

echo "[2/4] Compiling $BIN_NAME (arm64 SwiftUI + AppKit)..."
swiftc -O -swift-version 5 \
  -target arm64-apple-macosx14.0 \
  -framework AppKit \
  -framework SwiftUI \
  -framework Combine \
  -framework Network \
  "$ROOT/Sources/main.swift" \
  -o "$APP_DIR/Contents/MacOS/$BIN_NAME"

echo "[3/4] Writing Info.plist..."
cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>${BIN_NAME}</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>7</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsArbitraryLoads</key>
    <true/>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
PLIST

echo "[4/4] Signing bundle..."
if [ -n "${SIGN_ID:-}" ] && security find-identity -v -p codesigning 2>/dev/null | grep -q "$SIGN_ID"; then
  codesign --force --deep --options runtime --timestamp=none --sign "$SIGN_ID" "$APP_DIR"
  echo "Signed with Developer ID ($SIGN_ID)"
else
  codesign --force --deep --sign - "$APP_DIR"
  echo "Signed ad-hoc"
fi

if [ "${INSTALL_APPS:-1}" = "1" ]; then
  pkill -x "$BIN_NAME" 2>/dev/null || true
  sleep 0.3
  rm -rf "/Applications/${APP_NAME}.app"
  cp -R "$APP_DIR" "/Applications/${APP_NAME}.app"
  echo "Installed to /Applications/${APP_NAME}.app"
fi

echo "BUILD_OK: $APP_DIR"
