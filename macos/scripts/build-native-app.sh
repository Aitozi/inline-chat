#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP_DIR="$ROOT/dist/mac-$(uname -m)/inline-chat.app"
CONTENTS="$APP_DIR/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"
RUNTIME="$RESOURCES/InlineChat"
SWIFTC="${SWIFTC:-$(xcrun --find swiftc 2>/dev/null || command -v swiftc)}"
SDKROOT="${SDKROOT:-$(xcrun --sdk macosx --show-sdk-path)}"
ARCH="$(uname -m)"

rm -rf "$APP_DIR"
mkdir -p "$MACOS" "$RESOURCES" "$RUNTIME"

"$SWIFTC" \
  -parse-as-library \
  -sdk "$SDKROOT" \
  -target "$ARCH-apple-macos14.0" \
  -framework AppKit \
  -framework WebKit \
  "$ROOT/macos/Sources/App.swift" \
  -o "$MACOS/inline-chat"

cp "$ROOT/macos/Resources/Info.plist" "$CONTENTS/Info.plist"
if [[ -f "$ROOT/build/icon.icns" ]]; then
  cp "$ROOT/build/icon.icns" "$RESOURCES/icon.icns"
fi

rsync -a --delete "$ROOT/bin" "$ROOT/server" "$ROOT/src" "$ROOT/public" "$RUNTIME/"
cp "$ROOT/package.json" "$ROOT/package-lock.json" "$RUNTIME/"

if [[ -d "$ROOT/node_modules" ]]; then
  rsync -a --delete "$ROOT/node_modules" "$RUNTIME/"
else
  npm install --omit=dev --prefix "$RUNTIME"
fi

echo "Built $APP_DIR"
