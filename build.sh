#!/bin/zsh
# Packs the extension into web/public/fanout-radar-extension.zip (folder name inside: fanout-radar-extension/)
set -e
cd "$(dirname "$0")"
TMP=$(mktemp -d)
cp -R extension "$TMP/fanout-radar-extension"
find "$TMP" -name '.DS_Store' -delete
rm -f web/public/fanout-radar-extension.zip
(cd "$TMP" && zip -qr -X "$OLDPWD/web/public/fanout-radar-extension.zip" fanout-radar-extension)
cp extension/icons/icon128.png web/public/icon128.png
rm -rf "$TMP"
ls -la web/public/fanout-radar-extension.zip
