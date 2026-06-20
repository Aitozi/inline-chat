#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
"$ROOT/macos/scripts/build-native-app.sh"
open "$ROOT/dist/mac-$(uname -m)/inline-chat.app" --args "$@"
