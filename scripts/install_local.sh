#!/bin/bash
# Copy the dashboard to a folder iCloud does not sync, where the background
# server and hourly job run. Background processes can hang indefinitely opening
# files in an iCloud-synced Documents folder. Re-run after changing any file here.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$HOME/Library/Application Support/ptm-dashboard"
mkdir -p "$DEST"
for f in index.html app.js trade_calc.js trade_show.js trade.js styles.css trade.css fetch_data.py trade_data.py fund_data.py serve.py config.json; do
  cp "$SRC/$f" "$DEST/$f.new" && mv "$DEST/$f.new" "$DEST/$f"
done
cp "$SRC/scripts/cloud_backup.sh" "$DEST/cloud_backup.sh.new"
chmod +x "$DEST/cloud_backup.sh.new"
mv "$DEST/cloud_backup.sh.new" "$DEST/cloud_backup.sh"
if [ -f "$SRC/config.local.json" ]; then
  cp "$SRC/config.local.json" "$DEST/config.local.json"
  chmod 600 "$DEST/config.local.json"
fi
# Seed readings only on first install; afterwards the hourly job owns them.
for f in data.json data.js; do
  if [ ! -f "$DEST/$f" ] && [ -f "$SRC/$f" ]; then cp "$SRC/$f" "$DEST/$f"; fi
done
echo "installed to $DEST"
