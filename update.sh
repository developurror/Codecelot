#!/bin/sh
# Check the Codecelot repo for a new version, offer a safe fast-forward
# update, then rebuild and restart. Dirty or diverged checkouts are left
# exactly as they are. All options are install.sh options.
set -eu
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$script_dir/install.sh" --update-only "$@"
