# syntax=docker/dockerfile:1

# ---- build: compile the static SPA with bun ----
FROM oven/bun:latest AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

# ---- caddy: rebuild the stock Caddy release with a patched Go toolchain and modules ----
# The caddy:latest image ships a binary built with an older Go and vulnerable
# go-jose/x-net; rebuild the same v2.11.7 (same build tags as upstream releases)
# until upstream publishes a rebuilt image.
FROM golang:1.27.3-alpine3.24 AS caddy
RUN apk add --no-cache git ca-certificates
ENV GOTOOLCHAIN=local \
    CGO_ENABLED=0 \
    XCADDY_GO_BUILD_FLAGS="-tags nobadger,nomysql,nopgx"
RUN go install github.com/caddyserver/xcaddy/cmd/xcaddy@v0.4.7
RUN xcaddy build v2.11.7 --output /out/caddy \
    --replace github.com/go-jose/go-jose/v4=github.com/go-jose/go-jose/v4@v4.1.6 \
    --replace golang.org/x/net=golang.org/x/net@v0.62.0

# ---- serve: static files via Caddy ----
FROM caddy:latest AS serve
# Pick up Alpine security fixes the base image has not been rebuilt with yet.
RUN apk upgrade --no-cache
# Swap in the rebuilt Caddy; keep the capability the stock image sets so it can bind :80 unprivileged.
COPY --from=caddy /out/caddy /usr/bin/caddy
RUN setcap cap_net_bind_service=+ep /usr/bin/caddy && caddy version
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /usr/share/caddy
EXPOSE 80
