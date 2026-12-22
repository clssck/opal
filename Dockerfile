# syntax=docker/dockerfile:1

# Vite's CLI needs Node to load the config. Bun installs the workspace and runs its scripts.
FROM node:24-bookworm-slim AS build
COPY --from=oven/bun:1.5.0 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile
RUN bun run build:web

# ---- caddy: rebuild the stock Caddy release with a patched Go toolchain and modules ----
# The caddy:latest image ships a binary built with an older Go and vulnerable
# go-jose/x-net; rebuild v2.11.9 (same build tags as upstream releases) with
# patched Go and modules until upstream publishes a rebuilt image.
FROM golang:1.27.4-alpine3.24 AS caddy
RUN apk add --no-cache git ca-certificates
ENV GOTOOLCHAIN=local \
    CGO_ENABLED=0 \
    XCADDY_GO_BUILD_FLAGS="-tags nobadger,nomysql,nopgx"
RUN go install github.com/caddyserver/xcaddy/cmd/xcaddy@v0.4.7
# The --with modules raise Caddy's whole OpenTelemetry set (otel, sdk, sdk/log, exporters) to one
# consistent release through Go's version selection; per-module replaces would mix versions.
RUN xcaddy build v2.11.9 --output /out/caddy \
    --replace github.com/go-jose/go-jose/v4=github.com/go-jose/go-jose/v4@v4.1.6 \
    --replace golang.org/x/net=golang.org/x/net@v0.62.0 \
    --replace golang.org/x/crypto=golang.org/x/crypto@v0.60.0 \
    --replace github.com/go-chi/chi/v5=github.com/go-chi/chi/v5@v5.5.0 \
    --with go.opentelemetry.io/contrib/exporters/autoexport@v0.73.0 \
    --with go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp@v0.73.0 \
    --with go.opentelemetry.io/contrib/propagators/autoprop@v0.73.0 \
    --with go.opentelemetry.io/contrib/bridges/prometheus@v0.73.0

# ---- serve: static files via Caddy ----
FROM caddy:latest AS serve
# Pick up Alpine security fixes the base image has not been rebuilt with yet. Builders cache this layer,
# so bump APK_REFRESH (date of the last refresh) when the image scan reports Alpine fixes.
ARG APK_REFRESH=2026-12-08
RUN echo "apk refresh ${APK_REFRESH}" && apk upgrade --no-cache
# Swap in the rebuilt Caddy; keep the capability the stock image sets so it can bind :80 unprivileged.
COPY --from=caddy /out/caddy /usr/bin/caddy
RUN setcap cap_net_bind_service=+ep /usr/bin/caddy && caddy version
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /usr/share/caddy
EXPOSE 80
