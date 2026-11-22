#!/usr/bin/env sh
set -e
TARGET="${1:-$PWD/DrWHO}"
echo "[DrWHO] bootstrapping -> $TARGET"
node "$(dirname "$0")/kit/scripts/init-workspace.mjs" --target "$TARGET" --with-core-tools
node "$TARGET/scripts/judge.mjs"
echo "[DrWHO] ready. Open $TARGET as the DSH workspace."
