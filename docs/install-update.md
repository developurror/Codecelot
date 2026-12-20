# Install and update

## Install with `install.sh`

### What is it?

A small shell script that gets standalone Codecelot running. It clones the
repo if needed, checks that Docker is installed and running, looks for a
newer version, then builds and starts the containers.

Docker is a program that runs other programs in sealed boxes called
containers. Codecelot uses two boxes: the editor itself, and an optional
agent box. Only your projects folder is shared into the boxes.

### How is it made?

Run it inside a clone:

```sh
./install.sh
```

Or run it from anywhere and name the install folder; it clones there:

```sh
./install.sh --dir ~/codecelot
./install.sh --dir ~/codecelot --agent
```

Each run does the same steps, in this order:

1. Check `docker`, the Compose plugin, and that the Docker daemon answers.
   If any part is missing, it stops and says what to install. It never
   installs Docker for you.
2. Clone into the install folder if it is missing or empty. A non-empty
   folder that is not Codecelot is refused, never overwritten.
3. Create the projects folder (`<install>/workspace` unless `--workspace`
   says otherwise) and pass your user ids through, so files the container
   creates stay yours.
4. Check for an update (below).
5. `docker compose up --build -d`, then wait for
   `http://127.0.0.1:<port>/api/health` to answer. The default port
   is 18080 (8080 is too often another local UI, such as llama.cpp);
   when it is taken, install.sh scans upward for a free port and
   prints the real address. An explicit `--port`/`CODECELOT_PORT`
   is honoured or refused plainly when taken, never silently swapped.

`--agent` also starts the optional agent container. If the agent container
is already running, a restart keeps it even without the flag.
`--no-start` clones and checks without building. `./install.sh --help`
lists every option.

### Why this way and not another?

The alternatives were a downloadable app that carries its own container
runtime (researched below), telling every user to type the Compose
commands by hand, and a native installer per operating system.

A script keeps one path for Linux and macOS, needs nothing installed
beyond Docker and Git, and every step stays readable before you run it.
Hand-typed Compose commands still work and are documented in the README,
but they cannot check for updates or refuse a dirty checkout. Native
installers would need signing, per-system packaging, and their own update
machinery for what is, underneath, the same two containers.

### Pros and cons

Pros: no new runtime to trust, the checkout stays a plain Git clone you
can inspect, and updates reuse the same script.

Cons: Docker must be installed first, the script is shell (Windows users
run it in WSL or use the Compose commands directly), and the first build
downloads base images, so it needs a network connection.

### In what other context would another way make more sense?

If Codecelot ever ships to people who cannot install Docker at all, a
signed desktop app with its own sandbox would make more sense; that is a
different product shape, not a bigger script. See the portable-runtime
research below.

## Update on startup

### What is it?

Before starting, `install.sh` asks the Git remote whether this checkout is
behind its tracked branch. `./update.sh` does the same check on demand.
If a newer version exists, you are shown how many commits behind you are
and asked before anything changes.

### How is it made?

```sh
./update.sh          # check, prompt, update, rebuild, restart
./update.sh --yes    # accept a safe update without prompting
./install.sh         # same check happens on every start
./install.sh --no-update-check
```

The check fetches the tracked branch, then compares commit counts:

- **Up to date:** says so and starts.
- **Behind, clean checkout, no local commits:** prompts
  `Update now and restart Codecelot? [y/N]`. On yes it runs
  `git merge --ff-only`, rebuilds, and restarts. Fast-forward means the
  branch pointer simply moves forward to the newer commit; no merge
  commit, no rewritten history.
- **Behind with uncommitted changes:** the update is skipped and the
  changed files are listed. Your work is never overwritten, stashed, or
  cleaned up for you. `install.sh` starts the installed version;
  `update.sh` stops with exit code 3 and does not restart.
- **Behind with local commits too (diverged):** skipped, with the counts.
  Merging that is a human decision.
- **Offline, detached HEAD, no upstream, or not a Git checkout:** the
  check is skipped with the reason, and the installed version starts.

With no terminal to prompt on (a service, a cron job), the update is not
applied unless `--yes` or `CODECELOT_AUTO_UPDATE=1` says to accept it.
The dirty check runs again right before the merge, in case files changed
while the prompt waited.

The update check lives in the host script, not in the editor, on purpose:
the container cannot see the repo or Docker (that boundary is the safety
design), so the editor itself cannot rebuild or restart anything. The
About tab points here instead.

### Why this way and not another?

The alternatives were auto-updating silently, updating from inside the
editor, and leaving updates entirely manual.

Silent auto-update can restart the editor under unsaved work and would
need to decide what to do with local changes; both are ways to lose work.
Updating from inside the editor would require giving the container the
Docker socket or the repo folder, which breaks the rule that the agent
box can never reach outside the workspace. Fully manual updates are how
installs quietly rot. Prompt-first, fast-forward-only is the middle: you
always know, and the script can only move forward over a clean tree.

### Pros and cons

Pros: no silent restarts, no overwritten edits, works offline by
skipping, and the same code path installs and updates.

Cons: the check runs when you start through the script, not while the
editor is already open; a long-running install only learns about updates
at its next start or `./update.sh`. It also tracks a Git branch, so
"new version" means "new commits on that branch", not a numbered
release.

### In what other context would another way make more sense?

Numbered releases with signed artifacts would fit a public download page:
the check would compare version numbers and verify a signature before
applying. That needs a release process first; branch tracking fits a
repo people clone today.

## Portable Docker: can Codecelot carry its own?

### What is it?

The idea: ship Codecelot so it brings its own container runtime, and the
user never installs Docker. Researched 2026-12-19; verdict: possible in
pieces, too complicated and too risky to bundle now, so Docker stays a
stated requirement and `install.sh` is the fallback path.

### How would it be made?

Containers need a Linux kernel. On Linux that kernel is already there; on
Windows and macOS there is none, so every runtime quietly runs a small
Linux virtual machine (a pretend computer inside the real one) and sends
commands into it. That fact shapes every option:

- **Bundle Docker Desktop.** Not a library you can embed: it is a
  separately licensed application (free for personal use, education,
  non-commercial open source, and small businesses; larger organisations
  need a paid subscription), it installs system pieces, and on Windows it
  needs WSL 2 and hardware virtualisation. Redistributing it inside
  Codecelot is a licensing and support problem, not a packaging step.
- **Bundle Docker Engine on Linux only.** Engine is open source, but it
  is a privileged daemon: whoever can talk to it effectively controls the
  machine. Rootless mode exists, yet it needs subordinate uid/gid ranges
  and user-namespace support configured on the host. Shipping and
  updating a daemon safely is a second product.
- **Bundle Podman.** Open source and rootless by design, no daemon. On
  Linux it still needs subuid/subgid ranges and user-space networking
  set up; on Windows and macOS it runs a `podman machine` virtual
  machine, which needs virtualisation enabled and its own install and
  update story. Compose support is an external provider, so the current
  `compose.yaml` path would need re-testing per platform.
- **Embed a microVM runtime.** Newer projects embed a tiny virtual
  machine plus a minimal container runtime inside a desktop app, so users
  never see Docker. That is the real portable path, but it means adopting
  a young runtime, signing and updating a desktop app per platform, and
  re-proving the workspace-only boundary inside it.
- **Drop containers.** A native binary (the server is already one Go
  program) plus a redesigned agent sandbox. The editor could run without
  Docker today; what Docker buys is the agent box boundary. Replacing
  that boundary is the hard part, not the editor.

### Why keep Docker as a requirement?

Every portable option trades "install Docker once" for a larger trust and
maintenance surface: a privileged daemon, a virtual machine, licence
terms, or an unproven runtime, each with its own security updates.
Codecelot's safety story is that the agent is free inside its box and
cannot reach outside it; that story is only as strong as the box. Docker
is the box users can inspect, update, and already trust or refuse.

### Pros and cons

Keeping the requirement: one well-understood runtime, the Compose file
stays the whole deployment, and `install.sh` covers clone, check, start,
and update. The cost is real: no Docker, no standalone Codecelot, and
Windows users need Docker Desktop with WSL 2 or run the script in WSL.

### In what other context would another way make more sense?

If the audience becomes non-developers, or a maintained embeddable
microVM runtime matures, revisit this: a signed desktop app carrying its
own sandbox, with the same workspace-only boundary, would then be worth
the packaging work. Until then, a managed Podman/Colima install offered
by the script (detected, explained, user-approved) is the smaller next
step if Docker itself becomes the blocker.
