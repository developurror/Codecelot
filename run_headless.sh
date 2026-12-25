#!/bin/sh
# Start Codecelot headless (MCP only, no editor) from headless/config.json.
# First run copies headless/config.example.json to headless/config.json
# and stops so you can edit it (token, project, permissions, Discord).
# After that, this script reads the published port, workspace folder,
# and Discord switch from the file and starts Docker Compose with the
# agent container (needed for checkpoints/writes). Extra arguments go
# to `docker compose up`, e.g. ./run_headless.sh -d
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
config_dir="$script_dir/headless"
config_file="$config_dir/config.json"

if [ ! -f "$config_file" ]; then
  cp "$config_dir/config.example.json" "$config_file"
  chmod 600 "$config_file" 2>/dev/null || true
  printf 'Created %s from the example.\n' "$config_file"
  printf 'Edit it (at least mcpToken), then run ./run_headless.sh again.\n'
  exit 0
fi

# Host-side values only: published port, workspace to mount, Discord on?
# Everything else is read by the server from the mounted config file.
port=18081
discord_port=18082
workspace=./workspace
discord_enabled=0
if command -v python3 >/dev/null 2>&1; then
  values=$(python3 - "$config_file" <<'PY'
import json, sys
with open(sys.argv[1]) as handle:
    config = json.load(handle)
discord = config.get("discord") or {}
print(config.get("port") or 18081)
print(discord.get("port") or 18082)
print(config.get("workspace") or "./workspace")
print(1 if discord.get("enabled") else 0)
PY
)
  port=$(printf '%s\n' "$values" | sed -n '1p')
  discord_port=$(printf '%s\n' "$values" | sed -n '2p')
  workspace=$(printf '%s\n' "$values" | sed -n '3p')
  discord_enabled=$(printf '%s\n' "$values" | sed -n '4p')
else
  printf 'python3 not found: using default port 18081 and ./workspace.\n' >&2
  printf 'The server still reads the rest of %s.\n' "$config_file" >&2
fi

cd "$script_dir"
if [ "$discord_enabled" = 1 ]; then
  printf 'Starting Codecelot Discord + headless MCP on http://127.0.0.1:%s/mcp\n' "$discord_port"
  CODECELOT_WORKSPACE="$workspace" CODECELOT_DISCORD_PORT="$discord_port" \
    exec docker compose --profile discord --profile agent up --build "$@"
else
  printf 'Starting Codecelot headless MCP on http://127.0.0.1:%s/mcp\n' "$port"
  CODECELOT_WORKSPACE="$workspace" CODECELOT_MCP_PORT="$port" \
    exec docker compose --profile headless --profile agent up --build "$@"
fi
