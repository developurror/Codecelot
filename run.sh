#!/bin/sh
# Start Codecelot (editor + agent container) and open it in its own
# browser window. All options are install.sh options; the port is
# whatever install.sh picked (first free from 18080 by default), and
# the address it prints is the one opened here.
# CODECELOT_NO_OPEN=1 skips the browser. CODECELOT_BROWSER names a
# browser command to prefer.
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

# --no-start means check only; there is nothing to open.
open_browser=1
for arg in "$@"; do
  [ "$arg" = --no-start ] && open_browser=0
done
[ "${CODECELOT_NO_OPEN:-0}" = 1 ] && open_browser=0

log=$(mktemp "${TMPDIR:-/tmp}/codecelot-run.XXXXXX")
trap 'rm -f "$log"' EXIT INT TERM

# tee keeps install.sh output (including the update prompt) visible
# while this script reads the final address back from it.
set +e
"$script_dir/install.sh" --agent "$@" 2>&1 | tee "$log"
status=${PIPESTATUS:-}
# POSIX sh has no PIPESTATUS; when it is missing, the address line
# below is the success signal.
set -e

url=$(sed -n 's/^Codecelot is running: //p' "$log" | tail -n 1)
if [ -z "$url" ]; then
  printf 'Codecelot did not start; see the output above.\n' >&2
  exit 1
fi
if [ -n "$status" ] && [ "$status" != 0 ]; then
  exit "$status"
fi

[ "$open_browser" = 1 ] || exit 0

# open_window tries a real new browser window first; xdg-open (which
# may land in a tab of an already-running browser) is the fallback.
open_window() {
  for browser in ${CODECELOT_BROWSER:-} chromium chromium-browser google-chrome \
      google-chrome-stable brave-browser microsoft-edge firefox; do
    [ -n "$browser" ] || continue
    if command -v "$browser" >/dev/null 2>&1; then
      "$browser" --new-window "$url" >/dev/null 2>&1 &
      printf 'Opened %s in a new %s window.\n' "$url" "$browser"
      return 0
    fi
  done
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 &
    printf 'Opened %s with xdg-open.\n' "$url"
    return 0
  fi
  printf 'Open Codecelot at %s\n' "$url"
}

open_window
