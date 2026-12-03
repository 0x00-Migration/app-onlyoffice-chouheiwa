#!/usr/bin/env bash
# Official 1.2.3 Linux amd64 pair; the runtime archive contains `acdev`, not `acde`.
set -euo pipefail
VERSION=1.2.3
BASE=https://dl.0x00.community/agentcomputer/acdev/$VERSION
INSTALL="${ACDEV_INSTALL:-$HOME/.acdev}"
if [[ $(uname -s) != Linux || $(uname -m) != x86_64 ]]; then
  echo 'This project installer supports Linux amd64 only' >&2; exit 1
fi
TMP=$(mktemp -d)
trap 'rm -r "$TMP"' EXIT
curl -fL --retry 3 "$BASE/acdev-$VERSION.tar.gz" -o "$TMP/cli.tar.gz"
curl -fL --retry 3 "$BASE/acdevrt-x86_64-unknown-linux-gnu.tar.zst" -o "$TMP/runtime.tar.zst"
printf '%s  %s\n' \
  113b023c52e14beabc30b454eb36089bdcb7a271da359e3c2fcf5061c17dd249 "$TMP/cli.tar.gz" \
  20b0490e03aba26afe5dd98297f0c5ccfa6d7d3e80cadd770e0647ae55812a88 "$TMP/runtime.tar.zst" | sha256sum -c -
DEST="$INSTALL/versions/$VERSION"
mkdir -p "$DEST/libexec" "$INSTALL/bin"
tar -xzf "$TMP/cli.tar.gz" -C "$DEST" --strip-components=1
tar --zstd -xf "$TMP/runtime.tar.zst" -C "$DEST/libexec"
test -x "$DEST/libexec/acdev"
ln -sfn "versions/$VERSION" "$INSTALL/current"
ln -sfn ../current/bin/acdev "$INSTALL/bin/acdev"
"$INSTALL/bin/acdev" --version
"$DEST/libexec/acdev" --version
