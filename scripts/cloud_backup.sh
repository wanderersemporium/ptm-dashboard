#!/bin/bash
# Backup for GitHub's own timer, which does not always fire. If the public page's
# data is older than MAX_HOURS, start the same cloud job the timer would have run.
# Uses the GitHub CLI login already on this computer; needs the computer to be awake.
set -uo pipefail
REPO="wanderersemporium/ptm-dashboard"
URL="https://wanderersemporium.github.io/ptm-dashboard/data.json"
MAX_HOURS="${MAX_HOURS:-6}"
GH="$(command -v gh || echo /opt/homebrew/bin/gh)"

stamp() { date "+%F %T"; }
made="$(curl -fsS --max-time 60 "$URL?t=$(date +%s)" | grep -oE '"generatedAt": ?"[^"]+"' | head -1 | cut -d'"' -f4)"
if [ -z "$made" ]; then
  echo "$(stamp) could not read the public page; nothing done"
  exit 1
fi
# date is UTC, e.g. 2026-11-29T16:28:43+00:00
made_s="$(date -ju -f "%Y-%m-%dT%H:%M:%S" "${made:0:19}" +%s)" || { echo "$(stamp) bad date: $made"; exit 1; }
age=$(( ($(date +%s) - made_s) / 60 ))
if [ "$age" -lt $(( MAX_HOURS * 60 )) ]; then
  echo "$(stamp) public data is ${age} min old; fine"
  exit 0
fi
echo "$(stamp) public data is ${age} min old; starting the cloud job"
"$GH" workflow run deploy.yml -R "$REPO" && echo "$(stamp) started"
