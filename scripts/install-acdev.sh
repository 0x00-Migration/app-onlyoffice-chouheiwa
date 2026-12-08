#!/usr/bin/env bash
# Official CES 1.2.3-ces.7 Linux amd64 pair; the runtime archive contains `acdev`, not `acde`.
set -euo pipefail
VERSION=1.2.3-ces.7
BASE=https://dl.0x00.community/ces/acdev/ces-7
INSTALL="${ACDEV_INSTALL:-$HOME/.acdev}"
if [[ $(uname -s) != Linux || $(uname -m) != x86_64 ]]; then
  echo 'This project installer supports Linux amd64 only' >&2; exit 1
fi
TMP=$(mktemp -d)
trap 'rm -r "$TMP"' EXIT
curl -fL --retry 3 "$BASE/acdev-$VERSION.tar.gz" -o "$TMP/cli.tar.gz"
curl -fL --retry 3 "$BASE/acdevrt-x86_64-unknown-linux-gnu.tar.zst" -o "$TMP/runtime.tar.zst"
printf '%s  %s\n' \
  afbd5b5a3ec7720a94258ac39de11b002268be9809058fe54e920761996da0b1 "$TMP/cli.tar.gz" \
  d2289896d434eaabb2607c79d0cc9e5e296bd73b16cb7fc293958bb8ff576e88 "$TMP/runtime.tar.zst" | sha256sum -c -
DEST="$INSTALL/versions/$VERSION"
mkdir -p "$DEST/libexec" "$INSTALL/bin"
tar -xzf "$TMP/cli.tar.gz" -C "$DEST" --strip-components=1
tar --zstd -xf "$TMP/runtime.tar.zst" -C "$DEST/libexec"
test -x "$DEST/libexec/acdev"
ln -sfn "versions/$VERSION" "$INSTALL/current"
ln -sfn ../current/bin/acdev "$INSTALL/bin/acdev"
"$INSTALL/bin/acdev" --version
"$DEST/libexec/acdev" --version
