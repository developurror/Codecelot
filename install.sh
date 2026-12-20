#!/bin/sh
# Install, start, and safely update standalone Codecelot.
# Docker must already be installed; this script never installs Docker,
# never force-updates, and never overwrites a dirty checkout.
set -eu

program_name=${0##*/}
repo_url=${CODECELOT_REPO_URL:-https://github.com/developurror/Codecelot.git}
branch=${CODECELOT_BRANCH:-main}
install_dir=${CODECELOT_INSTALL_DIR:-}
workspace_dir=${CODECELOT_WORKSPACE:-}
port=${CODECELOT_PORT:-18080}
port_explicit=0
[ -n "${CODECELOT_PORT:-}" ] && port_explicit=1
agent=0
start=1
yes=0
update_check=1
update_only=0
fresh_clone=0
updated=0
update_state=not-checked

usage() {
  cat <<EOF
Usage: $program_name [options]

Install Codecelot if needed, check for an update, then build and start it.
Docker with the Compose plugin must already be installed and running.

Options:
  --dir PATH          Install folder (default: this repo, or ~/codecelot)
  --repo URL          Git repository to clone
  --branch NAME       Branch to clone (default: main)
  --workspace PATH    Projects folder (default: <install>/workspace)
  --port NUMBER       Local port (default: first free from 18080)
  --agent             Also start the optional agent container
  --yes               Accept a fast-forward update without prompting
  --no-update-check   Do not fetch or check the Git remote on startup
  --no-start          Clone/check only; do not build or start containers
  --update-only       Update if safely possible, then rebuild and restart
  -h, --help          Show this help

Environment: CODECELOT_INSTALL_DIR, CODECELOT_REPO_URL, CODECELOT_BRANCH,
CODECELOT_WORKSPACE, CODECELOT_PORT, CODECELOT_UID, CODECELOT_GID,
CODECELOT_AUTO_UPDATE=1 (same as --yes).
EOF
}

note() {
  printf '%s\n' "$*"
}

warn() {
  printf '%s\n' "$*" >&2
}

die() {
  warn "Error: $*"
  exit 1
}

need_value() {
  [ "$#" -ge 2 ] || die "$1 needs a value"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dir) need_value "$@"; install_dir=$2; shift 2 ;;
    --repo) need_value "$@"; repo_url=$2; shift 2 ;;
    --branch) need_value "$@"; branch=$2; shift 2 ;;
    --workspace) need_value "$@"; workspace_dir=$2; shift 2 ;;
    --port) need_value "$@"; port=$2; port_explicit=1; shift 2 ;;
    --agent) agent=1; shift ;;
    --yes) yes=1; shift ;;
    --no-update-check) update_check=0; shift ;;
    --no-start) start=0; shift ;;
    --update-only) update_only=1; update_check=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (try --help)" ;;
  esac
done

case "$port" in
  ''|*[!0-9]*) die "port must be a number: $port" ;;
esac
[ "$port" -ge 1 ] && [ "$port" -le 65535 ] || die "port must be between 1 and 65535: $port"
[ "${CODECELOT_AUTO_UPDATE:-0}" = 1 ] && yes=1

# check_docker verifies the one hard requirement: Docker + Compose, running.
check_docker() {
  command -v docker >/dev/null 2>&1 || die "Docker is not installed or not on PATH. Install Docker first: https://docs.docker.com/get-docker/"
  docker compose version >/dev/null 2>&1 || die "Docker Compose is not available. Install the Compose plugin, then run this again."
  docker info >/dev/null 2>&1 || die "Docker is installed but not running, or this user cannot reach it. Start Docker, then run this again."
}

# script_dir is where this file lives; "." when piped through sh.
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || printf '.')

if [ -z "$install_dir" ]; then
  if [ -f "$script_dir/compose.yaml" ]; then
    install_dir=$script_dir
  else
    install_dir=${HOME:-.}/codecelot
  fi
fi

# Make a relative install path absolute before changing folders.
case "$install_dir" in
  /*) ;;
  *) install_dir=$(pwd)/$install_dir ;;
esac

check_docker

# clone_install clones into a missing or empty folder. It refuses to
# replace a non-empty folder that is not already a Codecelot checkout.
clone_install() {
  command -v git >/dev/null 2>&1 || die "Git is not installed, so Codecelot cannot be cloned. Install Git, or download the repo and run install.sh inside it."
  note "Cloning Codecelot into $install_dir"
  git clone --branch "$branch" -- "$repo_url" "$install_dir"
  fresh_clone=1
}

if [ -e "$install_dir" ] && [ ! -d "$install_dir" ]; then
  die "install path exists and is not a folder: $install_dir"
fi

if [ ! -d "$install_dir" ]; then
  mkdir -p "$(dirname -- "$install_dir")"
  clone_install
elif [ -f "$install_dir/compose.yaml" ]; then
  :
elif [ -z "$(ls -A "$install_dir" 2>/dev/null)" ]; then
  clone_install
else
  die "$install_dir already exists and does not look like Codecelot (no compose.yaml). Refusing to overwrite it; choose another --dir."
fi

[ -f "$install_dir/compose.yaml" ] || die "$install_dir has no compose.yaml; it does not look like a Codecelot checkout."

if [ -z "$workspace_dir" ]; then
  workspace_dir=$install_dir/workspace
fi
case "$workspace_dir" in
  /*) ;;
  *) workspace_dir=$(pwd)/$workspace_dir ;;
esac
mkdir -p "$workspace_dir"

CODECELOT_PORT=$port
CODECELOT_WORKSPACE=$workspace_dir
CODECELOT_UID=${CODECELOT_UID:-$(id -u)}
CODECELOT_GID=${CODECELOT_GID:-$(id -g)}
export CODECELOT_PORT CODECELOT_WORKSPACE CODECELOT_UID CODECELOT_GID

# compose runs Docker Compose against this install, with the agent
# profile only when asked for or already running.
compose() {
  if [ "$agent" = 1 ]; then
    docker compose --project-directory "$install_dir" -f "$install_dir/compose.yaml" --profile agent "$@"
  else
    docker compose --project-directory "$install_dir" -f "$install_dir/compose.yaml" "$@"
  fi
}

# Keep the agent container across an update restart if it was running.
if [ "$agent" = 0 ] && compose ps --services 2>/dev/null | grep -qx agent; then
  agent=1
  note "Agent container is running; it will be restarted too."
fi

# port_busy says whether something already listens on 127.0.0.1:$1.
# Docker's published ports first, then ss/netstat/lsof, then a plain
# HTTP probe. 8080 is commonly another local UI (llama.cpp and
# friends), which is why the default starts at 18080.
port_busy() {
  if docker ps --format '{{.Ports}}' 2>/dev/null | grep -q ":$1->"; then
    return 0
  fi
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | grep -qE "[:.]$1[[:space:]]" && return 0
    return 1
  fi
  if command -v netstat >/dev/null 2>&1; then
    netstat -ltn 2>/dev/null | grep -qE "[:.]$1[[:space:]]" && return 0
    return 1
  fi
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1 && return 0
    return 1
  fi
  if command -v curl >/dev/null 2>&1; then
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 "http://127.0.0.1:$1/" 2>/dev/null || printf '000')
    [ "$code" != 000 ] && return 0
  fi
  return 1
}

# own_port prints the port this install's running container already
# publishes, so re-running install.sh reuses it instead of hopping.
own_port() {
  compose port codecelot 8080 2>/dev/null | sed -n 's/.*:\([0-9][0-9]*\)$/\1/p' | head -n 1
}

# choose_port picks the port to publish. An explicit --port or
# CODECELOT_PORT is honoured or refused plainly when taken; the
# default scans upward from 18080 for the first free port.
choose_port() {
  running=$(own_port)
  if [ "$port_explicit" = 0 ] && [ -n "$running" ]; then
    port=$running
    note "Codecelot is already running on port $port; reusing it."
    return 0
  fi
  if [ -n "$running" ] && [ "$running" = "$port" ]; then
    return 0
  fi
  if port_busy "$port"; then
    if [ "$port_explicit" = 1 ]; then
      die "port $port is already used by another program. Pick a free one, for example: $program_name --port 18081"
    fi
    first=$port
    while port_busy "$port"; do
      port=$((port + 1))
      [ "$port" -le $((first + 20)) ] || die "no free port found from $first to $((first + 20)); pick one with --port"
    done
    note "Port $first is used by another program; using free port $port instead."
  fi
}

if [ "$start" = 1 ]; then
  choose_port
fi
CODECELOT_PORT=$port
export CODECELOT_PORT

git_in_install() {
  git -C "$install_dir" "$@"
}

# check_for_update fetches the tracked branch and, only when the checkout
# is clean and can fast-forward, offers the update. Dirty, diverged,
# detached, offline, and non-Git installs are reported and left alone.
check_for_update() {
  if [ "$update_check" = 0 ]; then
    update_state=disabled
    return 0
  fi
  if [ "$fresh_clone" = 1 ]; then
    update_state=current
    note "Codecelot is up to date."
    return 0
  fi
  if ! command -v git >/dev/null 2>&1; then
    update_state=unavailable
    warn "Update check skipped: Git is not installed."
    return 0
  fi
  if ! git_in_install rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    update_state=unavailable
    warn "Update check skipped: $install_dir is not a Git checkout."
    return 0
  fi

  current_branch=$(git_in_install symbolic-ref --quiet --short HEAD 2>/dev/null || true)
  if [ -z "$current_branch" ]; then
    update_state=unavailable
    warn "Update check skipped: detached HEAD. Check out a branch to enable updates."
    return 0
  fi

  upstream=$(git_in_install rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)
  if [ -z "$upstream" ]; then
    if git_in_install remote get-url origin >/dev/null 2>&1; then
      upstream=origin/$current_branch
    else
      update_state=unavailable
      warn "Update check skipped: branch $current_branch has no upstream and there is no origin remote."
      return 0
    fi
  fi

  remote_name=${upstream%%/*}
  remote_branch=${upstream#*/}
  note "Checking for updates ($upstream)..."
  if ! git_in_install fetch --quiet "$remote_name" "$remote_branch"; then
    update_state=offline
    warn "Update check failed: could not fetch $upstream. Continuing with the installed version."
    return 0
  fi
  if ! git_in_install rev-parse --verify --quiet "$upstream" >/dev/null; then
    update_state=unavailable
    warn "Update check skipped: $upstream was not found after fetching."
    return 0
  fi

  counts=$(git_in_install rev-list --left-right --count "HEAD...$upstream")
  ahead=$(printf '%s' "$counts" | awk '{print $1}')
  behind=$(printf '%s' "$counts" | awk '{print $2}')

  if [ "$behind" = 0 ]; then
    update_state=current
    if [ "$ahead" = 0 ]; then
      note "Codecelot is up to date."
    else
      note "Codecelot is up to date with $upstream; this checkout also has $ahead local commit(s)."
    fi
    return 0
  fi

  current_short=$(git_in_install rev-parse --short HEAD)
  latest_short=$(git_in_install rev-parse --short "$upstream")
  latest_subject=$(git_in_install log -1 --format=%s "$upstream")
  note "A new Codecelot version is available: $behind commit(s) behind $upstream."
  note "  installed: $current_short"
  note "  available: $latest_short - $latest_subject"

  dirty=$(git_in_install status --porcelain --untracked-files=normal)
  if [ -n "$dirty" ]; then
    update_state=dirty
    warn "Update skipped: this checkout has uncommitted changes, and they will not be overwritten:"
    printf '%s\n' "$dirty" | sed 's/^/  /' >&2
    warn "Commit or stash them, then run ./update.sh."
    return 0
  fi

  if [ "$ahead" != 0 ]; then
    update_state=diverged
    warn "Update skipped: this branch has $ahead local commit(s) and is $behind behind $upstream, so it cannot fast-forward safely."
    return 0
  fi

  accept=0
  if [ "$yes" = 1 ]; then
    accept=1
  elif [ -t 0 ] && [ -t 1 ]; then
    printf 'Update now and restart Codecelot? [y/N] '
    read -r answer || answer=
    case "$answer" in
      y|Y|yes|YES|Yes) accept=1 ;;
    esac
  else
    warn "Update not applied: no terminal to prompt on. Re-run with --yes to accept it."
  fi

  if [ "$accept" != 1 ]; then
    update_state=declined
    note "Continuing with the installed version."
    return 0
  fi

  # Check again right before writing, in case files changed at the prompt.
  dirty=$(git_in_install status --porcelain --untracked-files=normal)
  if [ -n "$dirty" ]; then
    update_state=dirty
    warn "Update skipped: files changed while waiting, and they will not be overwritten."
    return 0
  fi

  note "Updating Codecelot (fast-forward only)..."
  git_in_install merge --ff-only "$upstream"
  updated=1
  update_state=updated
  note "Updated to $(git_in_install rev-parse --short HEAD)."
}

check_for_update

if [ "$update_only" = 1 ]; then
  case "$update_state" in
    current|updated) ;;
    *)
      warn "No update was applied ($update_state); Codecelot was not restarted."
      exit 3
      ;;
  esac
fi

if [ "$start" = 0 ]; then
  note "Codecelot is installed in $install_dir (not started)."
  note "Start it with: $install_dir/install.sh"
  exit 0
fi

if [ "$updated" = 1 ]; then
  note "Rebuilding and restarting Codecelot..."
else
  note "Building and starting Codecelot..."
fi
compose up --build -d

# wait_for_health polls the local health route when curl or wget exists.
wait_for_health() {
  [ "${CODECELOT_SKIP_HEALTHCHECK:-0}" = 1 ] && return 0
  tries=${CODECELOT_HEALTHCHECK_TRIES:-30}
  case "$tries" in ''|*[!0-9]*) tries=30 ;; esac
  url=http://127.0.0.1:$port/api/health
  attempt=0
  while [ "$attempt" -lt "$tries" ]; do
    if command -v curl >/dev/null 2>&1; then
      # Check the body too: another local UI on this port must not
      # count as Codecelot being up.
      curl -fsS --max-time 2 "$url" 2>/dev/null | grep -q '"status"' && return 0
    elif command -v wget >/dev/null 2>&1; then
      wget -q -T 2 -O - "$url" 2>/dev/null | grep -q '"status"' && return 0
    else
      return 0
    fi
    attempt=$((attempt + 1))
    sleep 1
  done
  return 1
}

if ! wait_for_health; then
  warn "Codecelot containers started, but $port did not answer the health check yet."
  warn "See logs with: docker compose --project-directory \"$install_dir\" logs"
  exit 1
fi

note "Codecelot is running: http://localhost:$port"
note "Projects folder: $workspace_dir"
note "Update later with: $install_dir/update.sh"
