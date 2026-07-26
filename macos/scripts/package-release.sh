#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VERSION="${INLINE_CHAT_VERSION:-$(node -p "require('$ROOT/package.json').version")}"
MACHINE_ARCH="$(uname -m)"

case "$MACHINE_ARCH" in
  arm64)
    RELEASE_ARCH="arm64"
    ;;
  x86_64)
    RELEASE_ARCH="x64"
    ;;
  *)
    echo "Unsupported macOS architecture: $MACHINE_ARCH" >&2
    exit 1
    ;;
esac

"$ROOT/macos/scripts/build-native-app.sh"

APP_DIR="$ROOT/dist/mac-$MACHINE_ARCH/inline-chat.app"
RELEASE_DIR="$ROOT/dist/release"
DMG_NAME="inline-chat-$VERSION-macos-$RELEASE_ARCH.dmg"
DMG_PATH="$RELEASE_DIR/$DMG_NAME"
DMG_STAGE_DIR="$(mktemp -d "$ROOT/dist/inline-chat-dmg.XXXXXX")"

cleanup() {
  rm -r "$DMG_STAGE_DIR"
}
trap cleanup EXIT

mkdir -p "$RELEASE_DIR"
cp -R "$APP_DIR" "$DMG_STAGE_DIR/"
ln -s /Applications "$DMG_STAGE_DIR/Applications"

hdiutil create \
  -volname "inline-chat $VERSION" \
  -srcfolder "$DMG_STAGE_DIR" \
  -ov \
  -format UDZO \
  "$DMG_PATH"

(
  cd "$RELEASE_DIR"
  shasum -a 256 "$DMG_NAME" > "$DMG_NAME.sha256"
)

echo "Packaged $DMG_PATH"
