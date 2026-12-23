# Build the web UI, build the Go server, ship both in one small image.
# The workspace folder is NOT baked in: it is bind-mounted at /workspace so
# the container can only ever see the projects inside that one folder.

FROM node:24-alpine AS web-build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM golang:1.23-alpine AS server-build
WORKDIR /build
COPY server/go.mod ./
COPY server/*.go ./
COPY server/skills ./skills
RUN CGO_ENABLED=0 go build -trimpath -o /codecelot-server .

FROM alpine:3.21
# git for the local-only Git panel; z3 (MIT) checks proof obligations.
RUN apk add --no-cache git z3
# Fixed ids so compose can run the container as the workspace owner.
RUN addgroup -g 1000 codecelot && adduser -D -u 1000 -G codecelot codecelot
WORKDIR /app
# Provider keys live here (named volume), owned by the runtime user.
RUN mkdir -p /config && chown codecelot:codecelot /config && chmod 700 /config
COPY --from=server-build /codecelot-server /app/codecelot-server
COPY --from=web-build /build/dist /app/dist
ENV CODECELOT_WORKSPACE_ROOT=/workspace \
    CODECELOT_WEB_ROOT=/app/dist \
    CODECELOT_ADDR=:8080 \
    CODECELOT_CONFIG_DIR=/config
EXPOSE 8080
USER codecelot
ENTRYPOINT ["/app/codecelot-server"]
