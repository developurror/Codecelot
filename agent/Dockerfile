# Agent container: OpenCode harness + the Codecelot sidecar.
# Only the workspace and the private agent-home volume are mounted.
# Harness logins (opencode auth login) live in agent-home, never the workspace.
FROM node:24-alpine

# Bundled language servers (open licenses, no VS Code extensions):
# typescript-language-server + TypeScript (Apache-2.0), Volar
# @vue/language-server (MIT), @angular/language-server ngserver (MIT;
# majors 17-22 bundled side by side because ngserver only reads
# templates of its own major — an Angular 20 project needs the 20
# server), and
# clangd via clang-extra-tools (Apache-2.0 WITH LLVM-exception; g++
# brings the standard library headers clangd reads), basedpyright
# for Python (MIT, npm), gopls for Go (BSD-3-Clause, apk), and
# rust-analyzer for Rust (MIT OR Apache-2.0, apk), plus MIT/Apache
# npm servers: Svelte, Astro, HTML/CSS/JSON/Markdown (extracted),
# YAML, Dockerfile, Bash, Tailwind, Prisma. Java/C#/PHP/Ruby/Swift/
# Dart/Elixir/etc. are external: fixed commands looked up in the
# container, named plainly when absent (see agent/lsp.mjs). Volar is pinned
# to 2.2.10, the last line with a standalone mode; 3.x needs a
# tsserver bridge (see agent/lsp.mjs). GDScript has no bundled server:
# Godot itself serves LSP on TCP 6005 and Codecelot connects to it.
# Project copies win when they can run standalone.
# bash + python3 power the interactive terminal: python3 owns the PTY
# (agent/pty-helper.py), bash is the shell. No Docker socket, no host
# folders: the shell lives and dies inside this container.
# py3-pip installs optional Python CLI modules (uv, ruff, poetry)
# into the agent home from the Build tab.
# go, cargo, and py3-pytest power native test suites (Unit tests tab);
# Vitest/Jest use the project's own install. chromium runs Angular
# Karma suites headless (CHROME_BIN wrapper adds --no-sandbox, which
# a container user namespace usually cannot provide).
RUN apk add --no-cache git bash python3 py3-pip go gopls cargo rust-analyzer py3-pytest clang-extra-tools g++ chromium nss freetype harfbuzz ca-certificates ttf-freefont \
    && npm install --global --no-audit --no-fund \
      opencode-ai@1.19.6 \
      typescript-language-server@6.1.0 \
      typescript@5.9.3 \
      @vue/language-server@2.2.10 \
      @angular/language-server@22.3.4 \
      basedpyright@1.40.2 \
      svelte-language-server@0.19.2 \
      @astrojs/language-server@2.17.4 \
      vscode-langservers-extracted@4.10.0 \
      yaml-language-server@2.0.0 \
      dockerfile-language-server-nodejs@0.15.0 \
      bash-language-server@5.8.1 \
      @tailwindcss/language-server@0.16.0 \
      @prisma/language-server@31.13.0 \
    && for major in 17 18 19 20 21; do \
      npm install --global --prefix "/usr/local/lib/node_modules/angular-$major" \
        --no-audit --no-fund "@angular/language-server@$major" || exit 1; \
    done \
    && test -x /usr/bin/chromium \
    && printf '#!/bin/sh\nexec /usr/bin/chromium --no-sandbox --disable-setuid-sandbox --disable-dev-shm-usage --disable-gpu --no-first-run "$@"\n' \
      > /usr/local/bin/codecelot-chrome \
    && chmod +x /usr/local/bin/codecelot-chrome \
    && /usr/local/bin/codecelot-chrome --version

WORKDIR /agent
COPY agent/sidecar.mjs ./sidecar.mjs
COPY agent/mcp-server.mjs ./mcp-server.mjs
COPY agent/lsp.mjs ./lsp.mjs
COPY agent/eslint.mjs ./eslint.mjs
COPY agent/project-tools.mjs ./project-tools.mjs
COPY agent/pure-blocks.mjs ./pure-blocks.mjs
COPY agent/pty.mjs ./pty.mjs
COPY agent/pty-helper.py ./pty-helper.py
COPY agent/terminal.bashrc ./terminal.bashrc

# Harness home on the private volume, owned by the runtime user so a fresh
# named volume is writable. HOME/XDG point there too, so a plain
# `docker compose exec agent opencode auth login` writes the login where
# the sidecar looks for it, not to the read-only image home.
RUN mkdir -p /agent-home && chown node:node /agent-home && chmod 700 /agent-home

ENV AGENT_HOME=/agent-home \
    HOME=/agent-home \
    XDG_DATA_HOME=/agent-home/.local/share \
    XDG_CONFIG_HOME=/agent-home/.config \
    XDG_CACHE_HOME=/agent-home/.cache \
    CODECELOT_WORKSPACE_ROOT=/workspace \
    CHROME_BIN=/usr/local/bin/codecelot-chrome \
    AGENT_PORT=8090

# Compose runs this as the user's uid/gid; the image default is node (1000).
USER node
CMD ["node", "/agent/sidecar.mjs"]
