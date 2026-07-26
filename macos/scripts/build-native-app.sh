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
VERSION="${INLINE_CHAT_VERSION:-$(node -p "require('$ROOT/package.json').version")}"
BUILD_NUMBER="${INLINE_CHAT_BUILD:-1}"
NODE_VERSION="${INLINE_CHAT_NODE_VERSION:-20.20.2}"

case "$ARCH" in
  arm64)
    NODE_ARCH="arm64"
    NODE_SHA256="466e05f3477c20dfb723054dfebffe55bc74660ee77f612166fca121dacb65b6"
    ;;
  x86_64)
    NODE_ARCH="x64"
    NODE_SHA256="8be6f5e4bb128c82774f8a0b8d7a1cc1365a7977d9657cece0ca647b3fe04e61"
    ;;
  *)
    echo "Unsupported macOS architecture: $ARCH" >&2
    exit 1
    ;;
esac

prepare_node_binary() {
  if [[ -n "${INLINE_CHAT_NODE_BINARY:-}" ]]; then
    if [[ ! -x "$INLINE_CHAT_NODE_BINARY" ]]; then
      echo "INLINE_CHAT_NODE_BINARY is not executable: $INLINE_CHAT_NODE_BINARY" >&2
      exit 1
    fi
    printf '%s\n' "$INLINE_CHAT_NODE_BINARY"
    return
  fi

  mkdir -p "$ROOT/dist"

  local archive_name="node-v$NODE_VERSION-darwin-$NODE_ARCH.tar.gz"
  local runtime_dir="$ROOT/dist/node-v$NODE_VERSION-darwin-$NODE_ARCH"
  local runtime_binary="$runtime_dir/bin/node"

  if [[ ! -x "$runtime_binary" ]]; then
    local download_dir
    download_dir="$(mktemp -d "$ROOT/dist/node-download.XXXXXX")"
    curl --fail --location --silent --show-error \
      "https://nodejs.org/dist/v$NODE_VERSION/$archive_name" \
      --output "$download_dir/$archive_name"
    (
      cd "$download_dir"
      printf '%s  %s\n' "$NODE_SHA256" "$archive_name" | shasum -a 256 -c - >&2
      tar -xzf "$archive_name"
    )
    mv "$download_dir/node-v$NODE_VERSION-darwin-$NODE_ARCH" "$runtime_dir"
    rm -r "$download_dir"
  fi

  printf '%s\n' "$runtime_binary"
}

NODE_BINARY="$(prepare_node_binary)"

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
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD_NUMBER" "$CONTENTS/Info.plist"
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

mkdir -p "$RUNTIME/node/bin"
cp "$NODE_BINARY" "$RUNTIME/node/bin/node"
chmod +x "$RUNTIME/node/bin/node"
NODE_LICENSE="$(dirname "$(dirname "$NODE_BINARY")")/LICENSE"
if [[ -f "$NODE_LICENSE" ]]; then
  cp "$NODE_LICENSE" "$RUNTIME/node/LICENSE"
fi
"$RUNTIME/node/bin/node" --version >/dev/null

echo "Built $APP_DIR"
