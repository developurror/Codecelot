#!/bin/sh
# Start Codecelot headless (MCP only, no editor) from headless/config.json.
# First run copies headless/config.example.json to headless/config.json
# and stops so you can edit it (token, project, permissions, Discord).
# After that, this script reads the published port, workspace folder,
# and Discord switch from the file and starts Docker Compose with the
# agent container (needed for checkpoints/writes). Extra arguments go
# to `docker compose up`, e.g. ./run_headless.sh -d
#
# Discord mode also: registers the /codecelot slash commands, starts a
# Cloudflare quick tunnel (cloudflared in Docker, nothing to install)
# to the Discord port, and prints the Interactions Endpoint URL to
# paste into the Discord developer portal. Set
# CODECELOT_DISCORD_TUNNEL=0 if you run your own HTTPS proxy instead.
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
if [ "$discord_enabled" != 1 ]; then
  printf 'Starting Codecelot headless MCP on http://127.0.0.1:%s/mcp\n' "$port"
  CODECELOT_WORKSPACE="$workspace" CODECELOT_MCP_PORT="$port" \
    exec docker compose --profile headless --profile agent up --build "$@"
fi

# --- Discord mode: bot + agent, slash commands, public tunnel --------
printf 'Starting Codecelot Discord + headless MCP (Discord port %s)...\n' "$discord_port"
CODECELOT_WORKSPACE="$workspace" CODECELOT_DISCORD_PORT="$discord_port" \
  docker compose --profile discord --profile agent up --build -d "$@"

# Register /codecelot commands (guild-scoped when guildId is set).
# Non-fatal: the bot still runs; the message says how to retry.
printf 'Registering /codecelot slash commands...\n'
if ! CODECELOT_WORKSPACE="$workspace" CODECELOT_DISCORD_PORT="$discord_port" \
  docker compose --profile discord --profile agent run --rm discord \
    -discord-register-commands; then
  printf 'Command registration failed (check discord token/applicationId in %s).\n' "$config_file" >&2
  printf 'Retry: docker compose --profile discord --profile agent run --rm discord -discord-register-commands\n' >&2
fi

printf 'MCP: http://127.0.0.1:%s/mcp (token from %s)\n' "$discord_port" "$config_file"
printf 'Logs: docker compose --profile discord --profile agent logs -f\n'
printf 'Stop: docker compose --profile discord --profile agent down\n'

if [ "${CODECELOT_DISCORD_TUNNEL:-1}" = 0 ]; then
  printf '\nTunnel disabled (CODECELOT_DISCORD_TUNNEL=0).\n'
  printf 'Point your HTTPS proxy at 127.0.0.1:%s and set the portal\n' "$discord_port"
  printf 'Interactions Endpoint URL to https://your-host/discord/interactions\n'
  exit 0
fi

tunnel_name=codecelot-discord-tunnel
docker rm -f "$tunnel_name" >/dev/null 2>&1 || true
printf '\nStarting Cloudflare quick tunnel to 127.0.0.1:%s (first run pulls the image)...\n' "$discord_port"
docker run -d --rm --network host --name "$tunnel_name" \
  cloudflare/cloudflared:latest tunnel --url "http://127.0.0.1:$discord_port" >/dev/null

# cloudflared prints the trycloudflare URL in its log once ready.
tunnel_url=
attempt=0
while [ "$attempt" -lt 60 ]; do
  tunnel_url=$(docker logs "$tunnel_name" 2>&1 \
    | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | head -n 1 || true)
  [ -n "$tunnel_url" ] && break
  attempt=$((attempt + 1))
  sleep 2
done

if [ -z "$tunnel_url" ]; then
  printf 'Tunnel did not report a URL yet. Check: docker logs %s\n' "$tunnel_name" >&2
  exit 1
fi

printf '\n============================================================\n'
printf 'Discord Interactions Endpoint URL (paste in the portal):\n\n'
printf '  %s/discord/interactions\n\n' "$tunnel_url"
printf 'Discord developer portal -> your app -> General Information\n'
printf '%s\n' '-> Interactions Endpoint URL -> paste -> Save Changes.'
printf 'Discord sends a signed ping on save; saving without an error\n'
printf 'means the bot is reachable. Then try /codecelot help in Discord.\n'
printf '\nThe tunnel URL changes every time this script restarts the\n'
printf 'tunnel, so re-paste it after a restart. Stop the tunnel with:\n'
printf '  docker stop %s\n' "$tunnel_name"
printf '============================================================\n'
