# Agent container: OpenCode harness + the Codecelot sidecar.
# Only the workspace and the private agent-home volume are mounted.
# Harness logins (opencode auth login) live in agent-home, never the workspace.
FROM node:24-alpine

RUN apk add --no-cache git \
    && npm install --global --no-audit --no-fund opencode-ai@1.19.6

WORKDIR /agent
COPY sidecar.mjs ./sidecar.mjs

ENV AGENT_HOME=/agent-home \
    CODECELOT_WORKSPACE_ROOT=/workspace \
    AGENT_PORT=8090

# Compose runs this as the user's uid/gid; the image default is node (1000).
USER node
CMD ["node", "/agent/sidecar.mjs"]
