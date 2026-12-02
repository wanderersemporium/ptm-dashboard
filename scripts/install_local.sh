#!/bin/bash
# Copy the dashboard to a folder iCloud does not sync, where the background
# server and hourly job run. Background processes can hang indefinitely opening
# files in an iCloud-synced Documents folder. Re-run after changing any file here.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$HOME/Library/Application Support/ptm-dashboard"
mkdir -p "$DEST"
FILES="index.html app.js trade_calc.js trade_show.js trade.js screen.js macro_calc.js macro.js styles.css trade.css macro.css fetch_data.py trade_data.py fund_data.py universe_data.py guidance_data.py macro_data.py serve.py config.json"
# Copy everything beside its target first: if any file is missing this stops before a single one is replaced.
for f in $FILES; do cp "$SRC/$f" "$DEST/$f.new"; done
for f in $FILES; do mv "$DEST/$f.new" "$DEST/$f"; done
cp "$SRC/scripts/cloud_backup.sh" "$DEST/cloud_backup.sh.new"
chmod +x "$DEST/cloud_backup.sh.new"
mv "$DEST/cloud_backup.sh.new" "$DEST/cloud_backup.sh"
if [ -f "$SRC/config.local.json" ]; then
  cp "$SRC/config.local.json" "$DEST/config.local.json"
  chmod 600 "$DEST/config.local.json"
fi
# Seed readings only on first install; afterwards the hourly job owns them.
for f in data.json data.js symbols.json; do
  if [ ! -f "$DEST/$f" ] && [ -f "$SRC/$f" ]; then cp "$SRC/$f" "$DEST/$f"; fi
done
echo "installed to $DEST"
