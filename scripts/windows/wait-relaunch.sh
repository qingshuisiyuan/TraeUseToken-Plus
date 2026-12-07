#!/usr/bin/env bash
# Wait until TRAE CN fully exits, then relaunch it with the CDP debugging port.
# Usage: ./wait-relaunch.sh [cdpPort] [dashboardPort]
# Optional: TRAE_CN_EXE=/path/to/Trae CN.exe
set -u

CDP_PORT="${1:-9222}"
DASHBOARD_PORT="${2:-4317}"
EXE="${TRAE_CN_EXE:-}"

to_unix() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -u "$1"; else printf '%s' "$1"; fi
}
to_win() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi
}

if [ -z "$EXE" ]; then
  candidates=()
  if [ -n "${LOCALAPPDATA:-}" ]; then
    candidates+=("$(to_unix "$LOCALAPPDATA")/Programs/Trae CN/Trae CN.exe")
  fi
  candidates+=("/c/Program Files/Trae CN/Trae CN.exe")
  candidates+=("/c/Program Files (x86)/Trae CN/Trae CN.exe")
  for candidate in "${candidates[@]}"; do
    if [ -f "$candidate" ]; then
      EXE="$candidate"
      break
    fi
  done
fi

if [ -z "$EXE" ] || [ ! -f "$EXE" ]; then
  echo "[ERROR] Trae CN.exe not found. Set TRAE_CN_EXE to its full path." >&2
  exit 1
fi

echo "[INFO] Waiting for TRAE CN to exit (up to 520s)..."
deadline=$((SECONDS + 520))
count=0
while [ "$SECONDS" -lt "$deadline" ]; do
  count=$(tasklist 2>/dev/null | grep -ci "Trae CN.exe")
  if [ "$count" -eq 0 ]; then
    echo "[INFO] TRAE exited, relaunching with CDP port $CDP_PORT..."
    sleep 2
    cmd //c start "" "$(to_win "$EXE")" --remote-debugging-port="$CDP_PORT"
    echo "[OK] Relaunched. Dashboard: http://127.0.0.1:$DASHBOARD_PORT/"
    exit 0
  fi
  sleep 3
done

echo "[WARN] Timeout: TRAE is still running ($count processes); not relaunched." >&2
exit 1
