#!/usr/bin/env bash
# Opens Killchain as an app window, starting the local server if needed.
set -euo pipefail

APP_URL="http://localhost:5173"
PROJECT="$(cd -- "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/.." && pwd)"
LOG="/tmp/killchain-dev.log"

up() { curl -fsS -o /dev/null --max-time 2 "$APP_URL"; }

if ! up; then
  cd "$PROJECT"
  nohup npm run dev >"$LOG" 2>&1 &
  for _ in $(seq 1 60); do
    if up; then break; fi
    sleep 0.5
  done
fi

if ! up; then
  notify-send "Killchain" "The local server did not start. See $LOG." 2>/dev/null || true
  exit 1
fi

for browser in google-chrome-stable chromium brave-browser microsoft-edge; do
  if command -v "$browser" >/dev/null 2>&1; then
    exec "$browser" --app="$APP_URL" --class=Killchain
  fi
done

exec xdg-open "$APP_URL"
