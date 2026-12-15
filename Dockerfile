# Build the web UI, build the Go server, ship both in one small image.
# The project folder is NOT baked in: it is bind-mounted at /project so the
# container can only ever see the one folder the user opened.

FROM node:24-alpine AS web-build
WORKDIR /build
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY index.html vite.config.ts tsconfig.json ./
COPY src ./src
RUN npm run build

FROM golang:1.23-alpine AS server-build
WORKDIR /build
COPY server/go.mod ./
COPY server/*.go ./
RUN CGO_ENABLED=0 go build -trimpath -o /codecelot-server .

FROM alpine:3.21
RUN adduser -D codecelot
WORKDIR /app
COPY --from=server-build /codecelot-server /app/codecelot-server
COPY --from=web-build /build/dist /app/dist
ENV CODECELOT_PROJECT_ROOT=/project \
    CODECELOT_WEB_ROOT=/app/dist \
    CODECELOT_ADDR=:8080
EXPOSE 8080
USER codecelot
ENTRYPOINT ["/app/codecelot-server"]
