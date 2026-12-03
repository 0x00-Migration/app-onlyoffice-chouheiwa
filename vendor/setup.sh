#!/usr/bin/env bash
# Reproducible staging of the official ONLYOFFICE DocumentServer v10.0.0-169 (amd64 deb)
# into vendor/onlyoffice. No upstream JS is modified; help and extra dictionaries are
# excluded; fonts/themes are produced by the official generators shipped in the deb.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HERE/onlyoffice"
DEB_URL="https://github.com/ONLYOFFICE/DocumentServer/releases/download/v10.0.0/onlyoffice-documentserver_amd64.deb"
DEB_SHA256="c841776e56f4987d38516f5718d7b87b89263436178a03a4bee29fd748a11c20"
CACHE="${OO_DEB_CACHE:-$HERE/.cache}"
DEB="${OO_DEB:-$CACHE/onlyoffice-documentserver_amd64.deb}"

mkdir -p "$CACHE"
if [ ! -f "$DEB" ]; then
  if [ -f /tmp/oo-v10.deb ]; then DEB=/tmp/oo-v10.deb;
  else echo "fetching $DEB_URL"; curl -fL "$DEB_URL" -o "$DEB"; fi
fi
echo "verifying deb sha256"
echo "$DEB_SHA256  $DEB" | sha256sum -c -

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
dpkg-deb -x "$DEB" "$TMP"
SRC="$TMP/var/www/onlyoffice/documentserver"

rm -rf "$DEST"
mkdir -p "$DEST"
# Core service + converter + sdkjs + web-apps + fonts source + license.
rsync -a \
  --exclude 'web-apps/apps/*/main/resources/help/' \
  --exclude 'web-apps/apps/common/main/resources/help/' \
  --exclude 'server/Metrics/' \
  --exclude 'server/welcome/' \
  "$SRC/server" "$SRC/sdkjs" "$SRC/web-apps" "$SRC/core-fonts" "$SRC/LICENSE.txt" "$DEST/"

# Minimal spellcheck dictionaries (en_US, en_GB) + README; the deb ships no zh dictionary.
mkdir -p "$DEST/dictionaries"
cp "$SRC/dictionaries/README.md" "$DEST/dictionaries/" 2>/dev/null || true
for lang in en_US en_GB; do rsync -a "$SRC/dictionaries/$lang" "$DEST/dictionaries/"; done

# Official config defaults + log4js (used as the base for generated runtime config).
mkdir -p "$DEST/etc"
rsync -a "$TMP/etc/onlyoffice/documentserver/default.json" \
          "$TMP/etc/onlyoffice/documentserver/production-linux.json" \
          "$TMP/etc/onlyoffice/documentserver/log4js" "$DEST/etc/"

DS="$DEST"
export LD_LIBRARY_PATH="$DS/server/FileConverter/bin:${LD_LIBRARY_PATH:-}"
mkdir -p "$DS/fonts" "$DS/sdkjs/common/Images"

echo "generating font table (official allfontsgen)"
"$DS/server/tools/allfontsgen" \
  --input="$DS/core-fonts" \
  --allfonts-web="$DS/sdkjs/common/AllFonts.js" \
  --allfonts="$DS/server/FileConverter/bin/AllFonts.js" \
  --images="$DS/sdkjs/common/Images" \
  --selection="$DS/server/FileConverter/bin/font_selection.bin" \
  --output-web="$DS/fonts" \
  --use-system="true" --use-system-user-fonts="false"

echo "generating presentation themes (official allthemesgen)"
for args in "" "--postfix=ios --params=280,224" "--postfix=android --params=280,224"; do
  "$DS/server/tools/allthemesgen" \
    --converter-dir="$DS/server/FileConverter/bin" \
    --src="$DS/sdkjs/slide/themes" \
    --output="$DS/sdkjs/common/Images" $args
done

echo "creating x2t js cache"
( cd "$DS/server/FileConverter/bin" && ./x2t -create-js-cache ) || echo "js-cache step skipped"

# Provenance manifest.
cat > "$DEST/PROVENANCE.json" <<EOF
{
  "product": "ONLYOFFICE DocumentServer",
  "version": "10.0.0",
  "build": "169",
  "deb_url": "$DEB_URL",
  "deb_sha256": "$DEB_SHA256",
  "embedded_node": "v20.20.0",
  "excluded": ["web-apps/apps/*/main/resources/help", "dictionaries except en_US/en_GB"],
  "generated": ["fonts", "sdkjs/common/AllFonts.js", "sdkjs/common/Images", "server/FileConverter/bin/AllFonts.js", "server/FileConverter/bin/font_selection.bin"],
  "note": "Upstream JS unmodified. AllFonts.js/Images/font_selection.bin are official generator outputs, not source edits."
}
EOF
echo "vendor staged at $DEST"
du -sh "$DEST"